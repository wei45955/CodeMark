/* eslint-disable no-console */
/**
 * 用最小 vscode mock 跑一遍扩展主流程，验证真实文件读写、撤销栈和命令接线。
 * 不覆盖 UI 渲染（webview 由浏览器执行）。
 */
const assert = require('node:assert');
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
  const lensProvider = new LensProvider({ bookmarks: readBookmarks(), config: cfg });
  const lensDoc = makeDocument(fs.readFileSync(path.join(workspaceDir, 'api.go'), 'utf8'), path.join(workspaceDir, 'api.go'));
  const lenses = lensProvider.provideCodeLenses(lensDoc);
  assert.equal(lenses.length, 2, `期望 2 条 CodeLens，实际 ${lenses.length}`);
  assert.equal(lenses[0].command.command, 'codemark.reveal');
  assert.ok(lenses.some((l) => l.command.title.includes('数据面')), '标题应带分组名');
  assert.equal(lenses[0].range.start.line, 8);
  configValues.labelStyle = 'off';
  assert.equal(lensProvider.provideCodeLenses(lensDoc).length, 0, 'labelStyle=off 时不应有 CodeLens');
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
