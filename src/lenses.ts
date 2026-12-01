import * as vscode from 'vscode';
import { resolveAnchor } from './anchors';
import { groupOf, normalizePath } from './schema';
import { Store } from './store';

/**
 * 在书签所在行的上方渲染一行标题（CodeLens）。
 * 行尾灰字在长行上几乎看不见，CodeLens 会实打实占一行，醒目得多。
 */
export class LensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private timer?: NodeJS.Timeout;

  constructor(private readonly store: Store) {}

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

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!this.enabled()) {
      return [];
    }
    if (document.uri.scheme !== 'file' && document.uri.scheme !== 'vscode-remote') {
      return [];
    }
    const rel = normalizePath(vscode.workspace.asRelativePath(document.uri, false));
    const bookmarks = this.store.bookmarks.filter((b) => normalizePath(b.anchor.file) === rel);
    if (bookmarks.length === 0) {
      return [];
    }
    const lines = document.getText().split(/\r?\n/);
    const lenses: { line: number; lens: vscode.CodeLens }[] = [];
    for (const bookmark of bookmarks) {
      const resolution = resolveAnchor(lines, bookmark.anchor);
      if (resolution.status === 'missing') {
        continue;
      }
      const group = groupOf(this.store.config, bookmark.group);
      const icon =
        resolution.status === 'stale'
          ? '$(warning)'
          : bookmark.status === 'done'
            ? '$(check)'
            : bookmark.status === 'reading'
              ? '$(bookmark)'
              : '$(circle-outline)';
      const title = `${icon} ${group.name} · ${bookmark.label}`;
      const tooltip = [
        bookmark.summary,
        `${bookmark.anchor.file}:${resolution.line}`,
        resolution.status === 'moved' ? `行号已漂移 ${resolution.delta} 行` : '',
        '点击在 CodeMark 面板中选中',
      ]
        .filter(Boolean)
        .join('\n');
      const range = new vscode.Range(resolution.line - 1, 0, resolution.line - 1, 0);
      lenses.push({
        line: resolution.line,
        lens: new vscode.CodeLens(range, {
          title,
          command: 'codemark.reveal',
          arguments: [bookmark.id],
          tooltip,
        }),
      });
    }
    return lenses.sort((a, b) => a.line - b.line).map((x) => x.lens);
  }
}
