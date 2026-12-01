import * as vscode from 'vscode';
import { resolveAnchor } from './anchors';
import { bookmarksForDocument } from './docMatch';
import { GitRefReader } from './gitRefs';
import { groupOf } from './schema';
import { Store } from './store';
import { Bookmark } from './types';

const MAX_LABEL = 48;

function rgba(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) {
    return `rgba(128, 128, 128, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export class Decorator implements vscode.Disposable {
  private readonly types = new Map<string, vscode.TextEditorDecorationType>();
  private readonly lineTypes = new Map<string, vscode.TextEditorDecorationType>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private hoverDecoration?: vscode.TextEditorDecorationType;

  constructor(private readonly store: Store, private readonly root: vscode.Uri, private readonly git: GitRefReader) {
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
        if (e.affectsConfiguration('codemark.labelStyle') || e.affectsConfiguration('codemark.highlightLine')) {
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

  private lineTypeFor(color: string): vscode.TextEditorDecorationType {
    const key = color.toLowerCase();
    let type = this.lineTypes.get(key);
    if (!type) {
      type = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: rgba(color, 0.07),
        borderWidth: '0 0 0 2px',
        borderStyle: 'solid',
        borderColor: color,
      });
      this.lineTypes.set(key, type);
    }
    return type;
  }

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
    for (const t of this.lineTypes.values()) {
      t.dispose();
    }
    this.hoverDecoration?.dispose();
  }

  refreshAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      void this.refresh(editor);
    }
  }

  private refreshFor(document: vscode.TextDocument): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document === document) {
        void this.refresh(editor);
      }
    }
  }

  private clear(editor: vscode.TextEditor): void {
    for (const type of this.types.values()) {
      editor.setDecorations(type, []);
    }
    for (const type of this.lineTypes.values()) {
      editor.setDecorations(type, []);
    }
    if (this.hoverDecoration) {
      editor.setDecorations(this.hoverDecoration, []);
    }
  }

  async refresh(editor: vscode.TextEditor): Promise<void> {
    const style = this.style();
    if (style === 'off') {
      this.clear(editor);
      return;
    }
    const bookmarks = await bookmarksForDocument(this.store, editor.document, this.git);
    if (bookmarks.length === 0) {
      this.clear(editor);
      return;
    }
    // CodeLens 被关掉时退回行尾标签，避免"什么都没显示"。
    const codeLensOn = vscode.workspace
      .getConfiguration('editor', editor.document.uri)
      .get('codeLens', true);
    const showInline = style === 'inline' || style === 'both' || (style === 'above' && !codeLensOn);
    const highlightLine = vscode.workspace.getConfiguration('codemark').get('highlightLine', true);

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
    const lineByColor = new Map<string, vscode.DecorationOptions[]>();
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
        const ref = b.anchor.ref ? (b.anchor.ref.kind === 'branch' ? ` · ⎇ ${b.anchor.ref.name}` : ` · @${b.anchor.ref.name}`) : '';
        hover.appendMarkdown(
          `\`${b.anchor.file}:${line}\` · ${g.name}${ref}${b.tags.length ? ` · ${b.tags.map((t) => `#${t}`).join(' ')}` : ''}  \n`,
        );
      }
      hover.appendMarkdown(`\n---\n点击行上方标题在面板展开详情`);
      hover.isTrusted = false;

      hoverOptions.push({ range, hoverMessage: hover });

      if (highlightLine) {
        const list = lineByColor.get(group.color.toLowerCase()) ?? [];
        list.push({ range });
        lineByColor.set(group.color.toLowerCase(), list);
      }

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
    for (const [color, type] of this.lineTypes) {
      editor.setDecorations(type, lineByColor.get(color) ?? []);
    }
    for (const [color, options] of lineByColor) {
      if (!this.lineTypes.has(color)) {
        editor.setDecorations(this.lineTypeFor(color), options);
      }
    }
    for (const [color, type] of this.types) {
      editor.setDecorations(type, byColor.get(color) ?? []);
    }
    for (const [color, options] of byColor) {
      if (!this.types.has(color)) {
        editor.setDecorations(this.typeFor(color), options);
      }
    }
  }
}
