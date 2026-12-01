import * as vscode from 'vscode';
import {
  HistoryEntry,
  HistoryIndex,
  emptyIndex,
  parseIndex,
  pushEntry,
  redoIndex,
  serializeIndex,
  undoIndex,
} from './history';
import { parseBookmarks, parseConfig, serializeBookmarks, serializeConfig } from './schema';
import { Bookmark, Config, DEFAULT_CONFIG } from './types';
import { buildSkillsMd } from './aiDocs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function readText(uri: vscode.Uri): Promise<string> {
  try {
    const data = await vscode.workspace.fs.readFile(uri);
    return decoder.decode(data);
  } catch {
    return '';
  }
}

async function writeText(uri: vscode.Uri, content: string): Promise<void> {
  const tmp = uri.with({ path: `${uri.path}.tmp-${Date.now().toString(36)}` });
  await vscode.workspace.fs.writeFile(tmp, encoder.encode(content));
  await vscode.workspace.fs.rename(tmp, uri, { overwrite: true });
}

export interface TrashItem {
  deletedAt: string;
  bookmark: Bookmark;
}

export class Store implements vscode.Disposable {
  readonly root: vscode.Uri;
  readonly dir: vscode.Uri;
  readonly historyDir: vscode.Uri;

  bookmarks: Bookmark[] = [];
  config: Config = { ...DEFAULT_CONFIG, groups: [...DEFAULT_CONFIG.groups], tags: [...DEFAULT_CONFIG.tags] };
  parseErrors: string[] = [];

  private history: HistoryIndex = emptyIndex();
  private writing = false;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly limit: number;

  constructor(root: vscode.Uri, storageRel: string, historyLimit: number) {
    this.root = root;
    this.dir = vscode.Uri.joinPath(root, storageRel);
    this.historyDir = vscode.Uri.joinPath(this.dir, 'history');
    this.limit = Math.max(5, historyLimit);
  }

  get jsonlUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, 'bookmarks.jsonl');
  }
  get configUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, 'config.json');
  }
  get skillsUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, 'skills.md');
  }
  get outlineUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, 'outline.md');
  }
  get reportUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, '.report.json');
  }
  get trashUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, 'trash.jsonl');
  }

  get ready(): boolean {
    return this.bookmarks.length > 0 || this.config.groups.length > 0;
  }

  async isInitialized(): Promise<boolean> {
    return exists(this.jsonlUri);
  }

  async ensureInit(): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.historyDir);
    if (!(await exists(this.configUri))) {
      await writeText(this.configUri, serializeConfig(this.config));
    }
    if (!(await exists(this.jsonlUri))) {
      await writeText(this.jsonlUri, '');
    }
    if (!(await exists(this.skillsUri))) {
      const rel = vscode.workspace.asRelativePath(this.dir, false).replace(/\\/g, '/');
      const dirArg = rel.startsWith('.') ? rel : `./${rel}`;
      await writeText(this.skillsUri, buildSkillsMd(dirArg));
    }
  }

  async reload(): Promise<void> {
    const [bookmarkText, configText, historyText] = await Promise.all([
      readText(this.jsonlUri),
      readText(this.configUri),
      readText(vscode.Uri.joinPath(this.historyDir, 'index.json')),
    ]);
    const parsed = parseBookmarks(bookmarkText);
    this.bookmarks = parsed.bookmarks;
    this.parseErrors = parsed.errors;
    this.config = configText ? parseConfig(configText) : { ...DEFAULT_CONFIG, groups: [...DEFAULT_CONFIG.groups] };
    this.history = parseIndex(historyText);
    this.emitter.fire();
  }

  setWriting(value: boolean): void {
    this.writing = value;
  }

  isWriting(): boolean {
    return this.writing;
  }

  async commit(next: Bookmark[], action: string): Promise<boolean> {
    await this.ensureInit();
    const oldContent = await readText(this.jsonlUri);
    const newContent = serializeBookmarks(next);
    if (newContent === oldContent) {
      return false;
    }

    this.writing = true;
    try {
      const index = await this.readHistoryIndex();
      let working = index;

      // 保证"改动前"的状态有快照，这样第一次改动也能撤销。
      if (working.entries.length === 0) {
        const base: HistoryEntry = {
          snap: `state-${Date.now().toString(36)}-0.jsonl`,
          ts: new Date().toISOString(),
          action: '初始状态',
        };
        await writeText(vscode.Uri.joinPath(this.historyDir, base.snap), oldContent);
        working = { entries: [base], cursor: 0 };
      }

      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const snap: HistoryEntry = {
        snap: `state-${stamp}.jsonl`,
        ts: new Date().toISOString(),
        action,
      };
      await writeText(vscode.Uri.joinPath(this.historyDir, snap.snap), newContent);
      working = pushEntry(working, snap, this.limit);
      await writeText(this.jsonlUri, newContent);
      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(working));
      this.history = working;
      this.bookmarks = next;
      this.parseErrors = [];
      await this.pruneSnapshots(working);
      return true;
    } finally {
      this.writing = false;
      this.emitter.fire();
    }
  }

  private async readHistoryIndex(): Promise<HistoryIndex> {
    const text = await readText(vscode.Uri.joinPath(this.historyDir, 'index.json'));
    return text ? parseIndex(text) : emptyIndex();
  }

  /** 删掉被裁剪掉的快照文件，避免 history 目录无限增长。 */
  private async pruneSnapshots(index: HistoryIndex): Promise<void> {
    try {
      const keep = new Set(index.entries.map((e) => e.snap));
      const entries = await vscode.workspace.fs.readDirectory(this.historyDir);
      const stale = entries
        .filter(([name, type]) => type === vscode.FileType.File && name.endsWith('.jsonl') && !keep.has(name))
        .map(([name]) => vscode.workspace.fs.delete(vscode.Uri.joinPath(this.historyDir, name)));
      await Promise.all(stale);
    } catch {
      // 清理失败不影响主流程
    }
  }

  async undo(): Promise<string | undefined> {
    const index = await this.readHistoryIndex();
    const target = undoIndex(index);
    if (!target) {
      return undefined;
    }
    const content = await readText(vscode.Uri.joinPath(this.historyDir, target.entry.snap));
    this.writing = true;
    try {
      await writeText(this.jsonlUri, content);
      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(target.index));
      this.history = target.index;
    } finally {
      this.writing = false;
    }
    await this.reload();
    const undone = index.entries[index.cursor];
    return undone?.action;
  }

  async redo(): Promise<string | undefined> {
    const index = await this.readHistoryIndex();
    const target = redoIndex(index);
    if (!target) {
      return undefined;
    }
    const content = await readText(vscode.Uri.joinPath(this.historyDir, target.entry.snap));
    this.writing = true;
    try {
      await writeText(this.jsonlUri, content);
      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(target.index));
      this.history = target.index;
    } finally {
      this.writing = false;
    }
    await this.reload();
    return target.entry.action;
  }

  async canUndo(): Promise<boolean> {
    const index = await this.readHistoryIndex();
    return index.cursor > 0;
  }

  async pushTrash(items: Bookmark[]): Promise<void> {
    if (items.length === 0) {
      return;
    }
    const now = new Date().toISOString();
    const lines = items.map((bookmark) => JSON.stringify({ deletedAt: now, bookmark } satisfies TrashItem));
    const existing = await readText(this.trashUri);
    const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
    await writeText(this.trashUri, `${prefix}${lines.join('\n')}\n`);
  }

  async listTrash(): Promise<TrashItem[]> {
    const text = await readText(this.trashUri);
    const out: TrashItem[] = [];
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) {
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as TrashItem;
        if (parsed?.bookmark?.id) {
          out.push(parsed);
        }
      } catch {
        // 忽略坏行
      }
    }
    return out.reverse();
  }

  async clearTrash(): Promise<void> {
    await writeText(this.trashUri, '');
  }

  /** 把指定 id 从回收站移除（恢复后调用）。 */
  async removeTrash(ids: string[]): Promise<void> {
    const text = await readText(this.trashUri);
    const keep: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) {
        continue;
      }
      try {
        const item = JSON.parse(raw) as TrashItem;
        if (!item?.bookmark?.id || !ids.includes(item.bookmark.id)) {
          keep.push(raw);
        }
      } catch {
        // 丢掉坏行
      }
    }
    await writeText(this.trashUri, keep.length > 0 ? `${keep.join('\n')}\n` : '');
  }

  async updateConfig(next: Config): Promise<void> {
    await writeText(this.configUri, serializeConfig(next));
    this.config = next;
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
