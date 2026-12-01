import { Bookmark } from './types';

export interface Arrangement {
  roots: Bookmark[];
  childrenOf: Map<string | null, Bookmark[]>;
  depthOf: Map<string, number>;
  /** 先序展开，用于快捷键前后跳转 */
  ordered: Bookmark[];
}

function byOrder(a: Bookmark, b: Bookmark): number {
  const oa = a.order ?? 0;
  const ob = b.order ?? 0;
  if (oa !== ob) {
    return oa - ob;
  }
  return a.createdAt.localeCompare(b.createdAt) || a.label.localeCompare(b.label);
}

export function arrange(bookmarks: Bookmark[]): Arrangement {
  const ids = new Set(bookmarks.map((b) => b.id));
  const childrenOf = new Map<string | null, Bookmark[]>();
  const parentOf = new Map<string, string | null>();
  for (const b of bookmarks) {
    const parent = b.parentId && ids.has(b.parentId) && b.parentId !== b.id ? b.parentId : null;
    parentOf.set(b.id, parent);
    const list = childrenOf.get(parent) ?? [];
    list.push(b);
    childrenOf.set(parent, list);
  }

  // 断环：沿 parent 链回溯，遇到环就挂到根上。
  for (const b of bookmarks) {
    const seen = new Set<string>([b.id]);
    let cur = parentOf.get(b.id) ?? null;
    while (cur) {
      if (seen.has(cur)) {
        const list = childrenOf.get(cur) ?? [];
        const idx = list.findIndex((x) => x.id === b.id);
        if (idx >= 0) {
          list.splice(idx, 1);
        }
        const roots = childrenOf.get(null) ?? [];
        roots.push(b);
        childrenOf.set(null, roots);
        parentOf.set(b.id, null);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }

  for (const list of childrenOf.values()) {
    list.sort(byOrder);
  }

  const roots = childrenOf.get(null) ?? [];
  const ordered: Bookmark[] = [];
  const depthOf = new Map<string, number>();
  const walk = (list: Bookmark[], depth: number): void => {
    for (const b of list) {
      if (depthOf.has(b.id)) {
        continue;
      }
      depthOf.set(b.id, depth);
      ordered.push(b);
      walk(childrenOf.get(b.id) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  // 兜底：理论上不会有漏网的
  for (const b of bookmarks) {
    if (!depthOf.has(b.id)) {
      depthOf.set(b.id, 0);
      ordered.push(b);
    }
  }

  return { roots, childrenOf, depthOf, ordered };
}

export function rootOf(bookmark: Bookmark, byId: Map<string, Bookmark>): Bookmark {
  let cur = bookmark;
  const seen = new Set<string>();
  while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
    seen.add(cur.parentId);
    cur = byId.get(cur.parentId)!;
  }
  return cur;
}
