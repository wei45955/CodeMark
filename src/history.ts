export interface HistoryEntry {
  /** 快照文件名，位于 history/ 下 */
  snap: string;
  ts: string;
  action: string;
}

export interface HistoryIndex {
  cursor: number;
  entries: HistoryEntry[];
}

export function emptyIndex(): HistoryIndex {
  return { cursor: -1, entries: [] };
}

export function parseIndex(content: string): HistoryIndex {
  try {
    const raw = JSON.parse(content) as Partial<HistoryIndex>;
    const entries = Array.isArray(raw.entries)
      ? raw.entries.filter(
          (e): e is HistoryEntry => !!e && typeof e.snap === 'string' && typeof e.ts === 'string',
        )
      : [];
    const cursor = typeof raw.cursor === 'number' ? raw.cursor : entries.length - 1;
    return { entries, cursor: Math.min(Math.max(cursor, entries.length > 0 ? 0 : -1), entries.length - 1) };
  } catch {
    return emptyIndex();
  }
}

export function serializeIndex(index: HistoryIndex): string {
  return JSON.stringify(index, null, 1) + '\n';
}

/** 新改动：丢弃当前光标之后的分支，追加新状态。 */
export function pushEntry(index: HistoryIndex, entry: HistoryEntry, limit: number): HistoryIndex {
  const entries = index.entries.slice(0, Math.max(index.cursor + 1, 0));
  entries.push(entry);
  let cursor = entries.length - 1;
  let pruned = entries;
  if (limit > 0 && entries.length > limit) {
    const drop = entries.length - limit;
    pruned = entries.slice(drop);
    cursor -= drop;
  }
  return { entries: pruned, cursor };
}

export function undoIndex(index: HistoryIndex): { index: HistoryIndex; entry: HistoryEntry } | undefined {
  if (index.cursor <= 0) {
    return undefined;
  }
  const cursor = index.cursor - 1;
  return { index: { ...index, cursor }, entry: index.entries[cursor] };
}

export function redoIndex(index: HistoryIndex): { index: HistoryIndex; entry: HistoryEntry } | undefined {
  if (index.cursor < 0 || index.cursor >= index.entries.length - 1) {
    return undefined;
  }
  const cursor = index.cursor + 1;
  return { index: { ...index, cursor }, entry: index.entries[cursor] };
}
