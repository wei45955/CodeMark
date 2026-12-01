/* eslint-disable no-console */
/**
 * 用最小 vscode mock 跑一遍扩展主流程，验证真实文件读写、撤销栈和命令接线。
 * 不覆盖 UI 渲染（webview 由浏览器执行）。
 */
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codemark-it-'));
const storage = path.join(workspaceDir, '.vscode', '.codemark');

const errors = [];
const infos = [];

class Uri {
  constructor(p) {
    this.scheme = 'file';
    this.path = p;
    this.fsPath = p;
  }
  static file(p) {
    return new Uri(path.resolve(p));
  }
  static from(components) {
    const uri = new Uri(components.path || '/');
    uri.scheme = components.scheme || 'file';
    uri.query = components.query || '';
    return uri;
  }
  static joinPath(base, ...parts) {
    return new Uri(path.join(base.path, ...parts));
  }
  with(change) {
    return new Uri(change.path || this.path);
  }
  toString() {
    return `file://${this.path}`;
  }
}

class Position {
  constructor(line, character = 0) {
    this.line = line;
    this.character = character;
  }
}

class Range {
  constructor(a, b, c, d) {
    if (typeof a === 'number') {
      this.start = new Position(a, b);
      this.end = new Position(c, d);
    } else {
      this.start = a;
      this.end = b;
    }
  }
}

class Location {
  constructor(uri, range) {
    this.uri = uri;
    this.range = range;
  }
}

class RelativePattern {
  constructor(base, pattern) {
    this.base = base;
    this.pattern = pattern;
  }
}

class MarkdownString {
  constructor(value = '') {
    this.value = value;
    this.isTrusted = false;
  }
  appendMarkdown(text) {
    this.value += text;
    return this;
  }
}

class CodeLens {
  constructor(range, command) {
    this.range = range;
    this.command = command;
  }
}

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (fn) => {
      this.listeners.push(fn);
      return { dispose: () => {} };
    };
  }
  fire(value) {
    for (const fn of this.listeners) fn(value);
  }
  dispose() {}
}

function makeDocument(text, filePath) {
  const lines = text.split('\n');
  return {
    uri: Uri.file(filePath),
    fileName: filePath,
    lineCount: lines.length,
    getText: () => text,
    lineAt: (i) => ({ text: lines[i] ?? '', lineNumber: i }),
    positionAt: (offset) => new Position(0, offset),
  };
}

const configValues = {};
const commandHandlers = new Map();
const settings = {
  get: (key, def) => (key in configValues ? configValues[key] : def),
  update: async () => {},
};

const rootUri = Uri.file(workspaceDir);
let activeEditor;
const documents = new Map();

const workspace = {
  workspaceFolders: [{ uri: rootUri, name: 'ws', index: 0 }],
  textDocuments: [],
  getConfiguration: () => settings,
  asRelativePath: (uri) => path.relative(workspaceDir, uri.fsPath || uri.path).split(path.sep).join('/'),
  openTextDocument: async (uri) => {
    const p = uri.fsPath || uri.path;
    if (!documents.has(p)) {
      documents.set(p, makeDocument(fs.readFileSync(p, 'utf8'), p));
    }
    return documents.get(p);
  },
  onDidChangeConfiguration: () => ({ dispose: () => {} }),
  onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
  onDidChangeTextDocument: () => ({ dispose: () => {} }),
  registerTextDocumentContentProvider: () => ({ dispose: () => {} }),
  createFileSystemWatcher: () => ({
    onDidChange: () => ({ dispose: () => {} }),
    onDidCreate: () => ({ dispose: () => {} }),
    onDidDelete: () => ({ dispose: () => {} }),
    dispose: () => {},
  }),
  fs: {
    stat: async (uri) => {
      const s = await fsp.stat(uri.path);
      return { mtime: s.mtimeMs, size: s.size, type: s.isDirectory() ? 2 : 1 };
    },
    readFile: async (uri) => new Uint8Array(await fsp.readFile(uri.path)),
    writeFile: async (uri, data) => {
      await fsp.mkdir(path.dirname(uri.path), { recursive: true });
      await fsp.writeFile(uri.path, Buffer.from(data));
    },
    rename: async (from, to) => {
      await fsp.rename(from.path, to.path);
    },
    createDirectory: async (uri) => {
      await fsp.mkdir(uri.path, { recursive: true });
    },
    readDirectory: async (uri) => {
      const entries = await fsp.readdir(uri.path, { withFileTypes: true });
      return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
    },
    delete: async (uri) => {
      await fsp.rm(uri.path, { force: true });
    },
  },
};

const window = {
  get activeTextEditor() {
    return activeEditor;
  },
  visibleTextEditors: [],
  createOutputChannel: () => ({ appendLine: () => {}, dispose: () => {} }),
  createStatusBarItem: () => ({
    text: '',
    tooltip: '',
    command: '',
    show: () => {},
    hide: () => {},
    dispose: () => {},
  }),
  createTextEditorDecorationType: () => ({ dispose: () => {} }),
  registerWebviewViewProvider: () => ({ dispose: () => {} }),
  showInformationMessage: async (msg) => {
    infos.push(msg);
    return undefined;
  },
  showWarningMessage: async (msg) => {
    errors.push(`warn: ${msg}`);
    return undefined;
  },
  showErrorMessage: async (msg) => {
    errors.push(`error: ${msg}`);
    return undefined;
  },
  showInputBox: async () => '测试书签',
  showQuickPick: async () => undefined,
  withProgress: async (_options, task) => task(),
  setStatusBarMessage: () => ({ dispose: () => {} }),
  showTextDocument: async (doc) => {
    const editor = {
      document: doc,
      selection: { active: new Position(0, 0) },
      setDecorations: () => {},
      revealRange: () => {},
    };
    activeEditor = editor;
    return editor;
  },
  onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
  onDidChangeVisibleTextEditors: () => ({ dispose: () => {} }),
  onDidChangeTextEditorSelection: () => ({ dispose: () => {} }),
};

const commands = {
  registerCommand: (id, fn) => {
    commandHandlers.set(id, fn);
    return { dispose: () => {} };
  },
  executeCommand: async (id, ...args) => {
    if (id === 'vscode.executeDocumentSymbolProvider') return [];
    if (id === 'vscode.executeDefinitionProvider') return [];
    if (id === 'vscode.executeImplementationProvider') return [];
    if (id === 'codemark.notes.focus') return undefined;
    const fn = commandHandlers.get(id);
    if (!fn) return undefined;
    return fn(...args);
  },
};

const mock = {
  Uri,
  Position,
  Range,
  Location,
  RelativePattern,
  MarkdownString,
  CodeLens,
  EventEmitter,
  languages: { registerCodeLensProvider: () => ({ dispose: () => {} }) },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 },
  OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
  FileType: { Unknown: 0, File: 1, Directory: 2 },
  TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
  SymbolKind: { File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Function: 11 },
  workspace,
  window,
  commands,
  env: { clipboard: { readText: async () => '', writeText: async () => {} } },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return mock;
  return originalLoad.call(this, request, parent, isMain);
};

const api = require('../out/extension');

async function run() {
  const source = [
    'package handlers',
    '',
    '// 根据Action分发请求',
    'switch systemRequest.Action {',
    'case "DescribeEventCenterEvents":',
    '\th.handleDescribeEventCenterEvents(c)',
    '',
    'case "Other":',
    '\th.handleOther(c)',
    '}',
  ].join('\n');
  fs.writeFileSync(path.join(workspaceDir, 'api.go'), source);
  activeEditor = {
    document: makeDocument(source, path.join(workspaceDir, 'api.go')),
    selection: { active: new Position(5, 0) },
    setDecorations: () => {},
    revealRange: () => {},
  };

  const context = {
    subscriptions: [],
    extensionUri: Uri.file(path.join(__dirname, '..')),
    globalState: { get: () => true, update: async () => {} },
  };
  api.activate(context);
  await new Promise((r) => setTimeout(r, 120));

  const groupsDir = path.join(storage, 'groups');
  const readGroup = (name) => {
    const p = path.join(groupsDir, name);
    if (!fs.existsSync(p)) return [];
    return fs
      .readFileSync(p, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  const groupFiles = () =>
    fs.existsSync(groupsDir) ? fs.readdirSync(groupsDir).filter((f) => f.endsWith('.jsonl')) : [];
  const readBookmarks = () => groupFiles().flatMap(readGroup);

  console.log('activate');
  assert.equal(readBookmarks().length, 0, '激活时不应自动建笔记');

  console.log('add');
  await commandHandlers.get('codemark.add')();
  let items = readBookmarks();
  assert.ok(fs.existsSync(path.join(storage, 'skills.md')), 'skills.md 未生成');
  assert.ok(fs.existsSync(path.join(storage, 'config.json')), 'config.json 未生成');
  assert.ok(fs.existsSync(path.join(groupsDir, 'inbox.jsonl')), '应写入 groups/inbox.jsonl');
  assert.equal(groupFiles().length, 1, '只应有一个分组文件');
  assert.equal(items.length, 1);
  assert.equal(items[0].anchor.text, 'h.handleDescribeEventCenterEvents(c)');
  assert.equal(items[0].anchor.line, 6);
  assert.equal(items[0].label, '测试书签');
  assert.ok(items[0].anchor.before.length >= 1);
  assert.deepEqual(items[0].anchor.scope.slice(-1), ['case "DescribeEventCenterEvents"']);

  console.log('update moves group file');
  await commandHandlers.get('codemark.update')(items[0].id, {
    label: '入口开关',
    tags: ['入口', '云API'],
    group: 'data-plane',
    status: 'reading',
    summary: '所有 action 的总入口',
  });
  items = readBookmarks();
  assert.equal(items[0].label, '入口开关');
  assert.equal(items[0].group, 'data-plane');
  assert.deepEqual(items[0].tags, ['入口', '云API']);
  assert.ok(fs.existsSync(path.join(groupsDir, 'data-plane.jsonl')), '应写入 groups/data-plane.jsonl');
  assert.ok(!fs.existsSync(path.join(groupsDir, 'inbox.jsonl')), '原分组文件应被清掉');
  assert.equal(readGroup('data-plane.jsonl').length, 1);

  console.log('delete -> trash');
  await commandHandlers.get('codemark.delete')(items[0].id);
  items = readBookmarks();
  assert.equal(items.length, 0);
  const trash = fs.readFileSync(path.join(storage, 'trash.jsonl'), 'utf8').trim().split('\n');
  assert.equal(trash.length, 1);

  console.log('undo restores');
  await commandHandlers.get('codemark.undo')();
  items = readBookmarks();
  assert.equal(items.length, 1);
  assert.equal(items[0].label, '入口开关');
  assert.ok(fs.existsSync(path.join(groupsDir, 'data-plane.jsonl')), '撤销应把分组文件写回来');

  console.log('redo removes again');
  await commandHandlers.get('codemark.redo')();
  assert.equal(readBookmarks().length, 0);
  await commandHandlers.get('codemark.undo')();

  console.log('import ai jsonl');
  const aiLine = JSON.stringify({
    v: 1,
    id: 'bm-ai-1',
    group: 'troubleshooting',
    tags: ['易错'],
    label: 'AI 写入的一条',
    summary: '来自导入',
    status: 'todo',
    anchor: { file: 'api.go', line: 9, text: '\th.handleOther(c)', before: ['case "Other":'], after: ['}'] },
    source: 'ai',
  });
  await commandHandlers.get('codemark.importText')(aiLine);
  items = readBookmarks();
  assert.equal(items.length, 2);
  assert.ok(items.some((b) => b.id === 'bm-ai-1'));
  assert.ok(fs.existsSync(path.join(groupsDir, 'troubleshooting.jsonl')), '导入应按分组写入文件');
  assert.equal(readGroup('troubleshooting.jsonl')[0].group, 'troubleshooting');
  assert.equal(readGroup('data-plane.jsonl').length, 1, '其它分组不应被改');

  console.log('validate writes report');
  await commandHandlers.get('codemark.validate')();
  const report = JSON.parse(fs.readFileSync(path.join(storage, '.report.json'), 'utf8'));
  assert.equal(report.summary.total, 2);
  assert.equal(report.summary.exact, 2);

  console.log('export outline');
  await commandHandlers.get('codemark.exportOutline')();
  const outlineIndex = fs.readFileSync(path.join(storage, 'outline.md'), 'utf8');
  assert.ok(outlineIndex.includes('数据面'), '索引应列出分组');
  assert.ok(outlineIndex.includes('outline/data-plane.md'), '索引应链接到分组 outline');
  const dataOutline = fs.readFileSync(path.join(storage, 'outline', 'data-plane.md'), 'utf8');
  const tsOutline = fs.readFileSync(path.join(storage, 'outline', 'troubleshooting.md'), 'utf8');
  assert.ok(dataOutline.includes('入口开关'));
  assert.ok(tsOutline.includes('AI 写入的一条'));
  assert.ok(!dataOutline.includes('AI 写入的一条'), '分组 outline 不应混入其它分组');

  console.log('skills marker');
  const skillsContent = fs.readFileSync(path.join(storage, 'skills.md'), 'utf8');
  assert.ok(skillsContent.startsWith('<!-- codemark-skills:'), 'skills.md 应带内容指纹');
  assert.ok(skillsContent.includes('groups/<group-id>.jsonl'));
  assert.ok(skillsContent.includes('不要读其它分组'));

  console.log('anchor drift heals');
  const shifted = source.replace('package handlers', 'package handlers\n\n// 新增两行\n// 再来一行');
  fs.writeFileSync(path.join(workspaceDir, 'api.go'), shifted);
  await commandHandlers.get('codemark.validate')();
  items = readBookmarks();
  const healed = items.find((b) => b.label === '入口开关');
  assert.equal(healed.anchor.line, 9, `实际 ${healed.anchor.line}`);

  console.log('history snapshots exist');
  const history = fs.readdirSync(path.join(storage, 'history'));
  assert.ok(history.some((f) => f.startsWith('state-')), '没有历史快照');

  console.log('code lens');
  const { LensProvider } = require('../out/lenses');
  const cfg = JSON.parse(fs.readFileSync(path.join(storage, 'config.json'), 'utf8'));
  const lensProvider = new LensProvider(
    { bookmarks: readBookmarks(), config: cfg },
    { currentBranch: async () => 'master' },
  );
  const lensDoc = makeDocument(fs.readFileSync(path.join(workspaceDir, 'api.go'), 'utf8'), path.join(workspaceDir, 'api.go'));
  const lenses = await lensProvider.provideCodeLenses(lensDoc);
  assert.equal(lenses.length, 2, `期望 2 条 CodeLens，实际 ${lenses.length}`);
  assert.equal(lenses[0].command.command, 'codemark.focusEntry');
  assert.ok(lenses.some((l) => l.command.title.includes('数据面')), '标题应带分组名');
  const { displayWidth } = require('../out/text');
  assert.ok(
    lenses.every((l) => displayWidth(l.command.title) <= 82),
    `标题超出显示宽度：${lenses.map((l) => displayWidth(l.command.title))}`,
  );
  assert.equal(lenses[0].range.start.line, 8);
  configValues.labelStyle = 'off';
  assert.equal((await lensProvider.provideCodeLenses(lensDoc)).length, 0, 'labelStyle=off 时不应有 CodeLens');
  delete configValues.labelStyle;
  lensProvider.dispose();

  console.log('legacy migration');
  const legacyEntry = JSON.stringify({
    v: 1,
    id: 'bm-legacy',
    group: 'legacy-x',
    label: '旧版单文件里的一条',
    anchor: { file: 'api.go', line: 9, text: 'h.handleOther(c)' },
    source: 'human',
  });
  fs.writeFileSync(path.join(storage, 'bookmarks.jsonl'), `${legacyEntry}\n`);
  await commandHandlers.get('codemark.validate')();
  assert.ok(fs.existsSync(path.join(groupsDir, 'legacy-x.jsonl')), '旧文件应拆分到 groups/');
  assert.ok(!fs.existsSync(path.join(storage, 'bookmarks.jsonl')), '旧文件应被移走');
  assert.equal(readBookmarks().length, 3);
  const historyFiles = fs.readdirSync(path.join(storage, 'history'));
  assert.ok(
    historyFiles.some((f) => f.startsWith('legacy-bookmarks-')),
    '旧文件应在 history 留底',
  );

  console.log('git ref: branch / commit / missing / no-ref');
  const apiPath = path.join(workspaceDir, 'api.go');
  const git = (...args) => execFileSync('git', ['-C', workspaceDir, ...args], { encoding: 'utf8' }).trim();
  const gitCommit = (message) =>
    execFileSync(
      'git',
      ['-C', workspaceDir, '-c', 'user.name=CodeMark Test', '-c', 'user.email=test@example.com', 'commit', '-m', message],
      { encoding: 'utf8' },
    );

  git('-c', 'init.defaultBranch=master', 'init');
  git('config', 'user.name', 'CodeMark Test');
  git('config', 'user.email', 'test@example.com');
  git('add', 'api.go');
  gitCommit('master baseline');
  const headBefore = git('rev-parse', '--abbrev-ref', 'HEAD');
  assert.equal(headBefore, 'master');

  git('checkout', '-b', 'feat/ref-b');
  fs.writeFileSync(apiPath, `// branch b\n${fs.readFileSync(apiPath, 'utf8')}`);
  git('add', 'api.go');
  gitCommit('branch b: shift one line');
  git('checkout', 'master');

  const target = readBookmarks().find((b) => b.label === '入口开关');
  assert.ok(target, '找不到入口开关');
  const originalLine = target.anchor.line;

  await commandHandlers.get('codemark.update')(target.id, {
    ref: { kind: 'branch', name: 'feat/ref-b' },
  });
  await commandHandlers.get('codemark.validate')();
  let after = readBookmarks().find((b) => b.id === target.id);
  assert.equal(after.anchor.ref.kind, 'branch');
  assert.equal(after.anchor.ref.name, 'feat/ref-b');
  assert.equal(after.anchor.line, originalLine + 1, `分支内容应让行号 +1，实际 ${after.anchor.line}`);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'master', '校验不能切换分支');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', '校验不能改动工作区');

  git('checkout', 'feat/ref-b');
  fs.writeFileSync(apiPath, `// branch b2\n${fs.readFileSync(apiPath, 'utf8')}`);
  git('add', 'api.go');
  gitCommit('branch b: shift another line');
  git('checkout', 'master');
  await commandHandlers.get('codemark.validate')();
  after = readBookmarks().find((b) => b.id === target.id);
  assert.equal(after.anchor.line, originalLine + 2, 'branch 应跟随新 tip');

  const short6 = git('rev-parse', '--short=6', 'feat/ref-b');
  await commandHandlers.get('codemark.update')(target.id, {
    ref: { kind: 'commit', name: short6 },
  });
  await commandHandlers.get('codemark.validate')();
  after = readBookmarks().find((b) => b.id === target.id);
  assert.equal(after.anchor.ref.kind, 'commit');
  assert.equal(after.anchor.line, originalLine + 2, 'commit 应读到对应版本');

  const beforeInvalid = JSON.stringify(after.anchor.ref);
  errors.length = 0;
  await commandHandlers.get('codemark.update')(target.id, {
    ref: { kind: 'commit', name: short6.slice(0, 5) },
  });
  assert.ok(errors.some((e) => e.includes('Commit 必须是至少 6 位十六进制')), '5 位 commit 应报错');
  after = readBookmarks().find((b) => b.id === target.id);
  assert.equal(JSON.stringify(after.anchor.ref), beforeInvalid, '非法 commit 不应写入');
  errors.length = 0; // 这条告警是预期内的

  await commandHandlers.get('codemark.update')(target.id, {
    ref: { kind: 'branch', name: 'feat/nope' },
  });
  await commandHandlers.get('codemark.validate')();
  const refReport = JSON.parse(fs.readFileSync(path.join(storage, '.report.json'), 'utf8'));
  const refIssue = refReport.issues.find((i) => i.id === target.id);
  assert.ok(refIssue, '不存在的 ref 应出现在报告里');
  assert.equal(refIssue.status, 'missing');
  assert.ok(refIssue.error.includes('本地分支和远程跟踪都没有'), refIssue.error);
  after = readBookmarks().find((b) => b.id === target.id);
  assert.equal(after.anchor.line, originalLine + 2, 'ref 失效不应改写行号');

  const noRef = readBookmarks().find((b) => b.label === 'AI 写入的一条');
  assert.equal(noRef.anchor.ref, undefined, '旧书签应保持无 ref');
  const noRefIssue = refReport.issues.find((i) => i.id === noRef.id);
  assert.ok(!noRefIssue || noRefIssue.status !== 'missing', '无 ref 的书签仍按工作区校验');

  console.log('git ref: 文件在 ref 里不存在');
  fs.writeFileSync(path.join(workspaceDir, 'only-master.go'), 'package onlymaster\n');
  git('add', 'only-master.go');
  gitCommit('only on master');
  await commandHandlers.get('codemark.importText')(
    JSON.stringify({
      v: 1,
      id: 'bm-ref-missing-file',
      group: 'troubleshooting',
      label: 'ref 里没有这个文件',
      anchor: {
        file: 'only-master.go',
        line: 1,
        text: 'package onlymaster',
        ref: { kind: 'branch', name: 'feat/ref-b' },
      },
      source: 'human',
    }),
  );
  await commandHandlers.get('codemark.validate')();
  const fileReport = JSON.parse(fs.readFileSync(path.join(storage, '.report.json'), 'utf8'));
  const fileIssue = fileReport.issues.find((i) => i.id === 'bm-ref-missing-file');
  assert.ok(fileIssue, 'ref 缺文件应出现在报告里');
  assert.equal(fileIssue.status, 'missing');
  assert.ok(fileIssue.error.includes('下没有文件'), fileIssue.error);

  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'master', '全程不能切换分支');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', '全程不能改动工作区');

  console.log('legacy history snapshot migration');
  const indexPath = path.join(storage, 'history', 'index.json');
  const sample = readBookmarks()[0];
  const oldSnapName = 'state-old.jsonl';
  fs.writeFileSync(path.join(storage, 'history', oldSnapName), `${JSON.stringify(sample)}\n`);
  fs.writeFileSync(
    indexPath,
    JSON.stringify({
      entries: [{ snap: oldSnapName, ts: new Date().toISOString(), action: '旧版快照' }],
      cursor: 0,
    }),
  );
  await commandHandlers.get('codemark.validate')();
  const migratedIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  assert.ok(
    migratedIndex.entries.every((e) => e.snap.endsWith('.json')),
    '历史索引应指向新格式快照',
  );
  assert.ok(fs.existsSync(path.join(storage, 'history', 'state-old.json')), '应生成新格式快照');
  assert.ok(fs.existsSync(path.join(storage, 'history', oldSnapName)), '旧快照应保留备查');

  console.log('git remote: 远程跟踪 / 本地 FF / 非 FF 拒绝');
  const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codemark-remote-'));
  git('init', '--bare', remoteDir);
  git('remote', 'add', 'origin', remoteDir);
  git('push', 'origin', 'master');
  git('push', 'origin', 'feat/ref-b');
  git('branch', '-D', 'feat/ref-b');
  git('update-ref', '-d', 'refs/remotes/origin/feat/ref-b');

  await commandHandlers.get('codemark.update')(target.id, {
    ref: { kind: 'branch', name: 'feat/ref-b' },
  });
  await commandHandlers.get('codemark.validate')();
  const noTracking = JSON.parse(fs.readFileSync(path.join(storage, '.report.json'), 'utf8'));
  const noTrackingIssue = noTracking.issues.find((i) => i.id === target.id);
  assert.ok(noTrackingIssue, '没有本地/远程跟踪时应报错');
  assert.equal(noTrackingIssue.status, 'missing');
  assert.ok(noTrackingIssue.error.includes('本地分支和远程跟踪都没有'), noTrackingIssue.error);

  await commandHandlers.get('codemark.fetchRefs')('data-plane');
  assert.ok(git('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/feat/ref-b').length >= 6);
  assert.equal(git('branch', '--list', 'feat/ref-b'), '', '远程分支不应创建本地分支');
  await commandHandlers.get('codemark.validate')();
  after = readBookmarks().find((b) => b.id === target.id);
  assert.equal(after.anchor.line, originalLine + 2, '拉取后应能读远程跟踪分支');

  // 本地分支落后远程时，拉取应 FF 本地分支
  git('branch', 'ff-local', 'master');
  git('checkout', 'ff-local');
  fs.appendFileSync(apiPath, '// ff remote commit\n');
  git('add', 'api.go');
  gitCommit('ff remote commit');
  git('push', 'origin', 'ff-local');
  git('checkout', 'master');
  git('branch', '-f', 'ff-local', 'ff-local~1');
  assert.notEqual(git('rev-parse', 'ff-local'), git('rev-parse', 'origin/ff-local'));

  await commandHandlers.get('codemark.importText')(
    JSON.stringify({
      v: 1,
      id: 'bm-ff-local',
      group: 'troubleshooting',
      label: '本地分支快进',
      anchor: {
        file: 'api.go',
        line: 1,
        text: 'package handlers',
        ref: { kind: 'branch', name: 'ff-local' },
      },
      source: 'human',
    }),
  );

  // 本地与远程分叉时，只报错不动本地分支
  git('checkout', '-b', 'diverge');
  fs.appendFileSync(apiPath, '// diverge base\n');
  git('add', 'api.go');
  gitCommit('diverge base');
  git('push', 'origin', 'diverge');
  fs.appendFileSync(apiPath, '// diverge local\n');
  git('add', 'api.go');
  git('commit', '--amend', '--no-edit');
  git('checkout', 'master');
  const divergeBefore = git('rev-parse', 'diverge');

  await commandHandlers.get('codemark.importText')(
    JSON.stringify({
      v: 1,
      id: 'bm-diverge',
      group: 'troubleshooting',
      label: '分叉的本地分支',
      anchor: {
        file: 'api.go',
        line: 1,
        text: 'package handlers',
        ref: { kind: 'branch', name: 'diverge' },
      },
      source: 'human',
    }),
  );
  await commandHandlers.get('codemark.importText')(
    JSON.stringify({
      v: 1,
      id: 'bm-master',
      group: 'troubleshooting',
      label: '当前分支',
      anchor: {
        file: 'api.go',
        line: 1,
        text: 'package handlers',
        ref: { kind: 'branch', name: 'master' },
      },
      source: 'human',
    }),
  );

  await commandHandlers.get('codemark.fetchRefs')();
  assert.equal(
    git('rev-parse', 'ff-local'),
    git('rev-parse', 'origin/ff-local'),
    '落后的本地分支应被快进',
  );
  assert.equal(git('rev-parse', 'diverge'), divergeBefore, '非快进不应改动本地分支');
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'master', '拉取不能切换分支');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', '拉取不能改动工作区');
  errors.length = 0; // 分叉分支的告警是预期内的

  console.log('检出模式：checkout / 保留 / 恢复');
  await commandHandlers.get('codemark.setCheckoutMode')(true);
  await commandHandlers.get('codemark.reveal')(target.id);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feat/ref-b', '应检出书签绑定的分支');
  assert.ok(git('branch', '--list', 'feat/ref-b').includes('feat/ref-b'), '应创建本地跟踪分支');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'checkout 后工作区应干净');

  errors.length = 0;
  await commandHandlers.get('codemark.setCheckoutMode')(false);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feat/ref-b', '默认应保留当前分支');

  await commandHandlers.get('codemark.setCheckoutMode')(true);
  const masterBookmark = readBookmarks().find((b) => b.id === 'bm-master');
  await commandHandlers.get('codemark.reveal')(masterBookmark.id);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'master', '应检出 master');

  const originalWarn = mock.window.showWarningMessage;
  mock.window.showWarningMessage = async (msg) =>
    String(msg).includes('恢复到勾选前') ? '恢复原分支' : undefined;
  await commandHandlers.get('codemark.setCheckoutMode')(false);
  mock.window.showWarningMessage = originalWarn;
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feat/ref-b', '应恢复勾选前的分支');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', '恢复后工作区应干净');
  errors.length = 0;

  if (errors.length > 0) {
    console.error('命令报错：', errors);
    process.exitCode = 1;
  }
  console.log('\n集成测试通过');
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
