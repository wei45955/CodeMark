import * as vscode from 'vscode';
import { resolveAnchor } from './anchors';
import { normalizePath } from './schema';
import { Store } from './store';
import { Bookmark } from './types';
import { groupOf } from './schema';

const MAX_LABEL = 48;

export class Decorator implements vscode.Disposable {
  private readonly types = new Map<string, vscode.TextEditorDecorationType>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly store: Store, private readonly root: vscode.Uri) {
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.scheme === 'output') {
          return;
        }
        const key = e.document.uri.toString();
        const pending = this.timers.get(key);
        if (pending) {
          clearTimeout(pending);
        }
        this.timers.set(
          key,
          setTimeout(() => {
            this.timers.delete(key);
            this.refreshFor(e.document);
          }, 150),
        );
      }),
      this.store.onDidChange(() => this.refreshAll()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('codemark.labelStyle')) {
          this.refreshAll();
        }
      }),
    );
  }

  private typeFor(color: string): vscode.TextEditorDecorationType {
    const key = color.toLowerCase();
    let type = this.types.get(key);
    if (!type) {
      type = vscode.window.createTextEditorDecorationType({
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
        after: {
          color,
          fontStyle: 'italic',
          margin: '0 0 0 1.5em',
        },
        overviewRulerColor: color,
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      });
      this.types.set(key, type);
    }
    return type;
  }

  private hoverDecoration?: vscode.TextEditorDecorationType;

  private hoverType(): vscode.TextEditorDecorationType {
    if (!this.hoverDecoration) {
      this.hoverDecoration = vscode.window.createTextEditorDecorationType({
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      });
    }
    return this.hoverDecoration;
  }

  private style(): 'above' | 'inline' | 'both' | 'off' {
    return vscode.workspace.getConfiguration('codemark').get('labelStyle', 'above');
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
    for (const t of this.types.values()) {
      t.dispose();
    }
    this.hoverDecoration?.dispose();
  }

  refreshAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.refresh(editor);
    }
  }

  private refreshFor(document: vscode.TextDocument): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document === document) {
        this.refresh(editor);
      }
    }
  }

  private clear(editor: vscode.TextEditor): void {
    for (const type of this.types.values()) {
      editor.setDecorations(type, []);
    }
    if (this.hoverDecoration) {
      editor.setDecorations(this.hoverDecoration, []);
    }
  }

  refresh(editor: vscode.TextEditor): void {
    const style = this.style();
    if (style === 'off') {
      this.clear(editor);
      return;
    }
    const docRel = normalizePath(vscode.workspace.asRelativePath(editor.document.uri, false));
    const bookmarks = this.store.bookmarks.filter((b) => normalizePath(b.anchor.file) === docRel);
    if (bookmarks.length === 0) {
      this.clear(editor);
      return;
    }
    // CodeLens 被关掉时退回行尾标签，避免"什么都没显示"。
    const codeLensOn = vscode.workspace
      .getConfiguration('editor', editor.document.uri)
      .get('codeLens', true);
    const showInline = style === 'inline' || style === 'both' || (style === 'above' && !codeLensOn);

    const lines = editor.document.getText().split(/\r?\n/);
    const grouped = new Map<number, { bookmark: Bookmark; score: number }[]>();
    for (const bookmark of bookmarks) {
      const resolution = resolveAnchor(lines, bookmark.anchor);
      if (resolution.status === 'stale' || resolution.status === 'missing') {
        continue;
      }
      const list = grouped.get(resolution.line) ?? [];
      list.push({ bookmark, score: resolution.score });
      grouped.set(resolution.line, list);
    }

    const hoverOptions: vscode.DecorationOptions[] = [];
    const byColor = new Map<string, vscode.DecorationOptions[]>();
    for (const [line, items] of grouped) {
      items.sort((a, b) => b.score - a.score);
      const label = items
        .map((i) => i.bookmark.label)
        .join(' · ')
        .slice(0, MAX_LABEL);
      const first = items[0].bookmark;
      const group = groupOf(this.store.config, first.group);
      const lineText = lines[line - 1] ?? '';
      const range = new vscode.Range(line - 1, 0, line - 1, lineText.length);

      const hover = new vscode.MarkdownString();
      for (const item of items) {
        const b = item.bookmark;
        const g = groupOf(this.store.config, b.group);
        const status = b.status === 'done' ? '✅' : b.status === 'reading' ? '📖' : '⬜';
        hover.appendMarkdown(`${status} **${b.label}**  \n`);
        if (b.summary) {
          hover.appendMarkdown(`${b.summary}  \n`);
        }
        if (b.detail) {
          hover.appendMarkdown(`${b.detail}  \n`);
        }
        hover.appendMarkdown(
          `\`${b.anchor.file}:${line}\` · ${g.name}${b.tags.length ? ` · ${b.tags.map((t) => `#${t}`).join(' ')}` : ''}  \n`,
        );
      }
      hover.appendMarkdown(`\n---\n通过面板编辑 · 点击行号后按 \`Ctrl+Alt+K\` 可再记一条`);
      hover.isTrusted = false;

      hoverOptions.push({ range, hoverMessage: hover });

      if (showInline) {
        const list = byColor.get(group.color.toLowerCase()) ?? [];
        list.push({
          range,
          hoverMessage: hover,
          renderOptions: { after: { contentText: `  ▸ ${label}` } },
        });
        byColor.set(group.color.toLowerCase(), list);
      }
    }

    editor.setDecorations(this.hoverType(), hoverOptions);
    for (const [color, type] of this.types) {
      const options = byColor.get(color) ?? [];
      editor.setDecorations(type, options);
    }
    for (const [color, options] of byColor) {
      if (!this.types.has(color.toLowerCase())) {
        editor.setDecorations(this.typeFor(color), options);
      }
    }
  }
}
