import { createHash } from 'crypto';
import { arrange } from './arrange';
import { Bookmark, Config, Resolution } from './types';

function formatTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** groups/<id>.jsonl，非 ASCII 的 group id 用短横线替代。 */
export function groupFileName(groupId: string): string {
  const safe = groupId.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
  return `${safe || 'group'}.jsonl`;
}

export function groupOutlineFileName(groupId: string): string {
  return groupFileName(groupId).replace(/\.jsonl$/, '.md');
}

const SKILLS_MARKER = /^<!--\s*codemark-skills:([0-9a-f]{6,64})\s*-->$/;

/**
 * skills.md 顶部埋内容指纹：内容变了指纹就变，插件据此判断旧契约是否需要更新。
 * 不维护版本号，只比较内容。
 */
export function withSkillsMarker(body: string): string {
  return `<!-- codemark-skills:${hashText(body)} -->\n${body}`;
}

export function skillsMarker(content: string): { marker?: string; bodyHash: string } {
  const firstLine = content.split('\n', 1)[0].trim();
  const match = firstLine.match(SKILLS_MARKER);
  const body = match ? content.slice(content.indexOf('\n') + 1) : content;
  return { marker: match?.[1], bodyHash: hashText(body) };
}

export type SkillsState = 'current' | 'outdated' | 'edited';

/**
 * current  = 已是最新
 * outdated = 旧版生成、没人改过，可以安全覆盖
 * edited   = 有人手动改过，覆盖前要确认
 */
export function skillsState(content: string, expected: string): SkillsState {
  const now = skillsMarker(expected);
  const old = skillsMarker(content);
  if (old.marker && old.marker === now.marker) {
    return 'current';
  }
  if (old.marker && old.marker === old.bodyHash) {
    return 'outdated';
  }
  return 'edited';
}

const SAMPLE = {
  v: 1,
  id: 'bm-event-entry',
  group: 'data-plane',
  tags: ['入口', '云API'],
  label: 'Action 总分发',
  summary: '所有云 API action 进入控制面的唯一 switch',
  status: 'reading',
  role: 'entry',
  parentId: null,
  order: 1,
  anchor: {
    file: 'sandhub/internal/api/handlers/api.go',
    line: 1009,
    text: 'case "DescribeEventCenterEvents":',
    before: ['// 根据Action分发请求', 'switch systemRequest.Action {'],
    after: ['h.handleDescribeEventCenterEvents(c)'],
    symbol: 'handleSystemRequest',
    scope: ['func handleSystemRequest', 'switch systemRequest.Action', 'case DescribeEventCenterEvents'],
  },
  source: 'ai',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

export function buildSkillsMd(storageDir: string): string {
  const example = JSON.stringify(SAMPLE);
  const body = `# CodeMark 写入契约（给 AI 看）

这个目录**按分组拆成多个文件**。你只处理目标分组的那一个文件，不要全量读取，避免信息过载。

## 文件

| 路径 | 用途 |
|---|---|
| \`${storageDir}/groups/<group-id>.jsonl\` | 某个分组的书签，只追加这一个文件 |
| \`${storageDir}/groups/\` 下的其它文件 | 别的分组，**不要读、不要改** |
| \`${storageDir}/config.json\` | 分组与标签词表；读它选 group id，**不要改** |
| \`${storageDir}/outline/<group-id>.md\` | 目标分组的树状摘要，动手前只读这一个 |
| \`${storageDir}/outline.md\` | 所有分组的索引，一般不需要看 |
| \`${storageDir}/.report.json\` | 锚点校验结果，可用来修正行号 |

## 工作流程

1. 读 \`config.json\`，从 \`groups[].id\` 里选一个目标分组。
2. 只读 \`groups/<group-id>.jsonl\` 和 \`outline/<group-id>.md\`，**不要读其它分组**。
3. 把新条目**追加**到 \`groups/<group-id>.jsonl\` 末尾。
4. 每条的 \`group\` 必须与文件名里的 group id 完全一致。

## 硬性规则

1. **只追加目标分组文件**：不修改、不删除、不重排已有行，不碰其它分组文件。
2. 一行一个 JSON 对象，UTF-8，不要换行、不要注释、不要尾逗号。
3. \`anchor.file\` 是**相对工作区根目录**的路径，用 \`/\` 分隔。
4. \`anchor.line\` 是 **1-based**，必须和你实际读到的行号一致。
5. \`anchor.text\` 必须是该行**去掉首尾空白后逐字复制**的原文，不许改写、缩写、加省略号。
6. \`anchor.before\` / \`anchor.after\` **强烈建议给**：各 1~2 行，同样逐字复制。行号漂移后主要靠它们重新定位。
7. \`id\` 全局唯一，格式 \`bm-<小写英文短横线>\`；重复就加 \`-2\`、\`-3\`。
8. 一条都拿不准时，加 \`"confidence": "low"\`，我会人工复核。
9. 每条都要有 \`label\`（一句话标题）和 \`summary\`（为什么值得记）。

## 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| \`v\` | 是 | 固定 \`1\` |
| \`id\` | 是 | 稳定唯一 id |
| \`group\` | 是 | 与文件名一致的 group id |
| \`tags\` | 否 | 字符串数组，优先复用已有词 |
| \`label\` | 是 | 一句话标题，≤ 40 字 |
| \`summary\` | 建议 | 一两句话说明这条为什么重要 |
| \`detail\` | 否 | 更长的说明，支持 markdown |
| \`status\` | 是 | \`todo\` / \`reading\` / \`done\`，新写的用 \`todo\` |
| \`role\` | 否 | \`entry\`（入口）/ \`impl\`（实现）/ \`op\`（最终操作）/ \`note\` |
| \`parentId\` | 否 | 父书签 id，用来表达"入口 → 实现 → 最终操作" |
| \`order\` | 否 | 同级顺序，从 1 开始 |
| \`anchor.file\` | 是 | 相对路径 |
| \`anchor.line\` | 是 | 1-based 行号 |
| \`anchor.text\` | 是 | 该行原文 |
| \`anchor.before\` / \`after\` | 建议 | 上下文各 1~2 行 |
| \`anchor.symbol\` | 否 | 所属函数/方法名 |
| \`anchor.scope\` | 否 | 结构面包屑 |
| \`anchor.ref\` | 否 | 绑定分支/Commit，见下 |
| \`source\` | 是 | 固定 \`"ai"\` |
| \`createdAt\` / \`updatedAt\` | 是 | ISO 时间 |

## 绑定分支/Commit（可选）

\`anchor.ref\` 不写就是当前工作区。要标记别的分支上的代码时：

\`\`\`json
"ref": { "kind": "branch", "name": "feat/workbuddy-qos-v2" }
"ref": { "kind": "commit", "name": "898a1b1" }
\`\`\`

- \`branch\` 每次校验都会重新解析到最新 tip，不需要改 jsonl。
- branch 可以写本地分支名，也可以写 \`origin/xxx\`；本地没有时会读远程跟踪分支，不会自动 fetch，也不会创建本地分支。
- \`commit\` 必须是至少 6 位十六进制。
- 有 \`ref\` 时，\`anchor.line\`、\`anchor.text\`、\`anchor.before/after\` 都必须按**该 ref 的文件内容**写，不是当前工作区。
- 不要为了写书签去 checkout/switch 分支，插件只读 git 对象。
- 文件路径仍然是相对工作区根目录。

## 示例（一行，写到 groups/data-plane.jsonl）

\`\`\`json
${example}
\`\`\`

## 梳理链路时的写法

一个 API action 通常写成 3 条，用 \`parentId\` 串起来：

1. 入口：\`case "X":\` 那一行，\`role: "entry"\`，\`parentId: null\`
2. 实现：handler 函数签名那一行，\`role: "impl"\`，\`parentId\` = 第 1 条的 id
3. 最终操作：真正干活的调用（service / DB / 下游 RPC）那一行，\`role: "op"\`，\`parentId\` = 第 2 条的 id

三条用同一个 \`group\`，\`order\` 依次 1/2/3，\`label\` 前加 ①②③ 便于阅读。

## 写完自检

1. 每条 \`anchor.line\` 再对一遍当前文件行号。
2. \`anchor.text\` 用编辑器里的原文，不要用你的转述。
3. \`group\` 和文件名一致，且只动了这一个文件。
4. 告诉我"已写入 N 条到 <group-id>"，我会运行 CodeMark: 校验锚点。
`;
  return withSkillsMarker(body);
}

function groupTree(bookmarks: Bookmark[], groupId: string): string[] {
  const arr = arrange(bookmarks.filter((b) => b.group === groupId));
  const lines: string[] = [];
  for (const b of arr.ordered) {
    const depth = arr.depthOf.get(b.id) ?? 0;
    const indent = '  '.repeat(depth);
    const mark = b.status === 'done' ? 'x' : ' ';
    const tags = b.tags.length > 0 ? ` \`${b.tags.join('` `')}\`` : '';
    lines.push(`${indent}- [${mark}] **${b.label}** — \`${b.anchor.file}:${b.anchor.line}\`${tags}`);
    if (b.summary) {
      lines.push(`${indent}  - ${b.summary}`);
    }
  }
  return lines;
}

export function buildOutlineIndex(bookmarks: Bookmark[], config: Config, generatedAt: string): string {
  const groups = [...config.groups].sort((a, b) => a.order - b.order);
  const lines: string[] = [
    '# CodeMark · 阅读地图',
    '',
    `> 生成于 ${formatTime(generatedAt)}，由 CodeMark 自动维护；手改会被覆盖。`,
    `> 共 ${bookmarks.length} 条书签。细节见各分组的 outline。`,
    '',
    '| 分组 | 条目 | 文件 |',
    '|---|---|---|',
  ];
  for (const group of groups) {
    const count = bookmarks.filter((b) => b.group === group.id).length;
    const file = groupOutlineFileName(group.id);
    const link = count > 0 ? `[outline/${file}](outline/${file})` : '—';
    lines.push(`| ${group.name} | ${count} | ${link} |`);
  }
  const unknown = bookmarks.filter((b) => !groups.some((g) => g.id === b.group));
  for (const id of [...new Set(unknown.map((b) => b.group))]) {
    const file = groupOutlineFileName(id);
    lines.push(`| ${id}（未登记） | ${unknown.filter((b) => b.group === id).length} | [outline/${file}](outline/${file}) |`);
  }
  lines.push('');
  return lines.join('\n');
}

export function buildGroupOutline(
  bookmarks: Bookmark[],
  config: Config,
  groupId: string,
  generatedAt: string,
): string {
  const group = config.groups.find((g) => g.id === groupId);
  const lines: string[] = [
    `# ${group?.name ?? groupId} (${groupId})`,
    '',
    `> 生成于 ${formatTime(generatedAt)}；只包含 ${groupId} 分组。`,
    '',
  ];
  const tree = groupTree(bookmarks, groupId);
  if (tree.length === 0) {
    lines.push('（空）');
  } else {
    lines.push(...tree);
  }
  lines.push('');
  return lines.join('\n');
}

/** 返回 outline 目录下的文件名 -> 内容。 */
export function buildGroupOutlines(
  bookmarks: Bookmark[],
  config: Config,
  generatedAt: string,
): Map<string, string> {
  const out = new Map<string, string>();
  const ids = new Set<string>(config.groups.map((g) => g.id));
  for (const b of bookmarks) {
    ids.add(b.group);
  }
  for (const id of ids) {
    if (!bookmarks.some((b) => b.group === id)) {
      continue;
    }
    out.set(groupOutlineFileName(id), buildGroupOutline(bookmarks, config, id, generatedAt));
  }
  return out;
}

export interface ReportIssue {
  id: string;
  label: string;
  group: string;
  file: string;
  line: number;
  ref?: string;
  status: Resolution['status'];
  resolvedLine: number;
  error?: string;
  hint: string;
}

export function buildReport(
  bookmarks: Bookmark[],
  resolutions: Map<string, Resolution>,
  parseErrors: string[],
  generatedAt: string,
): string {
  const issues: ReportIssue[] = [];
  const counts: Record<string, number> = { exact: 0, moved: 0, fuzzy: 0, stale: 0, missing: 0 };
  for (const b of bookmarks) {
    const r = resolutions.get(b.id);
    if (!r) {
      continue;
    }
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    if (r.status === 'exact') {
      continue;
    }
    issues.push({
      id: b.id,
      label: b.label,
      group: b.group,
      file: b.anchor.file,
      line: b.anchor.line,
      ref: b.anchor.ref ? `${b.anchor.ref.kind}:${b.anchor.ref.name}` : undefined,
      status: r.status,
      resolvedLine: r.line,
      error: r.error,
      hint:
        r.status === 'moved'
          ? `行号漂移 ${r.delta} 行，已自动跟随到 ${r.line}`
          : r.status === 'fuzzy'
            ? `模糊命中 ${r.line}，请确认后更新 anchor.line/text`
            : r.status === 'missing'
              ? '文件不存在，可能被移动或重命名'
              : '未找到锚点，请重新 Read 该文件并更新 anchor.line / text / before / after',
    });
  }
  const payload = {
    generatedAt,
    summary: { total: bookmarks.length, ...counts },
    parseErrors,
    issues,
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function buildAiPrompt(
  bookmarks: Bookmark[],
  config: Config,
  groupId: string,
  storageDir: string,
  task: string,
): string {
  const group = config.groups.find((g) => g.id === groupId);
  const file = groupFileName(groupId);
  const outline = groupOutlineFileName(groupId);
  const inGroup = bookmarks.filter((b) => b.group === groupId);
  const existing = inGroup
    .slice(0, 30)
    .map((b) => `- ${b.anchor.file}:${b.anchor.line} ${b.label}`)
    .join('\n');
  const example = JSON.stringify({
    v: 1,
    id: 'bm-example',
    group: groupId,
    tags: ['入口'],
    label: '一句话标题',
    summary: '为什么值得记',
    status: 'todo',
    role: 'entry',
    parentId: null,
    order: 1,
    anchor: {
      file: '相对/工作区/路径.go',
      line: 100,
      text: '这一行的原文',
      before: ['上一行原文', '上上行原文'],
      after: ['下一行原文'],
      symbol: '所在函数名',
    },
    source: 'ai',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  return `你是我的代码阅读助手。请完成下面的梳理任务，并把结果写进 CodeMark 笔记。

## 任务

${task}

## 只碰这一个分组

- 分组：\`${groupId}\`（${group?.name ?? groupId}）
- 写入：\`${storageDir}/groups/${file}\`
- 只读：\`${storageDir}/groups/${file}\` 和 \`${storageDir}/outline/${outline}\`
- **不要读其它分组的文件**，避免信息过载。

## 已有条目（不要重复）

${existing || '（空）'}

## 输出要求

- 只输出 JSONL 行，一行一个对象；不要解释，不要包 markdown 代码块。
- \`group\` 固定为 \`${groupId}\`，\`anchor.line\` 用当前磁盘真实行号。
- \`anchor.text\` 逐字复制该行原文，强烈建议带 \`anchor.before\` / \`anchor.after\`。
- 一个调用链写成多条，用 \`parentId\` 串起来，\`role\` 依次 entry / impl / op。
- 如果目标代码只在某个分支/Commit 上，加 \`anchor.ref\`（branch 用名字，commit 至少 6 位十六进制），行号和原文要按该 ref 写。

## 单行格式示例

${example}
`;
}
