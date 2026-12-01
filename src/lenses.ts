import * as vscode from 'vscode';
import { resolveAnchor } from './anchors';
import { bookmarksForDocument } from './docMatch';
import { GitRefReader } from './gitRefs';
import { groupOf } from './schema';
import { Store } from './store';
import { displayWidth, groupDot, truncateDisplay } from './text';

/**
 * 在书签所在行的上方渲染一行标题（CodeLens）。
 * 标题尽量自解释：分组圆点 + 标题 + 截断后的摘要；详情靠点击进面板。
 */
export class LensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private timer?: NodeJS.Timeout;

  constructor(private readonly store: Store, private readonly git: GitRefReader) {}

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.emitter.dispose();
  }

  refresh(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.emitter.fire();
    }, 120);
  }

  private enabled(): boolean {
    const style = vscode.workspace.getConfiguration('codemark').get('labelStyle', 'above');
    return style === 'above' || style === 'both';
  }

  private title(bookmark: {
    label: string;
    summary?: string;
    group: string;
    status: string;
    anchor: { file: string; ref?: { kind: string; name: string } };
  }): string {
    const group = groupOf(this.store.config, bookmark.group);
    const dot = groupDot(group.color);
    const prefix = `${dot} ${group.name} · ${bookmark.label}`;
    const maxWidth = vscode.workspace.getConfiguration('codemark').get('lensSummaryWidth', 80);
    const separator = bookmark.summary ? ' — ' : '';
    const remaining = Math.max(0, maxWidth - displayWidth(prefix + separator));
    const summary = bookmark.summary && remaining > 8 ? truncateDisplay(bookmark.summary, remaining) : '';
    const refMark = bookmark.anchor.ref ? (bookmark.anchor.ref.kind === 'branch' ? ' ⎇' : ' @') : '';
    return `${prefix}${separator}${summary}${refMark}`;
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!this.enabled()) {
      return [];
    }
    if (
      document.uri.scheme !== 'file' &&
      document.uri.scheme !== 'vscode-remote' &&
      document.uri.scheme !== 'codemark-ref'
    ) {
      return [];
    }
    const bookmarks = await bookmarksForDocument(this.store, document, this.git);
    if (bookmarks.length === 0) {
      return [];
    }
    const lines = document.getText().split(/\r?\n/);
    const lenses: { line: number; lens: vscode.CodeLens }[] = [];
    for (const bookmark of bookmarks) {
      const resolution = resolveAnchor(lines, bookmark.anchor);
      if (resolution.status === 'stale') {
        continue;
      }
      const prefix = resolution.status === 'fuzzy' ? '⚠️ ' : '';
      const title = `${prefix}${this.title(bookmark)}`;
      const tooltip = `${bookmark.anchor.file}:${resolution.line} · 点击在侧边栏展开详情`;
      const range = new vscode.Range(resolution.line - 1, 0, resolution.line - 1, 0);
      lenses.push({
        line: resolution.line,
        lens: new vscode.CodeLens(range, {
          title,
          command: 'codemark.focusEntry',
          arguments: [bookmark.id],
          tooltip,
        }),
      });
    }
    return lenses.sort((a, b) => a.line - b.line).map((x) => x.lens);
  }
}
