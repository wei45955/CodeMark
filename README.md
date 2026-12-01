# CodeMark

读代码用的**结构化书签**。和 Bookmarks 的区别：书签不是一条条铺平的，而是能长成树；标签直接显示在行尾；行号变了会自己找回来；笔记存在仓库里，AI 也能按约定写。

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
- `codemark.storageDir`：默认 `.vscode/.codemark`
- `codemark.historyLimit`：默认 50 个快照
- `codemark.traceDepth`：默认最多追 6 跳

> `above` 依赖编辑器开启 `editor.codeLens`（默认开启）。如果关掉了，CodeMark 会自动退回行尾标签，不会什么都不显示。

## 已知限制

- 只在第一个工作区文件夹下工作（多根工作区暂未支持）。
- 追踪调用链依赖语言服务（Go 用 gopls）；拿不到定义时退化为单跳。
- `.vscode/` 可能被仓库 gitignore；需要跨机器同步时自行决定是否提交。

## 开发

```bash
npm install
npm run compile
npm test          # 纯逻辑单测 + mock vscode 的集成测试
npm run package   # 打 vsix
```
