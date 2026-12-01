import { Bookmark, BookmarkStatus, Config, DEFAULT_CONFIG, DEFAULT_GROUP, GitRef, Group } from './types';

export interface ParseResult {
  bookmarks: Bookmark[];
  errors: string[];
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function slugify(input: string): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return ascii || 'bm';
}

export function nextId(label: string, existing: Set<string>): string {
  const slug = slugify(label);
  const base = slug === 'bm' ? `bm-${Date.now().toString(36)}` : `bm-${slug}`;
  if (!existing.has(base)) {
    return base;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
  }
  return `${base}-${Date.now().toString(36)}`;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out = value.filter((item): item is string => typeof item === 'string');
  return out.length > 0 ? out : undefined;
}

function asStatus(value: unknown): BookmarkStatus {
  return value === 'reading' || value === 'done' ? value : 'todo';
}

function asGroupId(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : DEFAULT_GROUP;
}

/**
 * 容错解析 JSONL：坏行只记错误，不影响其余条目。
 * AI 写入的字段允许缺省，这里统一补齐。
 */
export function parseBookmarks(content: string, source?: string): ParseResult {
  const bookmarks: Bookmark[] = [];
  const errors: string[] = [];
  const where = (n: number): string => `${source ? `${source} ` : ''}第 ${n} 行`;
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);

  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('//')) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      errors.push(`${where(index + 1)}不是合法 JSON：${(err as Error).message}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      errors.push(`${where(index + 1)}不是对象`);
      return;
    }
    const item = parsed as Record<string, unknown>;
    const anchor = (item.anchor ?? {}) as Record<string, unknown>;
    const file = typeof anchor.file === 'string' ? normalizePath(anchor.file) : '';
    const lineNo = typeof anchor.line === 'number' ? anchor.line : Number(anchor.line);
    if (!file) {
      errors.push(`${where(index + 1)}缺少 anchor.file`);
      return;
    }
    if (!Number.isFinite(lineNo) || lineNo < 1) {
      errors.push(`${where(index + 1)}缺少合法的 anchor.line`);
      return;
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    if (!id) {
      id = nextId(typeof item.label === 'string' ? item.label : 'bm', seen);
    }
    if (seen.has(id)) {
      errors.push(`${where(index + 1)}id 重复：${id}，已跳过`);
      return;
    }
    seen.add(id);

    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '';
    if (!label) {
      errors.push(`${where(index + 1)}缺少 label，已用文件名代替`);
    }

    let ref: GitRef | undefined;
    const rawRef = anchor.ref;
    if (rawRef !== undefined && rawRef !== null) {
      if (typeof rawRef !== 'object') {
        errors.push(`${where(index + 1)}anchor.ref 不是对象`);
        ref = { kind: 'branch', name: '' };
      } else {
        const source = rawRef as Record<string, unknown>;
        const kind = source.kind === 'commit' ? 'commit' : 'branch';
        const name = typeof source.name === 'string' ? source.name.trim() : '';
        if (source.kind !== 'branch' && source.kind !== 'commit') {
          errors.push(`${where(index + 1)}anchor.ref.kind 只能是 branch 或 commit`);
        }
        if (!name) {
          errors.push(`${where(index + 1)}anchor.ref.name 为空`);
        } else if (kind === 'commit' && !/^[0-9a-f]{6,40}$/i.test(name)) {
          errors.push(`${where(index + 1)}anchor.ref 的 commit 必须是至少 6 位十六进制：${name}`);
        }
        ref = { kind, name };
      }
    }

    bookmarks.push({
      v: 1,
      id,
      group: asGroupId(item.group),
      tags: asStringArray(item.tags) ?? [],
      label: label || `${file}:${Math.trunc(lineNo)}`,
      summary: typeof item.summary === 'string' ? item.summary : undefined,
      detail: typeof item.detail === 'string' ? item.detail : undefined,
      status: asStatus(item.status),
      role: typeof item.role === 'string' ? (item.role as Bookmark['role']) : undefined,
      parentId: typeof item.parentId === 'string' && item.parentId ? item.parentId : null,
      order: typeof item.order === 'number' ? item.order : undefined,
      anchor: {
        file,
        line: Math.trunc(lineNo),
        text: typeof anchor.text === 'string' ? anchor.text.trim() : '',
        before: asStringArray(anchor.before)?.map((v) => v.trim()),
        after: asStringArray(anchor.after)?.map((v) => v.trim()),
        symbol: typeof anchor.symbol === 'string' ? anchor.symbol : undefined,
        scope: asStringArray(anchor.scope),
        ref,
      },
      source: item.source === 'ai' ? 'ai' : 'human',
      confidence: item.confidence === 'low' ? 'low' : item.confidence === 'high' ? 'high' : undefined,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowIso(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowIso(),
    });
  });

  return { bookmarks, errors };
}

export function serializeBookmarks(bookmarks: Bookmark[]): string {
  // 保持传入顺序（即磁盘顺序 / 追加顺序），避免每次写入重排、产生无意义 diff。
  return bookmarks.map((b) => JSON.stringify(b)).join('\n') + (bookmarks.length > 0 ? '\n' : '');
}

export function parseConfig(content: string): Config {
  try {
    const raw = JSON.parse(content) as Partial<Config>;
    const groups: Group[] = Array.isArray(raw.groups)
      ? raw.groups
          .filter((g): g is Group => !!g && typeof g.id === 'string' && typeof g.name === 'string')
          .map((g, i) => ({
            id: g.id,
            name: g.name,
            color: typeof g.color === 'string' ? g.color : '#8A8A8A',
            order: typeof g.order === 'number' ? g.order : i + 1,
          }))
      : [...DEFAULT_CONFIG.groups];
    return {
      v: 1,
      groups: groups.length > 0 ? groups : [...DEFAULT_CONFIG.groups],
      tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string') : [],
      lastGroup: typeof raw.lastGroup === 'string' ? raw.lastGroup : undefined,
    };
  } catch {
    return { ...DEFAULT_CONFIG, groups: [...DEFAULT_CONFIG.groups], tags: [...DEFAULT_CONFIG.tags] };
  }
}

export function serializeConfig(config: Config): string {
  return JSON.stringify(config, null, 2) + '\n';
}

export function collectTags(bookmarks: Bookmark[], config: Config): string[] {
  const set = new Set<string>(config.tags);
  for (const b of bookmarks) {
    for (const t of b.tags) {
      set.add(t);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

export function groupOf(config: Config, id: string): Group {
  return config.groups.find((g) => g.id === id) ?? { id, name: id, color: '#8A8A8A', order: 999 };
}
