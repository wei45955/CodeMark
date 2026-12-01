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
import {
  SkillsState,
  buildGroupOutlines,
  buildOutlineIndex,
  buildSkillsMd,
  groupFileName,
  skillsState,
} from './aiDocs';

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

function sameFiles(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [name, content] of a) {
    if (b.get(name) !== content) {
      return false;
    }
  }
  return true;
}

function serializeSnapshot(files: Map<string, string>): string {
  return JSON.stringify({ files: Object.fromEntries(files) });
}

function parseSnapshot(text: string): Map<string, string> | undefined {
  try {
    const raw = JSON.parse(text) as { files?: Record<string, string> };
    if (!raw || typeof raw !== 'object' || !raw.files || typeof raw.files !== 'object') {
      return undefined;
    }
    return new Map(Object.entries(raw.files));
  } catch {
    return undefined;
  }
}

export interface TrashItem {
  deletedAt: string;
  bookmark: Bookmark;
}

export class Store implements vscode.Disposable {
  readonly root: vscode.Uri;
  readonly dir: vscode.Uri;
  readonly historyDir: vscode.Uri;
  readonly groupsDir: vscode.Uri;
  readonly outlineDir: vscode.Uri;

  bookmarks: Bookmark[] = [];
  config: Config = { ...DEFAULT_CONFIG, groups: [...DEFAULT_CONFIG.groups], tags: [...DEFAULT_CONFIG.tags] };
  parseErrors: string[] = [];

  /** 当前磁盘上 groups/*.jsonl 的原始内容，用于 diff 和快照 */
  private groupContents = new Map<string, string>();
  private history: HistoryIndex = emptyIndex();
  private writing = false;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly limit: number;

  constructor(root: vscode.Uri, storageRel: string, historyLimit: number) {
    this.root = root;
    this.dir = vscode.Uri.joinPath(root, storageRel);
    this.historyDir = vscode.Uri.joinPath(this.dir, 'history');
    this.groupsDir = vscode.Uri.joinPath(this.dir, 'groups');
    this.outlineDir = vscode.Uri.joinPath(this.dir, 'outline');
    this.limit = Math.max(5, historyLimit);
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
  /** 旧版单文件布局，只用于迁移 */
  get legacyUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.dir, 'bookmarks.jsonl');
  }

  async isInitialized(): Promise<boolean> {
    return exists(this.groupsDir);
  }

  async ensureInit(): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.groupsDir);
    await vscode.workspace.fs.createDirectory(this.outlineDir);
    await vscode.workspace.fs.createDirectory(this.historyDir);
    if (!(await exists(this.configUri))) {
      await writeText(this.configUri, serializeConfig(this.config));
    }
    if (!(await exists(this.skillsUri))) {
      await writeText(this.skillsUri, buildSkillsMd(this.storageArg()));
    }
  }

  private storageArg(): string {
    const rel = vscode.workspace.asRelativePath(this.dir, false).replace(/\\/g, '/');
    return rel.startsWith('.') ? rel : `./${rel}`;
  }

  /** 旧版 bookmarks.jsonl 一次性拆到 groups/，原文件移到 history 里留底。 */
  private async migrateLegacy(): Promise<void> {
    if (!(await exists(this.legacyUri))) {
      return;
    }
    const content = await readText(this.legacyUri);
    await vscode.workspace.fs.createDirectory(this.groupsDir);
    await vscode.workspace.fs.createDirectory(this.historyDir);

    if (content.trim()) {
      const parsed = parseBookmarks(content, 'bookmarks.jsonl');
      const grouped = new Map<string, Bookmark[]>();
      for (const bookmark of parsed.bookmarks) {
        const list = grouped.get(bookmark.group) ?? [];
        list.push(bookmark);
        grouped.set(bookmark.group, list);
      }
      for (const [group, list] of grouped) {
        const target = vscode.Uri.joinPath(this.groupsDir, groupFileName(group));
        const existing = await readText(target);
        const existingBookmarks = existing ? parseBookmarks(existing, groupFileName(group)).bookmarks : [];
        const ids = new Set(existingBookmarks.map((b) => b.id));
        const merged = [...existingBookmarks, ...list.filter((b) => !ids.has(b.id))];
        await writeText(target, serializeBookmarks(merged));
      }
    }

    const keep = vscode.Uri.joinPath(this.historyDir, `legacy-bookmarks-${Date.now()}.jsonl`);
    await writeText(keep, content);
    try {
      await vscode.workspace.fs.delete(this.legacyUri);
    } catch {
      // 删不掉就留着，下次启动会再尝试
    }
  }

  private async readGroupFiles(): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    let entries: [string, vscode.FileType][] = [];
    try {
      entries = await vscode.workspace.fs.readDirectory(this.groupsDir);
    } catch {
      return files;
    }
    const order = new Map(this.config.groups.map((g, i) => [g.id, i]));
    const names = entries
      .filter(([name, type]) => type === vscode.FileType.File && name.toLowerCase().endsWith('.jsonl'))
      .map(([name]) => name)
      .sort((a, b) => {
        const oa = order.get(a.replace(/\.jsonl$/i, '')) ?? 999;
        const ob = order.get(b.replace(/\.jsonl$/i, '')) ?? 999;
        return oa - ob || a.localeCompare(b);
      });
    for (const name of names) {
      files.set(name, await readText(vscode.Uri.joinPath(this.groupsDir, name)));
    }
    return files;
  }

  /** 旧版单文件快照 -> 新版整组文件快照，迁移后撤销链还能用。 */
  private async migrateHistorySnapshots(index: HistoryIndex): Promise<HistoryIndex> {
    if (!index.entries.some((e) => e.snap.endsWith('.jsonl'))) {
      return index;
    }
    const entries: HistoryEntry[] = [];
    for (const entry of index.entries) {
      if (!entry.snap.endsWith('.jsonl')) {
        entries.push(entry);
        continue;
      }
      const oldUri = vscode.Uri.joinPath(this.historyDir, entry.snap);
      if (!(await exists(oldUri))) {
        // 快照丢了就别转成空状态，保留原条目让撤销自己拒绝
        entries.push(entry);
        continue;
      }
      const content = await readText(oldUri);
      const parsed = parseBookmarks(content, entry.snap);
      const grouped = new Map<string, Bookmark[]>();
      for (const bookmark of parsed.bookmarks) {
        const file = groupFileName(bookmark.group);
        const list = grouped.get(file) ?? [];
        list.push(bookmark);
        grouped.set(file, list);
      }
      const files = new Map<string, string>();
      for (const [file, list] of grouped) {
        files.set(file, serializeBookmarks(list));
      }
      const snap = entry.snap.replace(/\.jsonl$/i, '.json');
      await writeText(vscode.Uri.joinPath(this.historyDir, snap), serializeSnapshot(files));
      entries.push({ ...entry, snap });
    }
    return { ...index, entries };
  }

  async reload(): Promise<void> {
    await this.migrateLegacy();
    const [configText, historyText] = await Promise.all([
      readText(this.configUri),
      readText(vscode.Uri.joinPath(this.historyDir, 'index.json')),
    ]);
    this.config = configText ? parseConfig(configText) : { ...DEFAULT_CONFIG, groups: [...DEFAULT_CONFIG.groups] };

    const files = await this.readGroupFiles();
    const bookmarks: Bookmark[] = [];
    const errors: string[] = [];
    for (const [name, content] of files) {
      const fileGroup = name.replace(/\.jsonl$/i, '');
      const parsed = parseBookmarks(content, `groups/${name}`);
      errors.push(...parsed.errors);
      for (const bookmark of parsed.bookmarks) {
        if (groupFileName(bookmark.group) !== name) {
          errors.push(`groups/${name}：条目 ${bookmark.id} 的 group=${bookmark.group} 与文件名不一致`);
        }
        bookmarks.push(bookmark);
      }
    }

    this.groupContents = files;
    this.bookmarks = bookmarks;
    this.parseErrors = errors;

    const parsedHistory = parseIndex(historyText);
    const history = await this.migrateHistorySnapshots(parsedHistory);
    if (history !== parsedHistory) {
      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(history));
    }
    this.history = history;

    this.emitter.fire();
    if (this.bookmarks.length > 0 && !(await exists(this.outlineUri))) {
      await this.writeOutlines();
    }
  }

  setWriting(value: boolean): void {
    this.writing = value;
  }

  isWriting(): boolean {
    return this.writing;
  }

  private buildContents(next: Bookmark[]): Map<string, string> {
    const grouped = new Map<string, Bookmark[]>();
    for (const bookmark of next) {
      const file = groupFileName(bookmark.group);
      const list = grouped.get(file) ?? [];
      list.push(bookmark);
      grouped.set(file, list);
    }
    const out = new Map<string, string>();
    for (const [file, list] of grouped) {
      out.set(file, serializeBookmarks(list));
    }
    return out;
  }

  async commit(next: Bookmark[], action: string): Promise<boolean> {
    await this.ensureInit();
    const nextContents = this.buildContents(next);
    if (sameFiles(nextContents, this.groupContents)) {
      return false;
    }

    this.writing = true;
    try {
      const index = await this.readHistoryIndex();
      let working = index;
      if (working.entries.length === 0) {
        const base: HistoryEntry = {
          snap: `state-${Date.now().toString(36)}-0.json`,
          ts: new Date().toISOString(),
          action: '初始状态',
        };
        await writeText(vscode.Uri.joinPath(this.historyDir, base.snap), serializeSnapshot(this.groupContents));
        working = { entries: [base], cursor: 0 };
      }

      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const snap: HistoryEntry = {
        snap: `state-${stamp}.json`,
        ts: new Date().toISOString(),
        action,
      };
      await writeText(vscode.Uri.joinPath(this.historyDir, snap.snap), serializeSnapshot(nextContents));
      working = pushEntry(working, snap, this.limit);

      for (const [file, content] of nextContents) {
        if (this.groupContents.get(file) !== content) {
          await writeText(vscode.Uri.joinPath(this.groupsDir, file), content);
        }
      }
      for (const file of this.groupContents.keys()) {
        if (!nextContents.has(file)) {
          try {
            await vscode.workspace.fs.delete(vscode.Uri.joinPath(this.groupsDir, file));
          } catch {
            // 文件已不在，忽略
          }
        }
      }

      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(working));
      this.history = working;
      this.groupContents = nextContents;
      this.bookmarks = next;
      this.parseErrors = [];
      await this.pruneSnapshots(working);
      await this.writeOutlines();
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

  private async restoreSnapshot(files: Map<string, string>): Promise<void> {
    await this.ensureInit();
    for (const [file, content] of files) {
      await writeText(vscode.Uri.joinPath(this.groupsDir, file), content);
    }
    for (const file of this.groupContents.keys()) {
      if (!files.has(file)) {
        try {
          await vscode.workspace.fs.delete(vscode.Uri.joinPath(this.groupsDir, file));
        } catch {
          // 忽略
        }
      }
    }
  }

  /** 删掉被裁剪掉的快照文件，避免 history 目录无限增长。 */
  private async pruneSnapshots(index: HistoryIndex): Promise<void> {
    try {
      const keep = new Set(index.entries.map((e) => e.snap));
      const entries = await vscode.workspace.fs.readDirectory(this.historyDir);
      const stale = entries
        .filter(([name, type]) => type === vscode.FileType.File && /^state-.*\.json$/.test(name) && !keep.has(name))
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
    const snapshot = parseSnapshot(await readText(vscode.Uri.joinPath(this.historyDir, target.entry.snap)));
    if (!snapshot) {
      // 旧版单文件快照，格式不兼容，宁可不回滚也不误删
      return undefined;
    }
    this.writing = true;
    try {
      await this.restoreSnapshot(snapshot);
      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(target.index));
      this.history = target.index;
    } finally {
      this.writing = false;
    }
    await this.reload();
    await this.writeOutlines();
    const undone = index.entries[index.cursor];
    return undone?.action;
  }

  async redo(): Promise<string | undefined> {
    const index = await this.readHistoryIndex();
    const target = redoIndex(index);
    if (!target) {
      return undefined;
    }
    const snapshot = parseSnapshot(await readText(vscode.Uri.joinPath(this.historyDir, target.entry.snap)));
    if (!snapshot) {
      // 旧版单文件快照，格式不兼容，宁可不回滚也不误删
      return undefined;
    }
    this.writing = true;
    try {
      await this.restoreSnapshot(snapshot);
      await writeText(vscode.Uri.joinPath(this.historyDir, 'index.json'), serializeIndex(target.index));
      this.history = target.index;
    } finally {
      this.writing = false;
    }
    await this.reload();
    await this.writeOutlines();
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

  /** 生成 outline.md 索引和每个分组一份明细；AI 只读自己那份。 */
  async writeOutlines(): Promise<void> {
    const now = new Date().toISOString();
    const files = buildGroupOutlines(this.bookmarks, this.config, now);
    await vscode.workspace.fs.createDirectory(this.outlineDir);
    try {
      const existing = await vscode.workspace.fs.readDirectory(this.outlineDir);
      for (const [name, type] of existing) {
        if (type === vscode.FileType.File && name.endsWith('.md') && !files.has(name)) {
          await vscode.workspace.fs.delete(vscode.Uri.joinPath(this.outlineDir, name));
        }
      }
    } catch {
      // 目录刚建好时可能读不到，忽略
    }
    for (const [name, content] of files) {
      await writeText(vscode.Uri.joinPath(this.outlineDir, name), content);
    }
    await writeText(this.outlineUri, buildOutlineIndex(this.bookmarks, this.config, now));
  }

  async skillsStatus(): Promise<SkillsState | 'missing'> {
    if (!(await exists(this.skillsUri))) {
      return 'missing';
    }
    const current = await readText(this.skillsUri);
    return skillsState(current, buildSkillsMd(this.storageArg()));
  }

  async updateSkills(backup: boolean): Promise<void> {
    if (backup && (await exists(this.skillsUri))) {
      await writeText(
        vscode.Uri.joinPath(this.dir, 'skills.md.bak'),
        await readText(this.skillsUri),
      );
    }
    await writeText(this.skillsUri, buildSkillsMd(this.storageArg()));
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
