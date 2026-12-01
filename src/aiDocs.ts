import { arrange } from './arrange';
import { Bookmark, Config, DEFAULT_GROUP, Resolution } from './types';

function formatTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  return `# CodeMark 写入契约（给 AI 看）

这个目录是 CodeMark 的笔记库。你在帮我读代码时，把梳理结果写进 \`${storageDir}/bookmarks.jsonl\`。

## 文件

| 路径 | 用途 |
|---|---|
| \`${storageDir}/bookmarks.jsonl\` | 唯一真相源，一行一个书签，只允许**追加** |
| \`${storageDir}/config.json\` | 分组与标签词表，**不要改**；需要新分组时告诉我 |
| \`${storageDir}/outline.md\` | 现有笔记的树状摘要，动手前先读，避免重复 |
| \`${storageDir}/.report.json\` | 扩展校验锚点后的结果，可用来修正行号 |

## 硬性规则

1. **只追加**：在文件末尾加行，不修改、不删除、不重排已有内容。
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
| \`group\` | 是 | 分组 id，取 \`config.json\` 里 \`groups[].id\`，不要自己造 |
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
| \`source\` | 是 | 固定 \`"ai"\` |
| \`createdAt\` / \`updatedAt\` | 是 | ISO 时间 |

## 示例（一行）

\`\`\`json
${example}
\`\`\`

## 分组与标签

- 分组以 \`config.json\` 的 \`groups\` 为准，只用已有的 \`id\`；需要新分组时告诉我，不要自己加。
- 标签优先复用 \`config.json\` 的 \`tags\` 和 \`outline.md\` 里出现过的词。

## 梳理链路时的写法

一个 API action 通常写成 3 条，用 \`parentId\` 串起来：

1. 入口：\`case "X":\` 那一行，\`role: "entry"\`，\`parentId: null\`
2. 实现：handler 函数签名那一行，\`role: "impl"\`，\`parentId\` = 第 1 条的 id
3. 最终操作：真正干活的调用（service / DB / 下游 RPC）那一行，\`role: "op"\`，\`parentId\` = 第 2 条的 id

三条用同一个 \`group\`，\`order\` 依次 1/2/3，\`label\` 前加 ①②③ 便于阅读。

## 写完自检

1. 每条 \`anchor.line\` 再对一遍当前文件行号。
2. \`anchor.text\` 用编辑器里的原文，不要用你的转述。
3. 追加后不要动文件其它部分。
4. 告诉我"已写入 N 条"，我会运行 CodeMark: 校验锚点。
`;
}

export function buildOutlineMd(bookmarks: Bookmark[], config: Config, generatedAt: string): string {
  const arr = arrange(bookmarks);
  const lines: string[] = [
    '# CodeMark · 阅读地图',
    '',
    `> 生成于 ${formatTime(generatedAt)}，由 CodeMark 自动维护；手改会被覆盖。`,
    `> 共 ${bookmarks.length} 条书签。`,
    '',
  ];
  const groups = [...config.groups].sort((a, b) => a.order - b.order);
  for (const group of groups) {
    const inGroup = arr.ordered.filter((b) => b.group === group.id);
    if (inGroup.length === 0) {
      continue;
    }
    lines.push(`## ${group.name} (${group.id})`, '');
    for (const b of inGroup) {
      const depth = arr.depthOf.get(b.id) ?? 0;
      const indent = '  '.repeat(depth);
      const mark = b.status === 'done' ? 'x' : ' ';
      const tags = b.tags.length > 0 ? ` \`${b.tags.join('` `')}\`` : '';
      lines.push(`${indent}- [${mark}] **${b.label}** — \`${b.anchor.file}:${arrLine(b)}\`${tags}`);
      if (b.summary) {
        lines.push(`${indent}  - ${b.summary}`);
      }
    }
    lines.push('');
  }
  const orphans = arr.ordered.filter((b) => !groups.some((g) => g.id === b.group));
  if (orphans.length > 0) {
    lines.push('## 未登记分组', '');
    for (const b of orphans) {
      lines.push(`- **${b.label}** — \`${b.anchor.file}:${arrLine(b)}\`（group: ${b.group}）`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function arrLine(b: Bookmark): number {
  return b.anchor.line;
}

export interface ReportIssue {
  id: string;
  label: string;
  file: string;
  line: number;
  status: Resolution['status'];
  resolvedLine: number;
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
      file: b.anchor.file,
      line: b.anchor.line,
      status: r.status,
      resolvedLine: r.line,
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
  const inGroup = bookmarks.filter((b) => b.group === groupId);
  const existing = inGroup.slice(0, 30).map((b) => `- ${b.anchor.file}:${b.anchor.line} ${b.label}`).join('\n');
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

## 写入位置

\`${storageDir}/bookmarks.jsonl\`（追加到文件末尾）
动手前先读 \`${storageDir}/skills.md\` 和 \`${storageDir}/outline.md\`。

## 分组

group = \`${groupId}\`（${group?.name ?? groupId}）

## 已有条目（不要重复）

${existing || '（空）'}

## 输出要求

- 只输出 JSONL 行，一行一个对象；不要解释，不要包 markdown 代码块。
- \`anchor.line\` 用当前磁盘上的真实行号，\`anchor.text\` 逐字复制该行原文。
- 强烈建议带 \`anchor.before\` / \`anchor.after\`（各 1~2 行原文）。
- 一个调用链写成多条，用 \`parentId\` 串起来，\`role\` 依次 entry / impl / op。

## 单行格式示例

${example}
`;
}
