import { Anchor, Resolution } from './types';

const SEARCH_WINDOW = 40;
const FUZZY_THRESHOLD = 0.72;
const CTX_THRESHOLD = 0.5;

export function normalizeLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function bigrams(s: string): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i += 1) {
    const g = s.slice(i, i + 2);
    map.set(g, (map.get(g) ?? 0) + 1);
  }
  return map;
}

/** Dice 系数，0~1。对代码行这种短文本比编辑距离更稳。 */
export function similarity(a: string, b: string): number {
  if (a === b) {
    return 1;
  }
  if (a.length < 2 || b.length < 2) {
    return 0;
  }
  const ga = bigrams(a);
  const gb = bigrams(b);
  let overlap = 0;
  let total = 0;
  for (const [g, count] of ga) {
    total += count;
    const other = gb.get(g);
    if (other) {
      overlap += Math.min(count, other);
    }
  }
  for (const count of gb.values()) {
    total += count;
  }
  return total === 0 ? 0 : (2 * overlap) / total;
}

function contextScore(lines: string[], index: number, anchor: Anchor): number {
  const before = (anchor.before ?? []).map(normalizeLine).filter((l) => l.length > 0);
  const after = (anchor.after ?? []).map(normalizeLine).filter((l) => l.length > 0);
  const total = before.length + after.length;
  if (total === 0) {
    return 0.5;
  }
  let hits = 0;
  before.forEach((expected, k) => {
    const j = index - before.length + k;
    if (j >= 0 && normalizeLine(lines[j]) === expected) {
      hits += 1;
    }
  });
  after.forEach((expected, k) => {
    const j = index + 1 + k;
    if (j < lines.length && normalizeLine(lines[j]) === expected) {
      hits += 1;
    }
  });
  return hits / total;
}

/**
 * 四层定位：
 * T0 行号精确 → T1 邻近窗口 → T2 全文件唯一 → T3 模糊 → T4 失效。
 * 返回的 line 是解析后的行号，不修改 anchor 本身。
 */
export function resolveAnchor(lines: string[], anchor: Anchor): Resolution {
  const target = normalizeLine(anchor.text);
  const anchorIndex = Math.min(Math.max(anchor.line - 1, 0), Math.max(lines.length - 1, 0));

  if (!target) {
    return { status: 'stale', line: anchor.line, delta: 0, score: 0 };
  }

  if (anchorIndex < lines.length && normalizeLine(lines[anchorIndex]) === target) {
    return { status: 'exact', line: anchorIndex + 1, delta: 0, score: 1 };
  }

  let bestIndex = -1;
  let bestScore = -1;
  let bestDist = Number.MAX_SAFE_INTEGER;
  const start = Math.max(0, anchorIndex - SEARCH_WINDOW);
  const end = Math.min(lines.length - 1, anchorIndex + SEARCH_WINDOW);
  for (let i = start; i <= end; i += 1) {
    if (normalizeLine(lines[i]) !== target) {
      continue;
    }
    const dist = Math.abs(i - anchorIndex);
    const score = 1 + 0.2 * contextScore(lines, i, anchor) + 0.05 * (1 - dist / (SEARCH_WINDOW + 1));
    if (score > bestScore || (score === bestScore && dist < bestDist)) {
      bestScore = score;
      bestIndex = i;
      bestDist = dist;
    }
  }
  if (bestIndex >= 0) {
    return {
      status: bestDist === 0 ? 'exact' : 'moved',
      line: bestIndex + 1,
      delta: bestIndex - anchorIndex,
      score: Math.min(bestScore, 1),
    };
  }

  const matches: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (normalizeLine(lines[i]) === target) {
      matches.push(i);
    }
  }
  if (matches.length === 1) {
    return { status: 'moved', line: matches[0] + 1, delta: matches[0] - anchorIndex, score: 0.8 };
  }
  if (matches.length > 1) {
    let nearest = matches[0];
    for (const m of matches) {
      if (Math.abs(m - anchorIndex) < Math.abs(nearest - anchorIndex)) {
        nearest = m;
      }
    }
    return {
      status: 'fuzzy',
      line: nearest + 1,
      delta: nearest - anchorIndex,
      score: 0.55 + 0.1 * contextScore(lines, nearest, anchor),
    };
  }

  let fuzzyIndex = -1;
  let fuzzyScore = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const candidate = normalizeLine(lines[i]);
    if (candidate.length === 0) {
      continue;
    }
    const sim = similarity(candidate, target);
    if (sim <= fuzzyScore) {
      continue;
    }
    const ctx = contextScore(lines, i, anchor);
    if (ctx < CTX_THRESHOLD) {
      continue;
    }
    fuzzyScore = sim;
    fuzzyIndex = i;
  }

  if (fuzzyIndex >= 0 && fuzzyScore >= FUZZY_THRESHOLD) {
    return {
      status: 'fuzzy',
      line: fuzzyIndex + 1,
      delta: fuzzyIndex - anchorIndex,
      score: fuzzyScore,
    };
  }

  return { status: 'stale', line: anchor.line, delta: 0, score: 0 };
}

export function isHealthy(status: Resolution['status']): boolean {
  return status === 'exact' || status === 'moved';
}

export function statusText(status: Resolution['status']): string {
  switch (status) {
    case 'exact':
      return '精确';
    case 'moved':
      return '已漂移';
    case 'fuzzy':
      return '模糊命中';
    case 'missing':
      return '文件缺失';
    default:
      return '未命中';
  }
}
