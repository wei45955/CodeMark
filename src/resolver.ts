import * as vscode from 'vscode';
import { resolveAnchor } from './anchors';
import { Bookmark, Resolution } from './types';

const MAX_BYTES = 8 * 1024 * 1024;

export class Resolver {
  private readonly cache = new Map<string, { mtime: number; lines: string[] }>();

  constructor(private readonly root: vscode.Uri) {}

  invalidate(file?: string): void {
    if (!file) {
      this.cache.clear();
      return;
    }
    this.cache.delete(file);
  }

  private async load(file: string): Promise<string[] | undefined> {
    const uri = vscode.Uri.joinPath(this.root, file);
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      const cached = this.cache.get(file);
      if (cached && cached.mtime === stat.mtime) {
        return cached.lines;
      }
      if (stat.size > MAX_BYTES) {
        return undefined;
      }
      const data = await vscode.workspace.fs.readFile(uri);
      const text = new TextDecoder('utf-8').decode(data);
      const lines = text.split(/\r?\n/);
      this.cache.set(file, { mtime: stat.mtime, lines });
      return lines;
    } catch {
      return undefined;
    }
  }

  async resolve(bookmark: Bookmark): Promise<Resolution> {
    const lines = await this.load(bookmark.anchor.file);
    if (!lines) {
      return { status: 'missing', line: bookmark.anchor.line, delta: 0, score: 0 };
    }
    return resolveAnchor(lines, bookmark.anchor);
  }

  async resolveAll(bookmarks: Bookmark[]): Promise<Map<string, Resolution>> {
    const result = new Map<string, Resolution>();
    for (const bookmark of bookmarks) {
      result.set(bookmark.id, await this.resolve(bookmark));
    }
    return result;
  }
}

/** 把"行号漂移但内容仍在"的书签更新到新行号；返回更新后的副本与数量。 */
export function healAnchors(
  bookmarks: Bookmark[],
  resolutions: Map<string, Resolution>,
): { bookmarks: Bookmark[]; healed: number } {
  let healed = 0;
  const now = new Date().toISOString();
  const next = bookmarks.map((bookmark) => {
    const r = resolutions.get(bookmark.id);
    if (!r || (r.status !== 'moved' && r.status !== 'exact') || r.line === bookmark.anchor.line) {
      return bookmark;
    }
    healed += 1;
    return { ...bookmark, anchor: { ...bookmark.anchor, line: r.line }, updatedAt: now };
  });
  return { bookmarks: next, healed };
}
