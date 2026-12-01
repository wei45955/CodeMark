import * as vscode from 'vscode';
import { arrange } from './arrange';
import { statusText } from './anchors';
import { groupOf } from './schema';
import { Store } from './store';
import { Resolver } from './resolver';

interface PanelItem {
  id: string;
  label: string;
  summary?: string;
  detail?: string;
  group: string;
  groupName: string;
  color: string;
  tags: string[];
  status: string;
  role?: string;
  parentId: string | null;
  depth: number;
  file: string;
  line: number;
  resolvedLine: number;
  resolveStatus: string;
  resolveText: string;
  delta: number;
  scope: string[];
  source: string;
  confidence?: string;
  refLabel?: string;
  ref?: { kind: 'branch' | 'commit'; name: string };
  error?: string;
}

export class PanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = 'codemark.notes';
  private view?: vscode.WebviewView;
  private readonly disposables: vscode.Disposable[] = [];
  private pending?: NodeJS.Timeout;
  private activeId?: string;
  private expandId?: string;
  private expandToken = 0;
  private checkoutMode = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: Store,
    private readonly resolver: Resolver,
  ) {
    this.disposables.push(this.store.onDidChange(() => void this.postState()));
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };
    webviewView.webview.html = this.html(webviewView.webview);
    webviewView.webview.onDidReceiveMessage((msg) => void this.onMessage(msg));
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.postState();
      }
    });
    this.postState();
  }

  reveal(): void {
    void vscode.commands.executeCommand('codemark.notes.focus');
  }

  /** 当前选中的书签：面板高亮并把这一条滚到可见区域。 */
  setActive(id: string | undefined): void {
    if (this.activeId === id) {
      return;
    }
    this.activeId = id;
    this.postState();
  }

  getActive(): string | undefined {
    return this.activeId;
  }

  setCheckoutMode(value: boolean): void {
    this.checkoutMode = value;
    this.postState();
  }

  /** CodeLens 点击：选中、固定展开并聚焦侧边栏。 */
  focusEntry(id: string): void {
    this.activeId = id;
    this.expandId = id;
    this.expandToken += 1;
    this.postState();
    void vscode.commands.executeCommand('codemark.notes.focus');
  }

  private async onMessage(msg: { type?: string; [key: string]: unknown }): Promise<void> {
    switch (msg.type) {
      case 'ready':
      case 'refresh':
        this.postState();
        break;
      case 'add':
        await vscode.commands.executeCommand('codemark.add', {
          parentId: (msg.parentId as string) || undefined,
          groupId: (msg.groupId as string) || undefined,
        });
        break;
      case 'reveal':
        await vscode.commands.executeCommand(
          'codemark.reveal',
          msg.id as string,
          Boolean(msg.preserveFocus),
        );
        break;
      case 'update':
        await vscode.commands.executeCommand('codemark.update', msg.id as string, msg.patch as Record<string, unknown>);
        break;
      case 'delete':
        await vscode.commands.executeCommand('codemark.delete', msg.id as string);
        break;
      case 'status':
        await vscode.commands.executeCommand('codemark.setStatus', msg.id as string, msg.status as string);
        break;
      case 'import':
        await vscode.commands.executeCommand('codemark.importText', msg.text as string);
        break;
      case 'validate':
        await vscode.commands.executeCommand('codemark.validate');
        break;
      case 'export':
        await vscode.commands.executeCommand('codemark.exportOutline');
        break;
      case 'fetchRefs':
        await vscode.commands.executeCommand('codemark.fetchRefs', (msg.groupId as string) || undefined);
        break;
      case 'checkoutMode':
        await vscode.commands.executeCommand('codemark.setCheckoutMode', Boolean(msg.value));
        break;
      case 'undo':
        await vscode.commands.executeCommand('codemark.undo');
        break;
      case 'redo':
        await vscode.commands.executeCommand('codemark.redo');
        break;
      case 'copyPrompt':
        await vscode.commands.executeCommand('codemark.copyPrompt', msg.group as string | undefined);
        break;
      case 'init':
        await vscode.commands.executeCommand('codemark.init');
        break;
      case 'openSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'codemark');
        break;
      default:
        break;
    }
  }

  /** 去抖后刷新，避免一次操作触发多次全量解析。 */
  postState(): void {
    if (this.pending) {
      clearTimeout(this.pending);
    }
    this.pending = setTimeout(() => {
      this.pending = undefined;
      void this.postStateNow();
    }, 80);
  }

  private async postStateNow(): Promise<void> {
    if (!this.view) {
      return;
    }
    const initialized = await this.store.isInitialized();
    const bookmarks = this.store.bookmarks;
    if (this.activeId && !bookmarks.some((b) => b.id === this.activeId)) {
      this.activeId = undefined;
    }
    if (this.expandId && !bookmarks.some((b) => b.id === this.expandId)) {
      this.expandId = undefined;
    }
    const resolutions = await this.resolver.resolveAll(bookmarks);
    const arr = arrange(bookmarks);
    const items: PanelItem[] = arr.ordered.map((b) => {
      const r = resolutions.get(b.id) ?? { status: 'stale' as const, line: b.anchor.line, delta: 0, score: 0 };
      const group = groupOf(this.store.config, b.group);
      return {
        id: b.id,
        label: b.label,
        summary: b.summary,
        detail: b.detail,
        group: b.group,
        groupName: group.name,
        color: group.color,
        tags: b.tags,
        status: b.status,
        role: b.role,
        parentId: b.parentId ?? null,
        depth: arr.depthOf.get(b.id) ?? 0,
        file: b.anchor.file,
        line: b.anchor.line,
        resolvedLine: r.line,
        resolveStatus: r.status,
        resolveText: statusText(r.status),
        delta: r.delta,
        scope: b.anchor.scope ?? [],
        source: b.source,
        confidence: b.confidence,
        refLabel: b.anchor.ref
          ? b.anchor.ref.kind === 'branch'
            ? `⎇ ${b.anchor.ref.name}`
            : `@${b.anchor.ref.name.slice(0, 7)}`
          : undefined,
        ref: b.anchor.ref,
        error: r.error,
      };
    });
    const stale = items.filter((i) => i.resolveStatus === 'stale' || i.resolveStatus === 'missing').length;
    await this.view.webview.postMessage({
      type: 'state',
      initialized,
      activeId: this.activeId,
      expandId: this.expandId,
      expandToken: this.expandToken,
      checkoutMode: this.checkoutMode,
      groups: [...this.store.config.groups].sort((a, b) => a.order - b.order),
      tags: [...new Set([...this.store.config.tags, ...bookmarks.flatMap((b) => b.tags)])],
      items,
      errors: this.store.parseErrors,
      stats: {
        total: items.length,
        done: items.filter((i) => i.status === 'done').length,
        stale,
      },
    });
  }

  private html(webview: vscode.Webview): string {
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'style.css'));
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
<link rel="stylesheet" href="${styleUri}" />
<title>CodeMark</title>
</head>
<body>
<div id="app">
  <div class="toolbar">
    <div class="search-row">
      <input id="search" type="text" placeholder="搜索标题 / 摘要 / 标签 / 路径" />
      <button id="toggleAll" class="icon-btn" title="展开全部详情">⌄</button>
      <button id="add" class="icon-btn" title="在当前光标处添加书签">＋</button>
    </div>
    <div class="filter-row">
      <select id="groupFilter"><option value="">全部分组</option></select>
      <button id="fetchRefs" class="icon-btn" title="拉取当前分组涉及的远程分支（只更新远程跟踪，不动本地分支）">⇣</button>
      <div class="chips" id="statusFilter">
        <button data-status="" class="chip active">全部</button>
        <button data-status="open" class="chip">未读</button>
        <button data-status="done" class="chip">已读</button>
        <button data-status="issue" class="chip">待修复</button>
      </div>
    </div>
  </div>
  <label id="checkoutBar" class="checkout-bar" title="勾选后，点开分支书签会 checkout 到对应分支。取消勾选可选择恢复。">
    <input type="checkbox" id="checkoutMode" />
    <span class="checkout-title">检出模式</span>
    <span class="checkout-desc">点开分支书签会切到对应分支</span>
  </label>
  <div id="banner" class="banner hidden"></div>
  <div id="activeHint" class="banner hidden"></div>
  <div id="list" class="list"></div>
  <div id="empty" class="empty hidden"></div>
  <div class="footer">
    <span id="stats" class="stats"></span>
    <div class="footer-actions">
      <button id="validate" class="link" title="重新解析所有锚点并生成 .report.json">校验</button>
      <button id="undo" class="link" title="撤销上一次修改">撤销</button>
      <button id="redo" class="link" title="重做">重做</button>
      <button id="export" class="link" title="导出分组索引与分组明细">导出</button>
      <button id="importOpen" class="link" title="从剪贴板或粘贴导入 AI 写入的 JSONL">导入</button>
    </div>
  </div>
</div>

<div id="ctxMenu" class="context-menu hidden"></div>

<div id="modal" class="modal hidden">
  <div class="modal-box">
    <div class="modal-title" id="modalTitle">编辑书签</div>
    <div class="form">
      <label>标题<input id="f-label" /></label>
      <label>摘要<input id="f-summary" /></label>
      <label>详情<textarea id="f-detail" rows="4"></textarea></label>
      <div class="form-row">
        <label>分组<select id="f-group"></select></label>
        <label>状态<select id="f-status">
          <option value="todo">未读</option>
          <option value="reading">在读</option>
          <option value="done">已读</option>
        </select></label>
      </div>
      <label>标签（逗号分隔）<input id="f-tags" /></label>
      <div class="form-row">
        <label>绑定<select id="f-ref-kind">
          <option value="">当前工作区</option>
          <option value="branch">分支</option>
          <option value="commit">Commit</option>
        </select></label>
        <label>分支/Commit<input id="f-ref-name" placeholder="留空表示当前工作区" /></label>
      </div>
      <label>父节点<select id="f-parent"></select></label>
      <div class="hint" id="f-anchor"></div>
    </div>
    <div class="modal-actions">
      <button id="m-cancel" class="secondary">取消</button>
      <button id="m-save" class="primary">保存</button>
    </div>
  </div>
</div>

<div id="importModal" class="modal hidden">
  <div class="modal-box">
    <div class="modal-title">导入 AI 写入的 JSONL</div>
    <p class="hint">粘贴一行一个 JSON 对象；重复 id 会自动跳过。</p>
    <textarea id="importText" rows="10" placeholder='{"v":1,"id":"bm-xxx", ... }'></textarea>
    <div class="modal-actions">
      <button id="i-cancel" class="secondary">取消</button>
      <button id="i-apply" class="primary">导入</button>
    </div>
  </div>
</div>

<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
