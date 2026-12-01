# CodeMark 设计备忘

> 0.1.0 的实现依据。改数据格式前先看这里，`skills.md` 和 AI 契约都依赖它。

## 1. 定位

读代码时的**结构化笔记**。Bookmarks 只借"行内打点 + 快速跳转"的理念；CodeScale 只借工程脚手架（tsc → out、原生 webview、vsce）。两者都不复用数据模型。

北向目标：一个控制面 action 从 `case "X":` → handler → 最终 service 调用，能作为**一条链**被记录、跳转和回看，而不是三条互不相干的书签。

## 2. 决策记录

| 问题 | 结论 | 原因 |
|---|---|---|
| 名字 | CodeMark | 与 CodeScale 同族，短、好敲；不对外发布，不纠结重名 |
| 落点 | `/data/workspace/project/CodeMark` | 与 CodeScale 同级 |
| 存储 | `.vscode/.codemark/bookmarks.jsonl` | 一行一条，追加和 git 合并都比单 JSON 稳 |
| 结构 | 双轴：group/tags（主题）+ parentId（链路） | 两条轴正交，扁平存储、树状渲染 |
| AI | 零 MCP；`skills.md` 契约 + 文件回读 | 不引入进程/端口/授权 |
| AGENTS.md | 不碰 | 只在 `.vscode` 内自治 |

## 3. 数据模型

`bookmarks.jsonl` 每行一个对象：

```json
{
  "v": 1,
  "id": "bm-event-entry",
  "group": "data-plane",
  "tags": ["入口", "云API"],
  "label": "Action 总分发",
  "summary": "所有云 API action 进入控制面的唯一 switch",
  "detail": "可选 markdown",
  "status": "todo|reading|done",
  "role": "entry|impl|op|note",
  "parentId": null,
  "order": 1,
  "anchor": {
    "file": "相对工作区/路径.go",
    "line": 1009,
    "text": "该行去首尾空白的原文",
    "before": ["前两行"],
    "after": ["后一行"],
    "symbol": "handleSystemRequest",
    "scope": ["func handleSystemRequest", "switch ...", "case ..."]
  },
  "source": "human|ai",
  "confidence": "high|low",
  "createdAt": "ISO",
  "updatedAt": "ISO"
}
```

- 树只在渲染时由 `parentId` 推导（`src/arrange.ts`），存储保持扁平。断环会挂回根节点。
- `config.json` 存 group、标签词表、`lastGroup`。AI 不允许改它。
- 解析是**容错**的：坏行进 `parseErrors`，不影响其它条目；重复 id 跳过。

## 4. 锚点（核心）

`resolveAnchor(lines, anchor)` 五层：

| 层 | 判据 | 状态 |
|---|---|---|
| T0 | 行号命中且原文一致 | `exact` |
| T1 | ±40 行内找到原文，上下文得分最高 | `moved` |
| T2 | 全文件唯一原文 | `moved` |
| T3 | bigram 相似度 ≥0.72 且上下文 ≥50% | `fuzzy` |
| T4 | 都不中 / 文件不存在 | `stale` / `missing` |

- 上下文得分 = `before`/`after` 命中比例，用于区分同名行。
- `validate` 会把 `moved` 静默回写行号（history 记一条"跟随锚点漂移"），`fuzzy`/`stale` 只报告不动。
- `.report.json` 是给 AI 回读的自纠清单。

## 5. 结构与链路

- 手工：面板里编辑 `parentId`、`order`；删除父节点会连带子树（进回收站）。
- 半自动：**追踪调用链**。从当前行的调用出发，用 `executeDefinitionProvider` / `executeImplementationProvider` 逐跳解析；每跳用 QuickPick 让用户选继续追哪个调用，避免瞎猜。
- 作用域：`describeScope` 用 DocumentSymbol 取所在符号，再按缩进向上补 Go 的 `switch` / `case`。
- `Ctrl+Alt+]` / `[` 在**当前链路**里前后走，不是全项目书签顺序。

## 6. 撤销与回收站

`history/index.json`：

```json
{ "cursor": 3, "entries": [{ "snap": "state-xxx.jsonl", "ts": "...", "action": "添加书签「X」" }] }
```

- `entries` 是文件状态的完整快照，`cursor` 指向当前状态。
- 每次提交：截断 cursor 之后的分支 → 写新快照 → 写 bookmarks.jsonl。
- 撤销 = cursor-1 并回写快照；重做 = cursor+1。上限 `codemark.historyLimit`（默认 50），超出的快照文件会删除。
- 删除另外写 `trash.jsonl`（`{deletedAt, bookmark}`），`恢复已删除的书签` 可挑回。
- 注意：只有经过扩展的改动才进 history；AI 直接改文件只触发热加载，不进撤销栈。

## 7. AI 闭环

```
skills.md  ──读──▶  AI  ──追加──▶  bookmarks.jsonl ──watch──▶ 扩展
   ▲                                                    │
   └──────── outline.md（现有笔记）          .report.json（校验结果）◀──┘
```

- `skills.md`：格式、硬性规则（只追加、1-based 行号、逐字复制原文）、字段表、链路写法。
- `outline.md`：树状摘要，防止 AI 重复造条目。
- `.report.json`：未命中清单 + 建议，让 AI 二次修正。
- 两条写入路径：直接改文件（热加载）、粘贴导入（`codemark.importText`，带坏行/重复 id 处理）。
- AI 只写人类可读字段，指纹/偏移由扩展现算——避免 AI 算哈希算错还静默。

## 8. 代码里的标题与面板选中

- 默认 `labelStyle=above`：用 **CodeLens** 在书签行上方单独占一行渲染标题，点击即跳转并在面板选中。行尾 `after` decoration 在长行上几乎看不见，所以降级为可选项。
- CodeLens 被关闭时自动退回行尾标签，避免"什么都没显示"。
- 行级 hover 始终保留（`above` 模式也有），显示摘要、详情、标签。
- 面板维护 `activeId`：点击条目、点 CodeLens、`codemark.reveal`、光标落到书签行都会更新；webview 高亮并把该条滚到可见区域，同时自动展开所在分组。

## 9. 已知限制 / 下一步

- 多根工作区未支持（只取第一个 folder）。
- 追踪调用链依赖语言服务；Go interface 方法可能停在声明而非实现。
- 行内标签用 `after` decoration，不进入文本，不可被光标选中；默认已改为 CodeLens，`inline` 模式仅作备选。
- 回收站与 history 不会自动清理（history 快照会按上限删）。
- 下一步候选：拖拽排序、按 tag 的保存视图、git 过期提醒（"这条所在文件已改 N 次"）、mermaid 链路图。
