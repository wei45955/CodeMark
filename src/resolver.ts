import * as vscode from 'vscode';
import { resolveAnchor } from './anchors';
import { fileOfUri } from './docMatch';
import { GitRefReader, describeRef } from './gitRefs';
import { truncateDisplay } from './text';
import { Bookmark, GitRef, Resolution } from './types';

const MAX_BYTES = 8 * 1024 * 1024;

export class Resolver {
  private readonly cache = new Map<string, { mtime: number; lines: string[] }>();

  constructor(private readonly root: vscode.Uri, private readonly git: GitRefReader) {}

  invalidate(file?: string): void {
    if (!file) {
      this.cache.clear();
      return;
    }
    this.cache.delete(file);
  }

  /** 显式校验时调用：让 branch 重新解析到最新 tip。 */
  refreshRefs(): void {
    this.git.invalidate();
  }

  /** 已打开的文档直接用内存内容，省掉一次远程 stat/read。 */
  private loadFromOpen(file: string): string[] | undefined {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.isUntitled || doc.uri.scheme === 'codemark-ref') {
        continue;
      }
      if (fileOfUri(doc.uri) === file) {
        return doc.getText().split(/\r?\n/);
      }
    }
    return undefined;
  }

  private async load(file: string): Promise<string[] | undefined> {
    const open = this.loadFromOpen(file);
    if (open) {
      return open;
    }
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
      const lines = new TextDecoder('utf-8').decode(data).split(/\r?\n/);
      this.cache.set(file, { mtime: stat.mtime, lines });
      return lines;
    } catch {
      return undefined;
    }
  }

  private fromLines(lines: string[], bookmark: Bookmark): Resolution {
    const resolution = resolveAnchor(lines, bookmark.anchor);
    if (resolution.status === 'stale') {
      const current = (lines[resolution.line - 1] ?? '').trim();
      const where = `${bookmark.anchor.ref ? `${describeRef(bookmark.anchor.ref)} ` : ''}${bookmark.anchor.file}:${bookmark.anchor.line}`;
      resolution.error = `锚点未命中：${where}${current ? `（该行现在是：${truncateDisplay(current, 60)}）` : ''}`;
    }
    return resolution;
  }

  async resolve(bookmark: Bookmark): Promise<Resolution> {
    if (bookmark.anchor.ref) {
      const result = await this.git.read(bookmark.anchor.file, bookmark.anchor.ref);
      if (!result.ok) {
        return {
          status: 'missing',
          line: bookmark.anchor.line,
          delta: 0,
          score: 0,
          error: result.error,
        };
      }
      return this.fromLines(result.text.split(/\r?\n/), bookmark);
    }
    const lines = await this.load(bookmark.anchor.file);
    if (!lines) {
      return { status: 'missing', line: bookmark.anchor.line, delta: 0, score: 0 };
    }
    return this.fromLines(lines, bookmark);
  }

  /**
   * 按文件 / (ref, 文件) 分组，每个来源只读一次。
   * 之前是每条书签都 stat 一次，远程工作区下会明显拖慢面板刷新。
   */
  async resolveAll(bookmarks: Bookmark[]): Promise<Map<string, Resolution>> {
    const result = new Map<string, Resolution>();
    const groups = new Map<string, { ref?: GitRef; file: string; items: Bookmark[] }>();
    for (const bookmark of bookmarks) {
      const key = bookmark.anchor.ref
        ? `r|${bookmark.anchor.ref.kind}|${bookmark.anchor.ref.name}|${bookmark.anchor.file}`
        : `f|${bookmark.anchor.file}`;
      const group = groups.get(key) ?? {
        ref: bookmark.anchor.ref,
        file: bookmark.anchor.file,
        items: [],
      };
      group.items.push(bookmark);
      groups.set(key, group);
    }

    for (const group of groups.values()) {
      if (group.ref) {
        const read = await this.git.read(group.file, group.ref);
        if (!read.ok) {
          for (const bookmark of group.items) {
            result.set(bookmark.id, {
              status: 'missing',
              line: bookmark.anchor.line,
              delta: 0,
              score: 0,
              error: read.error,
            });
          }
          continue;
        }
        const lines = read.text.split(/\r?\n/);
        for (const bookmark of group.items) {
          result.set(bookmark.id, this.fromLines(lines, bookmark));
        }
        continue;
      }

      const lines = await this.load(group.file);
      if (!lines) {
        for (const bookmark of group.items) {
          result.set(bookmark.id, { status: 'missing', line: bookmark.anchor.line, delta: 0, score: 0 });
        }
        continue;
      }
      for (const bookmark of group.items) {
        result.set(bookmark.id, this.fromLines(lines, bookmark));
      }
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
