import * as path from 'path';
import * as vscode from 'vscode';
import { arrange, rootOf } from './arrange';
import { buildAiPrompt, buildReport } from './aiDocs';
import { Decorator } from './decorations';
import { bookmarksForDocument, fileOfUri, refOfUri, sameRef } from './docMatch';
import { GitRefReader } from './gitRefs';
import { LensProvider } from './lenses';
import { PanelProvider } from './panel';
import { REF_SCHEME, RefDocumentProvider, parseRefDocUri, refDocUri } from './refDocs';
import { healAnchors, Resolver } from './resolver';
import { collectTags, nextId, normalizePath, nowIso, parseBookmarks } from './schema';
import { collectCalls, definitionAt, describeScope, resolveCallPosition, functionRange } from './scope';
import { Store } from './store';
import { Bookmark, BookmarkStatus, DEFAULT_GROUP, GitRef } from './types';

let output: vscode.OutputChannel;

function log(message: string): void {
  output?.appendLine(message);
}

function relPath(uri: vscode.Uri): string {
  return normalizePath(vscode.workspace.asRelativePath(uri, false));
}

function snippet(text: string, max = 42): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function collectDescendants(bookmarks: Bookmark[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const b of bookmarks) {
      if (b.parentId && out.has(b.parentId) && !out.has(b.id)) {
        out.add(b.id);
        changed = true;
      }
    }
  }
  return out;
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel('CodeMark');
  context.subscriptions.push(output);

  const config = vscode.workspace.getConfiguration('codemark');
  const storageRel = normalizePath(config.get('storageDir', '.vscode/.codemark'));
  const historyLimit = config.get('historyLimit', 50);

  const folder: vscode.WorkspaceFolder | undefined = vscode.workspace.workspaceFolders?.[0];
  const root = folder?.uri ?? vscode.Uri.file('/nonexistent');
  let store = new Store(root, storageRel, historyLimit);
  const git = new GitRefReader(root);
  let resolver = new Resolver(root, git);
  const refDocs = new RefDocumentProvider(git);
  let checkoutMode = false;
  const checkoutOriginals = new Map<string, string>();
  let checkoutBusy = false;
  context.subscriptions.push(
    git,
    refDocs,
    vscode.workspace.registerTextDocumentContentProvider(REF_SCHEME, refDocs),
  );
  if (folder) {
    void store.reload();
  }

  const decorator = new Decorator(store, store.root, git);
  const panel = new PanelProvider(context, store, resolver);
  const lens = new LensProvider(store, git);
  context.subscriptions.push(store, decorator, panel, lens);
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ scheme: '*' }, lens),
    vscode.workspace.onDidChangeTextDocument(() => lens.refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('codemark.labelStyle')) {
        lens.refresh();
      }
    }),
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(PanelProvider.viewType, panel, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusBar.command = 'codemark.open';
  context.subscriptions.push(statusBar);

  let timer: NodeJS.Timeout | undefined;
  const scheduleReload = (): void => {
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      if (store.isWriting()) {
        return;
      }
      void store.reload().then(() => {
        resolver.invalidate();
        decorator.refreshAll();
        lens.refresh();
        void panel.postState();
      });
    }, 300);
  };
  if (folder) {
    const watchers = [
      vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, `${storageRel}/groups/*.jsonl`),
      ),
      // 旧版单文件，保留监听以便迁移后仍能感知手写改动
      vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, `${storageRel}/bookmarks.jsonl`),
      ),
    ];
    for (const watcher of watchers) {
      context.subscriptions.push(watcher);
      watcher.onDidChange(scheduleReload);
      watcher.onDidCreate(scheduleReload);
      watcher.onDidDelete(scheduleReload);
    }
  }

  const ensure = async (): Promise<Store> => {
    await store.ensureInit();
    await store.reload();
    return store;
  };

  const commit = async (next: Bookmark[], action: string): Promise<void> => {
    const changed = await store.commit(next, action);
    if (changed) {
      resolver.invalidate();
      decorator.refreshAll();
      void panel.postState();
    }
  };

  const currentGroup = (): string => store.config.lastGroup ?? DEFAULT_GROUP;

  const addBookmark = async (args?: { parentId?: string; groupId?: string }): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showWarningMessage('先把光标放到要标记的代码行。');
      return;
    }
    const s = await ensure();
    const doc = editor.document;
    const refInfo = parseRefDocUri(doc.uri);
    const file = refInfo ? refInfo.file : relPath(doc.uri);
    const line = editor.selection.active.line;
    const { symbol, scope } = await describeScope(doc, line);
    const lineText = doc.lineAt(line).text;

    const caseLabel = scope.find((item) => item.startsWith('case '));
    const suggestion = caseLabel ?? symbol ?? snippet(lineText) ?? '新书签';
    const label = await vscode.window.showInputBox({
      title: `CodeMark · 添加书签（${s.config.groups.find((g) => g.id === (args?.groupId ?? currentGroup()))?.name ?? '未分类'}）`,
      prompt: '一句话标题，回车保存，Esc 取消',
      value: suggestion,
      valueSelection: [0, suggestion.length],
    });
    if (label === undefined) {
      return;
    }

    const existing = new Set(s.bookmarks.map((b) => b.id));
    const now = nowIso();
    const group = args?.groupId ?? currentGroup();
    const siblings = s.bookmarks.filter((b) => (b.parentId ?? null) === (args?.parentId ?? null));
    const bookmark: Bookmark = {
      v: 1,
      id: nextId(label || snippet(lineText), existing),
      group,
      tags: [],
      label: label.trim() || snippet(lineText),
      summary: '',
      status: 'todo',
      role: args?.parentId ? 'impl' : 'entry',
      parentId: args?.parentId ?? null,
      order: siblings.length + 1,
      anchor: {
        file,
        line: line + 1,
        text: lineText.trim(),
        before: [doc.lineAt(Math.max(0, line - 2)).text.trim(), doc.lineAt(Math.max(0, line - 1)).text.trim()],
        after: line + 1 < doc.lineCount ? [doc.lineAt(line + 1).text.trim()] : [],
        symbol,
        scope,
        ref: refInfo?.ref,
      },
      source: 'human',
      createdAt: now,
      updatedAt: now,
    };
    await commit([...s.bookmarks, bookmark], `添加书签「${bookmark.label}」`);
    if (s.config.lastGroup !== group) {
      await s.updateConfig({ ...s.config, lastGroup: group });
    }
    await reveal(bookmark.id);
  };

  const repoHasDirtyDocs = (repo: string): boolean =>
    vscode.workspace.textDocuments.some((doc) => {
      if (!doc.isDirty || doc.isUntitled || doc.uri.scheme === 'codemark-ref') {
        return false;
      }
      const file = fileOfUri(doc.uri);
      if (!file) {
        return false;
      }
      const abs = path.join(store.root.fsPath, file);
      return abs === repo || abs.startsWith(repo + path.sep);
    });

  const reveal = async (id: string, preserveFocus = false): Promise<void> => {
    const bookmark = store.bookmarks.find((b) => b.id === id);
    if (!bookmark) {
      return;
    }
    panel.setActive(id);
    const resolution = await resolver.resolve(bookmark);

    const branchRef = bookmark.anchor.ref?.kind === 'branch' ? bookmark.anchor.ref : undefined;
    const current = branchRef ? await git.currentBranch(bookmark.anchor.file) : undefined;
    const onCurrent = Boolean(
      branchRef && current && (branchRef.name === current || branchRef.name.endsWith(`/${current}`)),
    );

    // 当前分支已经是它，或开着检出模式：都打开真实文件，LSP/跳转都可用
    if (branchRef && (onCurrent || checkoutMode)) {
      if (resolution.status === 'missing') {
        void vscode.window.showWarningMessage(
          `该分支下找不到文件或锚点：${bookmark.anchor.file}:${bookmark.anchor.line}`,
        );
        return;
      }
      if (!onCurrent) {
        const repo = await git.repoRootFor(bookmark.anchor.file);
        if (!repo) {
          void vscode.window.showWarningMessage(`不在 git 仓库内：${bookmark.anchor.file}`);
          return;
        }
        if (repoHasDirtyDocs(repo)) {
          void vscode.window.showWarningMessage('该仓库有未保存的文件，先保存再切换分支。');
          return;
        }
        const checked = await git.checkout(bookmark.anchor.file, branchRef.name);
        if (!checked.ok) {
          void vscode.window.showWarningMessage(`检出分支失败：${checked.error}`);
          return;
        }
        if (checked.previous && checked.previous !== checked.branch && !checkoutOriginals.has(repo)) {
          checkoutOriginals.set(repo, checked.previous);
        }
      }
      resolver.invalidate();
      resolver.refreshRefs();
      lens.refresh();
      decorator.refreshAll();
      void panel.postState();
      const realUri = vscode.Uri.joinPath(store.root, bookmark.anchor.file);
      try {
        const doc = await vscode.workspace.openTextDocument(realUri);
        const line = Math.min(resolution.line - 1, Math.max(0, doc.lineCount - 1));
        const editor = await vscode.window.showTextDocument(doc, {
          preview: true,
          preserveFocus,
          selection: new vscode.Range(line, 0, line, 0),
        });
        editor.revealRange(
          new vscode.Range(line, 0, line, 0),
          vscode.TextEditorRevealType.InCenterIfOutsideViewport,
        );
        void decorator.refresh(editor);
      } catch {
        void vscode.window.showWarningMessage(`打不开 ${bookmark.anchor.file}。`);
      }
      return;
    }

    const uri = bookmark.anchor.ref
      ? refDocUri(bookmark.anchor.file, bookmark.anchor.ref)
      : vscode.Uri.joinPath(store.root, bookmark.anchor.file);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc, {
        preview: true,
        preserveFocus,
        selection: new vscode.Range(resolution.line - 1, 0, resolution.line - 1, 0),
      });
      const line = Math.min(resolution.line - 1, doc.lineCount - 1);
      editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      decorator.refresh(editor);
    } catch {
      void vscode.window.showWarningMessage(`打不开 ${bookmark.anchor.file}，文件可能已移动。`);
    }
  };

  const setCheckoutMode = async (next: boolean): Promise<void> => {
    if (checkoutBusy) {
      return;
    }
    checkoutBusy = true;
    try {
      if (next) {
        checkoutMode = true;
        panel.setCheckoutMode(true);
        void vscode.window.setStatusBarMessage(
          'CodeMark: 检出模式已开启；点开分支书签会切换仓库分支',
          5000,
        );
        return;
      }

      checkoutMode = false;
      panel.setCheckoutMode(false);
      const changed: { repo: string; branch: string; current?: string }[] = [];
      for (const [repo, branch] of checkoutOriginals) {
        const current = await git.currentBranchOfRepo(repo);
        if (current !== branch) {
          changed.push({ repo, branch, current });
        }
      }
      if (changed.length === 0) {
        checkoutOriginals.clear();
        return;
      }

      const detail = changed
        .map((c) => `${path.basename(c.repo)}: ${c.current ?? 'detached HEAD'} → ${c.branch}`)
        .join('\n');
      const pick = await vscode.window.showWarningMessage(
        `CodeMark 切换过 ${changed.length} 个仓库的分支，要恢复到勾选前的状态吗？`,
        { modal: true, detail },
        '恢复原分支',
        '保留当前分支',
      );
      if (pick === '恢复原分支') {
        const failures: string[] = [];
        for (const c of changed) {
          const restored = await git.checkoutRepo(c.repo, c.branch);
          if (!restored.ok) {
            failures.push(`${path.basename(c.repo)}: ${restored.error}`);
          }
        }
        resolver.invalidate();
        resolver.refreshRefs();
        lens.refresh();
        decorator.refreshAll();
        void panel.postState();
        if (failures.length > 0) {
          void vscode.window.showErrorMessage(`恢复分支失败：${failures.join('；')}`);
        }
      }
      checkoutOriginals.clear();
    } finally {
      checkoutBusy = false;
    }
  };

  /** 光标落到某条书签所在行时，面板自动切到那一条。 */
  let activeTimer: NodeJS.Timeout | undefined;
  const syncActiveFromCursor = (): void => {
    if (activeTimer) {
      clearTimeout(activeTimer);
    }
    activeTimer = setTimeout(async () => {
      activeTimer = undefined;
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }
      const line = editor.selection.active.line + 1;
      const inFile = await bookmarksForDocument(store, editor.document, git);
      if (inFile.length === 0) {
        return;
      }
      const exact = inFile.find((b) => b.anchor.line === line);
      if (exact) {
        panel.setActive(exact.id);
        return;
      }
      if (inFile.length > 60) {
        return;
      }
      void (async () => {
        for (const b of inFile) {
          const r = await resolver.resolve(b);
          if (r.line === line) {
            panel.setActive(b.id);
            return;
          }
        }
      })();
    }, 120);
  };

  const updateBookmark = async (id: string, patch: Record<string, unknown>): Promise<void> => {
    const s = await ensure();
    const index = s.bookmarks.findIndex((b) => b.id === id);
    if (index < 0) {
      return;
    }
    const current = s.bookmarks[index];
    const next: Bookmark = { ...current };
    if (typeof patch.label === 'string' && patch.label.trim()) {
      next.label = patch.label.trim();
    }
    if (typeof patch.summary === 'string') {
      next.summary = patch.summary;
    }
    if (typeof patch.detail === 'string') {
      next.detail = patch.detail;
    }
    if (typeof patch.group === 'string' && patch.group) {
      next.group = patch.group;
    }
    if (typeof patch.status === 'string') {
      next.status = patch.status as BookmarkStatus;
    }
    if (Array.isArray(patch.tags)) {
      next.tags = patch.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
    }
    if (patch.ref !== undefined) {
      if (patch.ref === null) {
        next.anchor = { ...next.anchor };
        delete next.anchor.ref;
      } else if (typeof patch.ref === 'object') {
        const raw = patch.ref as { kind?: unknown; name?: unknown };
        const kind = raw.kind === 'commit' ? 'commit' : 'branch';
        const name = typeof raw.name === 'string' ? raw.name.trim() : '';
        if (!name) {
          void vscode.window.showWarningMessage('分支/Commit 不能为空，留空请选择“当前工作区”。');
          return;
        }
        if (kind === 'commit' && !/^[0-9a-f]{6,40}$/i.test(name)) {
          void vscode.window.showWarningMessage('Commit 必须是至少 6 位十六进制。');
          return;
        }
        next.anchor = { ...next.anchor, ref: { kind, name } };
      }
    }
    if (patch.parentId !== undefined) {
      const parentId = typeof patch.parentId === 'string' && patch.parentId ? patch.parentId : null;
      const banned = collectDescendants(s.bookmarks, id);
      if (parentId && banned.has(parentId)) {
        void vscode.window.showWarningMessage('不能把节点挂到它自己的子树下。');
        return;
      }
      next.parentId = parentId;
    }
    next.updatedAt = nowIso();
    const list = [...s.bookmarks];
    list[index] = next;
    await commit(list, `编辑书签「${next.label}」`);
    if (next.group !== current.group) {
      const tags = collectTags(list, s.config);
      if (tags.length !== s.config.tags.length) {
        await s.updateConfig({ ...s.config, tags });
      }
    }
  };

  const deleteBookmark = async (id: string): Promise<void> => {
    const s = await ensure();
    const target = s.bookmarks.find((b) => b.id === id);
    if (!target) {
      return;
    }
    const banned = collectDescendants(s.bookmarks, id);
    const removed = s.bookmarks.filter((b) => banned.has(b.id));
    const list = s.bookmarks.filter((b) => !banned.has(b.id));
    await commit(list, `删除书签「${target.label}」${removed.length > 1 ? `（含 ${removed.length - 1} 个子节点）` : ''}`);
    await s.pushTrash(removed);
    const active = panel.getActive();
    if (active && banned.has(active)) {
      panel.setActive(undefined);
    }
    void vscode.window.setStatusBarMessage(`已删除「${target.label}」，可用 CodeMark: 恢复已删除的书签 找回`, 4000);
  };

  const traceChain = async (): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }
    const s = await ensure();
    const startDoc = editor.document;
    const startLine = editor.selection.active.line;
    const startCalls = collectCalls(startDoc, new vscode.Range(startLine, 0, startLine, 9999));
    if (startCalls.length === 0) {
      void vscode.window.showWarningMessage('当前行没有函数调用，追不了链路。把光标放到 case 分支或调用那一行。');
      return;
    }
    const start = startCalls[0];
    const nodes: { uri: vscode.Uri; doc: vscode.TextDocument; line: number; label: string; symbol?: string; scope: string[] }[] = [];
    const startScope = await describeScope(startDoc, startLine);
    nodes.push({
      uri: startDoc.uri,
      doc: startDoc,
      line: startLine,
      label: snippet(startDoc.lineAt(startLine).text, 36) || start.name,
      symbol: startScope.symbol,
      scope: startScope.scope,
    });

    let doc = startDoc;
    let call = start;
    const depth = vscode.workspace.getConfiguration('codemark').get('traceDepth', 6);
    for (let hop = 0; hop < depth; hop += 1) {
      const def = await definitionAt(doc, resolveCallPosition(call));
      if (!def) {
        void vscode.window.showInformationMessage(`「${call.name}」找不到定义，链路到此为止。`);
        break;
      }
      const targetDoc = await vscode.workspace.openTextDocument(def.uri);
      const targetLine = def.range.start.line;
      const targetScope = await describeScope(targetDoc, targetLine);
      nodes.push({
        uri: targetDoc.uri,
        doc: targetDoc,
        line: targetLine,
        label: targetScope.symbol ?? call.name,
        symbol: targetScope.symbol,
        scope: targetScope.scope,
      });
      const range = await functionRange(targetDoc, targetLine);
      const calls = range ? collectCalls(targetDoc, range) : [];
      const unique = new Map<string, { call: (typeof calls)[number]; count: number }>();
      for (const c of calls) {
        const existing = unique.get(c.name);
        if (existing) {
          existing.count += 1;
        } else {
          unique.set(c.name, { call: c, count: 1 });
        }
      }
      const picks: (vscode.QuickPickItem & { call?: (typeof calls)[number] })[] = [
        { label: '$(check) 结束，按当前链路创建', description: `${nodes.length} 个节点` },
        ...[...unique.values()]
          .sort((a, b) => a.call.line - b.call.line)
          .map((v) => ({
            label: v.call.name,
            description: `${relPath(targetDoc.uri)}:${v.call.line + 1}${v.count > 1 ? ` · ${v.count} 处` : ''}`,
            call: v.call,
          })),
      ];
      const pick = await vscode.window.showQuickPick(picks, {
        title: `CodeMark · 第 ${hop + 1} 跳（当前在 ${targetScope.symbol ?? call.name}）`,
        placeHolder: '继续追哪个调用？选“结束”就用当前链路建树',
      });
      if (!pick) {
        return;
      }
      if (!pick.call) {
        break;
      }
      call = pick.call;
      doc = targetDoc;
    }

    const existing = new Set(s.bookmarks.map((b) => b.id));
    const now = nowIso();
    const group = currentGroup();
    let parentId: string | null = null;
    const created: Bookmark[] = [];
    nodes.forEach((node, i) => {
      const lineText = node.doc.lineAt(node.line).text;
      const id = nextId(node.symbol ?? node.label, existing);
      existing.add(id);
      const bookmark: Bookmark = {
        v: 1,
        id,
        group,
        tags: [],
        label: `${String.fromCodePoint(0x2460 + Math.min(i, 19))} ${node.label}`,
        summary: '',
        status: 'todo',
        role: i === 0 ? 'entry' : i === nodes.length - 1 ? 'op' : 'impl',
        parentId,
        order: 1,
        anchor: {
          file: relPath(node.uri),
          line: node.line + 1,
          text: lineText.trim(),
          before: [
            node.doc.lineAt(Math.max(0, node.line - 2)).text.trim(),
            node.doc.lineAt(Math.max(0, node.line - 1)).text.trim(),
          ],
          after: node.line + 1 < node.doc.lineCount ? [node.doc.lineAt(node.line + 1).text.trim()] : [],
          symbol: node.symbol,
          scope: node.scope,
        },
        source: 'human',
        createdAt: now,
        updatedAt: now,
      };
      created.push(bookmark);
      parentId = id;
    });
    await commit([...s.bookmarks, ...created], `追踪链路（${created.length} 个节点）`);
    void vscode.window.showInformationMessage(`已创建 ${created.length} 个节点的链路，可在面板里改标题、拖顺序。`);
    panel.reveal();
  };

  const validate = async (): Promise<void> => {
    const s = await ensure();
    resolver.refreshRefs();
    const before = await resolver.resolveAll(s.bookmarks);
    if (s.parseErrors.length > 0) {
      log(`解析告警：\n${s.parseErrors.join('\n')}`);
    }

    const healed = healAnchors(s.bookmarks, before);
    if (healed.healed > 0) {
      await commit(healed.bookmarks, `跟随锚点漂移（${healed.healed} 条）`);
      resolver.invalidate();
    }

    const after = await resolver.resolveAll(store.bookmarks);
    const report = buildReport(store.bookmarks, after, s.parseErrors, nowIso());
    await vscode.workspace.fs.writeFile(s.reportUri, Buffer.from(report, 'utf8'));

    const counts: Record<string, number> = { exact: 0, moved: 0, fuzzy: 0, stale: 0, missing: 0 };
    for (const r of after.values()) {
      counts[r.status] = (counts[r.status] ?? 0) + 1;
    }
    const healedText = healed.healed > 0 ? `，自动跟随 ${healed.healed} 条` : '';
    const message = `锚点：${counts.exact} 精确 / ${counts.moved} 漂移 / ${counts.fuzzy} 模糊 / ${
      counts.stale + counts.missing
    } 未命中${healedText}`;
    const pick = await vscode.window.showInformationMessage(message, '打开报告');
    if (pick === '打开报告') {
      const doc = await vscode.workspace.openTextDocument(s.reportUri);
      await vscode.window.showTextDocument(doc, { preview: true });
    }
    void panel.postState();
  };

  const importText = async (text: string): Promise<void> => {
    const s = await ensure();
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    let content = trimmed;
    if (trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed) as unknown[];
        content = arr.map((item) => JSON.stringify(item)).join('\n');
      } catch (err) {
        void vscode.window.showErrorMessage(`不是合法 JSON 数组：${(err as Error).message}`);
        return;
      }
    }
    const parsed = parseBookmarks(content);
    const existing = new Set(s.bookmarks.map((b) => b.id));
    const fresh = parsed.bookmarks.filter((b) => !existing.has(b.id));
    const skipped = parsed.bookmarks.length - fresh.length;
    if (fresh.length === 0) {
      void vscode.window.showWarningMessage(
        `没有可导入的条目（${skipped} 条 id 重复）${parsed.errors.length ? `，${parsed.errors.length} 条格式错误` : ''}`,
      );
      return;
    }
    const now = nowIso();
    const normalized = fresh.map((b) => ({
      ...b,
      group: s.config.groups.some((g) => g.id === b.group) ? b.group : currentGroup(),
      source: 'ai' as const,
      updatedAt: now,
    }));
    await commit(
      [...s.bookmarks, ...(normalized as Bookmark[])],
      `导入 ${normalized.length} 条${skipped ? `（跳过重复 ${skipped}）` : ''}`,
    );
    const detail = parsed.errors.length > 0 ? `，${parsed.errors.length} 条格式错误` : '';
    void vscode.window.showInformationMessage(`已导入 ${normalized.length} 条${detail}。`);
    if (parsed.errors.length > 0) {
      log(`导入时的格式问题：\n${parsed.errors.join('\n')}`);
    }
  };

  const nextInChain = async (direction: 1 | -1): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }
    const arr = arrange(store.bookmarks);
    const cursor = editor.selection.active.line + 1;
    const inFile = (await bookmarksForDocument(store, editor.document, git))
      .map((b) => ({ b, line: b.anchor.line }))
      .sort((a, b) => a.line - b.line);
    if (inFile.length === 0) {
      return;
    }
    let current = inFile.find((x) => x.line === cursor) ?? inFile.find((x) => x.line > cursor) ?? inFile[inFile.length - 1];
    const byId = new Map(store.bookmarks.map((b) => [b.id, b]));
    const root = rootOf(current.b, byId);
    const chain = arr.ordered.filter((b) => {
      let cur: Bookmark | undefined = b;
      const guard = new Set<string>();
      while (cur && cur.id !== root.id && !guard.has(cur.id)) {
        guard.add(cur.id);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
      return cur?.id === root.id;
    });
    if (chain.length <= 1) {
      return;
    }
    const index = chain.findIndex((b) => b.id === current.b.id);
    const target = chain[Math.min(Math.max(index + direction, 0), chain.length - 1)];
    if (target) {
      await reveal(target.id);
    }
  };

  const reanchor = async (): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }
    const s = await ensure();
    const file = fileOfUri(editor.document.uri);
    if (!file) {
      return;
    }
    const ref = refOfUri(editor.document.uri);
    const line = editor.selection.active.line;
    const candidates = s.bookmarks.filter((b) => b.anchor.file === file && sameRef(b.anchor.ref, ref));
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage('当前文件没有书签。');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      candidates.map((b) => ({
        label: b.label,
        description: `${b.anchor.file}:${b.anchor.line}`,
        id: b.id,
      })),
      { title: '把哪条书签重新锚定到当前行？', placeHolder: `当前行 ${line + 1}` },
    );
    if (!picked) {
      return;
    }
    const { symbol, scope } = await describeScope(editor.document, line);
    const lineText = editor.document.lineAt(line).text;
    const list = s.bookmarks.map((b) =>
      b.id === picked.id
        ? {
            ...b,
            anchor: {
              file,
              line: line + 1,
              text: lineText.trim(),
              before: [
                editor.document.lineAt(Math.max(0, line - 2)).text.trim(),
                editor.document.lineAt(Math.max(0, line - 1)).text.trim(),
              ],
              after: line + 1 < editor.document.lineCount ? [editor.document.lineAt(line + 1).text.trim()] : [],
              ref,
              symbol,
              scope,
            },
            updatedAt: nowIso(),
          }
        : b,
    );
    await commit(list, `重新锚定「${picked.label}」`);
  };

  const register = (id: string, handler: (...args: any[]) => unknown): void => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: any[]) => {
        try {
          if (id !== 'codemark.open' && !vscode.workspace.workspaceFolders?.length) {
            throw new Error('请先打开一个工作区文件夹。');
          }
          return await handler(...args);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log(`[${id}] ${message}`);
          void vscode.window.showErrorMessage(`CodeMark: ${message}`);
          return undefined;
        }
      }),
    );
  };

  register('codemark.init', async () => {
    const s = store;
    const created = !(await s.isInitialized());
    await s.ensureInit();
    await s.reload();
    void panel.postState();
    const rel = vscode.workspace.asRelativePath(s.dir, false);
    void vscode.window.showInformationMessage(
      created ? `CodeMark 已初始化：${rel}` : `CodeMark 目录已存在：${rel}`,
    );
  });

  register('codemark.add', (args) => addBookmark(args as { parentId?: string; groupId?: string } | undefined));
  register('codemark.addChild', async (args) => {
    const id = (args as { id?: string } | undefined)?.id;
    if (id) {
      await addBookmark({ parentId: id });
      return;
    }
    const s = await ensure();
    const picked = await vscode.window.showQuickPick(
      s.bookmarks.map((b) => ({ label: b.label, description: `${b.anchor.file}:${b.anchor.line}`, id: b.id })),
      { title: '选择父节点' },
    );
    if (picked) {
      await addBookmark({ parentId: picked.id });
    }
  });
  register('codemark.trace', traceChain);
  register('codemark.open', async () => {
    await vscode.commands.executeCommand('codemark.notes.focus');
    void panel.postState();
  });
  register('codemark.reveal', (id, preserveFocus) =>
    reveal(id as unknown as string, Boolean(preserveFocus)),
  );
  register('codemark.focusEntry', (id) => panel.focusEntry(id as unknown as string));
  register('codemark.openRef', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showWarningMessage('先在编辑器里打开一个文件。');
      return;
    }
    const file = fileOfUri(editor.document.uri);
    if (!file) {
      void vscode.window.showWarningMessage('当前文件不在工作区内。');
      return;
    }
    const kindPick = await vscode.window.showQuickPick(
      [
        { label: '$(git-branch) 分支', value: 'branch' as const },
        { label: '$(git-commit) Commit', value: 'commit' as const },
      ],
      { title: '在哪个 ref 中打开当前文件？', placeHolder: '只读，不切换工作区' },
    );
    if (!kindPick) {
      return;
    }
    let name: string | undefined;
    if (kindPick.value === 'branch') {
      const branches = await git.branches(file);
      const manual = { label: '$(edit) 手动输入…' };
      const picked = await vscode.window.showQuickPick(
        [...branches.map((b) => ({ label: b })), manual],
        { title: '选择分支', placeHolder: '只读取该分支内容，不切换工作区' },
      );
      if (!picked) {
        return;
      }
      name = picked.label === manual.label ? await vscode.window.showInputBox({ prompt: '分支名' }) : picked.label;
    } else {
      name = await vscode.window.showInputBox({
        title: 'Commit',
        prompt: '至少 6 位十六进制',
        validateInput: (value) =>
          /^[0-9a-f]{6,40}$/i.test(value.trim()) ? undefined : '至少 6 位十六进制',
      });
    }
    if (!name || !name.trim()) {
      return;
    }
    const ref: GitRef = { kind: kindPick.value, name: name.trim() };
    const uri = refDocUri(file, ref);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const first = doc.getText().split(/\r?\n/, 1)[0] ?? '';
      if (first.startsWith('// CodeMark: ')) {
        void vscode.window.showWarningMessage(first.replace('// CodeMark: ', ''));
        return;
      }
      const line = Math.min(editor.selection.active.line, Math.max(0, doc.lineCount - 1));
      const shown = await vscode.window.showTextDocument(doc, {
        preview: true,
        selection: new vscode.Range(line, 0, line, 0),
      });
      shown.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    } catch (err) {
      void vscode.window.showErrorMessage(`打开 ${ref.kind === 'branch' ? '分支' : 'Commit'} 失败：${(err as Error).message}`);
    }
  });
  register('codemark.setCheckoutMode', (value) => setCheckoutMode(Boolean(value)));
  register('codemark.fetchRefs', async (groupId) => {
    const s = await ensure();
    const scope = typeof groupId === 'string' && groupId ? groupId : undefined;
    const refs = s.bookmarks
      .filter((b) => b.anchor.ref?.kind === 'branch' && (!scope || b.group === scope))
      .map((b) => ({ file: b.anchor.file, name: b.anchor.ref!.name }));
    if (refs.length === 0) {
      void vscode.window.showInformationMessage('当前范围没有绑定分支的书签。');
      return;
    }
    const results = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'CodeMark: 拉取涉及的远程分支' },
      () => git.fetchBranches(refs),
    );
    resolver.refreshRefs();
    await panel.postState();
    const failed = results.filter((r) => !r.ok);
    const fastForwarded = results.filter((r) => r.local === 'ff');
    const current = results.filter((r) => r.local === 'current');
    const summary = `更新 ${results.length} 个远程跟踪，快进 ${fastForwarded.length} 个本地分支`;
    const currentHint =
      current.length > 0
        ? `\n当前分支需手动处理：${current.map((r) => r.branch).join('、')}（git pull --ff-only）`
        : '';
    if (failed.length > 0) {
      log(`拉取失败：\n${failed.map((f) => `${f.branch}: ${f.error}`).join('\n')}`);
      void vscode.window.showWarningMessage(
        `${summary}，${failed.length} 个失败：${failed[0].branch}（${failed[0].error}）${currentHint}`,
      );
    } else {
      void vscode.window.showInformationMessage(`${summary}。${currentHint}`);
    }
  });
  register('codemark.update', (id, patch) =>
    updateBookmark(id as unknown as string, patch as Record<string, unknown>),
  );
  register('codemark.delete', (id) => deleteBookmark(id as unknown as string));
  register('codemark.setStatus', async (id, status) => {
    const s = await ensure();
    const list = s.bookmarks.map((b) =>
      b.id === (id as unknown as string)
        ? { ...b, status: status as BookmarkStatus, updatedAt: nowIso() }
        : b,
    );
    await commit(list, '切换阅读状态');
  });
  register('codemark.validate', validate);
  register('codemark.reanchor', reanchor);
  register('codemark.import', async () => {
    const text = await vscode.env.clipboard.readText();
    if (!text.trim()) {
      void vscode.window.showWarningMessage('剪贴板是空的。可以先用 CodeMark: 复制 AI 提示词。');
      return;
    }
    await importText(text);
  });
  register('codemark.importText', (text) => importText(text as unknown as string));
  register('codemark.copyPrompt', async (groupId) => {
    const s = await ensure();
    const task = await vscode.window.showInputBox({
      title: '这次要让 AI 梳理什么？',
      prompt: '例如：梳理 DescribeEventCenterEvents 从 action 分发到事件中心的完整链路',
      value: vscode.window.activeTextEditor
        ? `梳理 ${vscode.window.activeTextEditor.document.fileName.split('/').pop()} 第 ${
            vscode.window.activeTextEditor.selection.active.line + 1
          } 行附近的调用链路`
        : '',
    });
    if (task === undefined) {
      return;
    }
    const rel = vscode.workspace.asRelativePath(s.dir, false).replace(/\\/g, '/');
    const prompt = buildAiPrompt(
      s.bookmarks,
      s.config,
      (groupId as string | undefined) || currentGroup(),
      rel.startsWith('.') ? rel : `./${rel}`,
      task || '梳理当前代码的调用链路',
    );
    await vscode.env.clipboard.writeText(prompt);
    void vscode.window.showInformationMessage('AI 提示词已复制。粘贴给 AI 即可，它写完会自动热加载。');
  });
  register('codemark.exportOutline', async () => {
    const s = await ensure();
    await s.writeOutlines();
    const doc = await vscode.workspace.openTextDocument(s.outlineUri);
    await vscode.window.showTextDocument(doc, { preview: true });
  });
  register('codemark.undo', async () => {
    const action = await store.undo();
    if (!action) {
      void vscode.window.showInformationMessage('没有可撤销的修改。');
      return;
    }
    resolver.invalidate();
    decorator.refreshAll();
    void panel.postState();
    void vscode.window.showInformationMessage(`已撤销：${action}`);
  });
  register('codemark.redo', async () => {
    const action = await store.redo();
    if (!action) {
      void vscode.window.showInformationMessage('没有可重做的修改。');
      return;
    }
    resolver.invalidate();
    decorator.refreshAll();
    void panel.postState();
    void vscode.window.showInformationMessage(`已重做：${action}`);
  });
  register('codemark.restoreTrash', async () => {
    const s = await ensure();
    const items = await s.listTrash();
    if (items.length === 0) {
      void vscode.window.showInformationMessage('回收站是空的。');
      return;
    }
    const picks = await vscode.window.showQuickPick(
      items.map((item) => ({
        label: item.bookmark.label,
        description: `${item.bookmark.anchor.file}:${item.bookmark.anchor.line}`,
        detail: `删除于 ${new Date(item.deletedAt).toLocaleString()}`,
        id: item.bookmark.id,
        bookmark: item.bookmark,
      })),
      { canPickMany: true, title: '恢复哪些书签？' },
    );
    if (!picks || picks.length === 0) {
      return;
    }
    const existing = new Set(s.bookmarks.map((b) => b.id));
    const restored = picks.map((p) => {
      const b = p.bookmark;
      const id = existing.has(b.id) ? nextId(b.label, existing) : b.id;
      existing.add(id);
      return { ...b, id, updatedAt: nowIso() };
    });
    await commit([...s.bookmarks, ...restored], `恢复 ${restored.length} 条书签`);
    await s.removeTrash(picks.map((p) => p.id));
    void vscode.window.showInformationMessage(`已恢复 ${restored.length} 条。`);
  });
  register('codemark.nextChain', () => nextInChain(1));
  register('codemark.prevChain', () => nextInChain(-1));

  const updateStatusBar = async (): Promise<void> => {
    const total = store.bookmarks.length;
    if (total === 0) {
      statusBar.hide();
      return;
    }
    const editor = vscode.window.activeTextEditor;
    let label = '';
    if (editor) {
      const cursor = editor.selection.active.line + 1;
      const hit = (await bookmarksForDocument(store, editor.document, git)).find(
        (b) => b.anchor.line === cursor,
      );
      label = hit ? ` ${hit.label}` : '';
    }
    statusBar.text = `$(bookmark)${label || ` ${total}`}`;
    statusBar.tooltip = '打开 CodeMark 阅读笔记';
    statusBar.show();
  };

  context.subscriptions.push(
    store.onDidChange(() => {
      void updateStatusBar();
      lens.refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      void updateStatusBar();
      syncActiveFromCursor();
    }),
    vscode.window.onDidChangeTextEditorSelection(() => {
      void updateStatusBar();
      syncActiveFromCursor();
    }),
  );

  /**
   * skills.md 是"文件和 AI 的契约"，插件升级后内容可能变。
   * 顶部有内容指纹：没被改过就静默升级，被改过则问一句。
   */
  const checkSkills = async (): Promise<void> => {
    if (!(await store.isInitialized())) {
      return;
    }
    const status = await store.skillsStatus();
    if (status === 'missing') {
      await store.updateSkills(false);
      return;
    }
    if (status === 'outdated') {
      await store.updateSkills(false);
      void vscode.window.setStatusBarMessage('CodeMark: skills.md 已更新到当前版本', 5000);
      return;
    }
    if (status === 'edited') {
      const pick = await vscode.window.showInformationMessage(
        'CodeMark 的 skills.md 有新版本，但检测到你手动改过。',
        '更新并备份',
        '保留我的',
      );
      if (pick === '更新并备份') {
        await store.updateSkills(true);
      }
    }
  };

  void store.reload().then(() => {
    void updateStatusBar();
    decorator.refreshAll();
    void panel.postState();
    void checkSkills();
  });

  // 首次使用时给出一次性提示，避免空面板让人不知道怎么开始。
  if (folder && !context.globalState.get('codemark.hinted')) {
    void context.globalState.update('codemark.hinted', true);
    void vscode.window
      .showInformationMessage('CodeMark 已就绪：光标放到关键行按 Ctrl+Alt+K 记一条。', '打开面板')
      .then((pick) => {
        if (pick === '打开面板') {
          void vscode.commands.executeCommand('codemark.open');
        }
      });
  }
}

export function deactivate(): void {
  // nothing
}
