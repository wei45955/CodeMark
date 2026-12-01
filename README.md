# CodeMark

读代码用的**结构化书签**。和 Bookmarks 的区别：书签不是一条条铺平的，而是能长成树；标题显示在代码行上方；行号变了会自己找回来；能绑定分支/Commit 校验；笔记存在仓库里，AI 也能按约定写。

## 为什么不用 Bookmarks

| 痛点 | CodeMark 的做法 |
|---|---|
| 书签是铺平的，表达不了「action 入口 → handler → 最终操作」 | 书签有 `parentId`，面板里渲染成树；`Ctrl+Alt+]` / `[` 在链路里前后走 |
| 行号旁边有标记，但看不见 label | 在书签行**上方单独占一行**显示标题（CodeLens），长行也不会看丢；面板里当前条目会一直高亮 |
| 文件名 + 行号，代码一动就失联 | 锚点存「行号 + 原文 + 上下文」，四层解析，漂移自动跟随，找不到就标红 |
| 删了就没了 | 每次改动前自动快照，可撤销/重做；删除进回收站，可找回 |
| 分类只能靠文件夹 | 分组（主题）+ 标签（自由）+ 状态（未读/在读/已读） |
| 笔记只在自己脑子里 | 存在 `.vscode/.codemark/`，跟着工作区走；AI 可直接追加 JSONL |

## 安装

```bash
code --install-extension codemark-0.1.0.vsix
```

或在 VS Code 扩展面板右上角 `...` → **从 VSIX 安装**。走 SSH Remote 时，扩展要装在**远端**（笔记和代码在远端），命令为：

```bash
code --remote ssh-remote+<host> --install-extension codemark-0.1.0.vsix
```

## 快速开始

1. 光标放到关键行，按 `Ctrl+Alt+K`（Mac：`Cmd+Alt+K`）→ 输入标题 → 回车。
2. 左侧活动栏点 CodeMark 图标打开面板。
3. 想串链路：把光标放到调用那一行，运行 **CodeMark: 追踪调用链**，按提示一跳一跳追，最后自动建树。

## 跨分支 / Commit 书签

书签可以绑定到某个分支或 commit，校验时直接读 git 对象，**不 checkout、不切分支、不改工作区**：

```bash
# 光标放在要标记的文件里，运行：
CodeMark: 在分支/Commit 中打开当前文件
```

选一个本地/远程跟踪分支或输入 6 位以上 commit，会打开一个只读视图；在只读视图里按 `Ctrl+Alt+K` 记书签，`anchor.ref` 会自动写进去。也可以直接编辑已有书签，在"绑定"里选分支/Commit。

```json
"anchor": {
  "file": "agentrun/sandstorm/sandhub/internal/api/handlers/event.go",
  "line": 20,
  "text": "func (h *APIHandler) handleDescribeEventCenterEvents(c *gin.Context) {",
  "ref": { "kind": "branch", "name": "feat/workbuddy-qos-v2" }
}
```

- `branch` 每次"校验锚点"重新解析到最新 tip，不用改 JSONL。
- 读取顺序：**本地分支 → 远程跟踪分支（如 `origin/feat-x`）**。本地没有就找远程跟踪，不联网、不创建本地分支、不动工作区。
- `commit` 必须是至少 6 位十六进制。
- ref 不存在、该 ref 下没有这个文件、锚点没命中，都会在面板和 `.report.json` 里明确报错，不会回退到当前分支。
- 读取结果按 `(仓库, ref, 文件)` 分组并缓存 10 秒；同一文件只起一次 git 进程。
- 分组筛选器旁边的 `⇣` 按钮按**当前分组**（未选分组则全部）拉取涉及的分支：
  - 先更新远程跟踪分支；
  - 已存在且未 checkout 的本地分支只做 **FF**，不能快进就报错，其它分支继续；
  - 当前已 checkout 的分支不后台更新，提示你手动 `git pull --ff-only`；
  - 远程独有分支只更新远程跟踪，不创建本地分支。

### 检出模式（默认关闭，不持久化）

默认所有 ref 书签都用 `git show` 只读打开。侧边栏顶部有「检出模式」勾选框，勾上后：

- 点开分支书签会 **checkout 到该分支**（只影响书签所在仓库），然后打开真实文件，跳定义/找引用都可用。
- 工作区有未提交改动、有未保存文件、或分支被其它 worktree 占用时，直接报错，不 checkout、不回退只读。
- 远程独有分支会创建本地跟踪分支。
- Commit 书签仍保持只读，不会把仓库切成 detached HEAD。
- 该模式只在当前窗口会话有效，重启窗口自动回到默认只读。
- 取消勾选时，如果 CodeMark 切过分支，会弹框让你选择「恢复原分支」或「保留当前分支」；恢复失败会明确报错。
- 如果当前分支已经就是书签绑定的分支，即使没开检出模式，也会直接打开真实文件。

## 行上标题与详情

- 代码行上方显示一行标题：分组色圆点 + 分组 + 书签标题 + 摘要，摘要按**显示宽度**截断（中文按 2 列），超出加 `…`。
- 点击标题 → 侧边栏聚焦、选中并展开详情，不走 CodeLens 那个慢 hover。
- 面板里**单击条目 = 跳转到对应代码行**；**双击条目 = 展开/收起详情**。
- 展开只由双击触发，不会因为鼠标划过而自动打开；多条可以同时展开，互不影响。
- 双击已展开条目只收起自己；顶部 `⌄/⌃` 按钮可一键展开全部或收起全部。
- 展开区字号 13px、行高 1.65，完整显示标题、摘要、detail、路径、状态、标签和 ref。
- 书签行有分组色底纹和左侧色条（`codemark.highlightLine`）。

## 状态与漂移标记

- 条目上右键：**标记已读 / 标记未读 / 标记在读**、展开详情、编辑、删除。
- `已读` / `在读` 有文字徽标，颜色区分；未读不显示徽标。
- `AI` 徽标表示这条来自 AI 写入。
- `+N` / `-N` 是**行号漂移**：正数表示锚点往下移了 N 行，负数表示往上移了 N 行；`?` 表示模糊命中。`校验` 会把可自愈的漂移回写到 JSONL，详情里会写"原行号"。
- 点击标题跳转时，侧边栏会滚动到对应条目，不会停在列表顶部。

## 存储

```
.vscode/.codemark/
├── groups/
│   ├── data-plane.jsonl      一个分组一个文件
│   ├── troubleshooting.jsonl
│   └── inbox.jsonl
├── config.json               分组、标签词表
├── skills.md                 给 AI 的写入契约（顶部有内容指纹）
├── outline/
│   ├── data-plane.md         每个分组一份树状目录
│   └── troubleshooting.md
├── outline.md                生成物：分组索引（每次改动自动刷新）
├── .report.json              生成物：锚点校验结果
├── trash.jsonl               回收站
└── history/                  改动快照（撤销/重做）
```

`groups/<group>.jsonl` 一行一个书签。**一个分组一个文件**，AI 改哪个分组就只读/写哪个文件，不会被其它分组的上下文淹没；插件在内存里合并成一张树。

`groups/data-plane.jsonl` 一行示例：

```json
{"v":1,"id":"bm-event-entry","group":"data-plane","tags":["入口"],"label":"Action 总分发","summary":"所有云 API action 的入口","status":"todo","role":"entry","parentId":null,"order":1,"anchor":{"file":"sandhub/internal/api/handlers/api.go","line":1009,"text":"case \"DescribeEventCenterEvents\":","before":["// 根据Action分发请求","switch systemRequest.Action {"],"after":["h.handleDescribeEventCenterEvents(c)"],"symbol":"handleSystemRequest","scope":["func handleSystemRequest","switch systemRequest.Action","case DescribeEventCenterEvents"]},"source":"human","createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z"}
```

旧版单文件 `bookmarks.jsonl` 会在启动时自动拆到 `groups/`，原文件移到 `history/` 留底。

## AI 协作（不需要 MCP）

1. 面板取一次 **CodeMark: 复制 AI 提示词**，或让它先读 `.vscode/.codemark/skills.md`。
2. `skills.md` 要求 AI **只读目标分组的两个文件**：`groups/<group>.jsonl` 和 `outline/<group>.md`，不要看别的分组。
3. AI 追加写目标分组文件，扩展 300ms 内热加载、合并到面板。
4. 运行 **CodeMark: 校验锚点**，未命中的写进 `.report.json`，让 AI 读这个文件自纠。

AI 只负责它擅长的字段：相对路径、行号、**该行原文**、上下文。指纹和偏移由扩展算，避免 AI 算错还静默。

`skills.md` 顶部埋了内容指纹：插件升级后启动时会自动比对。旧契约没人改过就静默更新；你手动改过则会先询问，并备份成 `skills.md.bak`。

## 命令

| 命令 | 说明 |
|---|---|
| CodeMark: 添加书签 | 当前行记一条（`Ctrl+Alt+K`） |
| CodeMark: 添加为子节点 | 挂到已有书签下 |
| CodeMark: 追踪调用链 | 沿定义/实现逐跳建树 |
| CodeMark: 在分支/Commit 中打开当前文件 | 只读打开指定 ref 的内容，不切分支 |
| CodeMark: 拉取涉及的远程分支 | 按当前分组更新远程跟踪；未 checkout 的本地分支只做 FF |
| CodeMark: 校准锚点 | 解析所有书签，生成 `.report.json`，自动跟随漂移 |
| CodeMark: 把最近的书签重新锚定到当前行 | 内容改得太多时手动重挂 |
| CodeMark: 导出 outline | 生成分组索引 + 每个分组一份树状目录 |
| CodeMark: 复制 AI 提示词 | 带 schema + 已有条目的完整 prompt |
| CodeMark: 从剪贴板导入 | 粘贴 AI 输出的 JSONL / JSON 数组 |
| CodeMark: 撤销 / 重做 | 基于 history 快照 |
| CodeMark: 恢复已删除的书签 | 从 trash.jsonl 找回 |
| CodeMark: 跳到链路下一步 / 上一步 | `Ctrl+Alt+]` / `Ctrl+Alt+[` |

## 设置

- `codemark.labelStyle`：`above`（默认，行上方一行标题）/ `inline`（行尾灰字）/ `both` / `off`
- `codemark.lensSummaryWidth`：行上标题的总显示宽度，默认 80（中文按 2 列）
- `codemark.highlightLine`：书签行底纹 + 左侧色条，默认开
- `codemark.storageDir`：默认 `.vscode/.codemark`
- `codemark.historyLimit`：默认 50 个快照
- `codemark.traceDepth`：默认最多追 6 跳

> `above` 依赖编辑器开启 `editor.codeLens`（默认开启）。如果关掉了，CodeMark 会自动退回行尾标签，不会什么都不显示。

## 已知限制

- 只在第一个工作区文件夹下工作（多根工作区暂未支持）。
- 追踪调用链依赖语言服务（Go 用 gopls）；拿不到定义时退化为单跳。
- `.vscode/` 可能被仓库 gitignore；需要跨机器同步时自行决定是否提交。
- 跨分支书签要求本机有 `git` 命令；子模块/worktree 按最近的 `.git` 识别。
- ref 内容缓存 10 秒；分支有新提交后运行一次 **CodeMark: 校验锚点** 即可强制刷新。
- 分支/Commit 的只读视图是内容提供器文档，不能编辑保存；要改锚点请用面板的"重新锚定"。

## 开发

```bash
npm install
npm run compile
npm test          # 纯逻辑单测 + mock vscode 的集成测试
npm run package   # 打 vsix
```
