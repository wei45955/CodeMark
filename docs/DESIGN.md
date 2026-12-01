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
| 存储 | `.vscode/.codemark/groups/<group>.jsonl` | 一个分组一个文件：AI 只读目标分组，避免信息过载和幻觉；git 合并面也小 |
| 结构 | 双轴：group/tags（主题）+ parentId（链路） | 两条轴正交，扁平存储、树状渲染 |
| AI | 零 MCP；`skills.md` 契约 + 文件回读 | 不引入进程/端口/授权 |
| AGENTS.md | 不碰 | 只在 `.vscode` 内自治 |

## 3. 数据模型

`groups/<group-id>.jsonl` 每行一个对象（一个分组一个文件，加载时合并）：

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
    "scope": ["func handleSystemRequest", "switch ...", "case ..."],
    "ref": { "kind": "branch", "name": "feat/x" }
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

## 4.1 Git ref（可选）

- `anchor.ref` 只允许 `branch` / `commit`；不写则完全走工作区。
- `branch` 存名字，解析顺序：`refs/heads/<name>` → `refs/remotes/<remote>/<name>`（`origin` 优先）；读取不联网、不创建本地分支；`commit` 至少 6 位十六进制。
- 分组旁的 `⇣` 按当前分组（未选则全部）拉取：先 `git fetch` 更新远程跟踪；未 checkout 的本地分支用不带 `+` 的 refspec 做 FF，非快进报错且不影响其它分支；当前分支和远程独有分支不更新本地分支。
- 读取走 `git show <refs/heads/name|hash>:<repo-relative-path>`，**从不 checkout/switch**；即使当前分支已经是目标分支也不切。
- 从文件往上找最近的 `.git`（支持 worktree 的 `.git` 文件）确定仓库，`anchor.file` 仍是工作区相对路径。
- 按 `(repo, ref, path)` 缓存 10 秒；`validate` 调 `refreshRefs()` 清空。`resolveAll` 按来源分组，每个文件/ref 只起一次 git 进程。
- 失败时返回 `Resolution.error`（ref 不存在 / ref 下没有文件 / 锚点未命中），不静默回退当前分支。
- 只读视图用自建 `codemark-ref:` 内容提供器渲染，在这个视图里按 `Ctrl+Alt+K` 会自动把 ref 写进 `anchor.ref`。

### 检出模式

- 会话级内存状态，不写 config/settings；重启窗口回到只读。
- 开启后点开分支书签：当前分支已匹配 → 直接真实文件；否则先检查未保存文档和 `git status`，再 `git checkout`（远程独有分支用 `-b --track`），失败不回退。
- 首次切换某个仓库前记录原分支；关闭模式时用模态框询问「恢复原分支 / 保留当前分支」，恢复同样走安全检查。
- Commit ref 永远只读，避免 detached HEAD。
- `bookmarksForDocument` 改为异步：普通文件会额外匹配“当前分支”的 ref 书签，检出后 CodeLens/装饰不会消失。

## 5. 结构与链路

- 手工：面板里编辑 `parentId`、`order`；删除父节点会连带子树（进回收站）。
- 半自动：**追踪调用链**。从当前行的调用出发，用 `executeDefinitionProvider` / `executeImplementationProvider` 逐跳解析；每跳用 QuickPick 让用户选继续追哪个调用，避免瞎猜。
- 作用域：`describeScope` 用 DocumentSymbol 取所在符号，再按缩进向上补 Go 的 `switch` / `case`。
- `Ctrl+Alt+]` / `[` 在**当前链路**里前后走，不是全项目书签顺序。

## 6. 撤销与回收站

`history/index.json`：

```json
{ "cursor": 3, "entries": [{ "snap": "state-xxx.json", "ts": "...", "action": "添加书签「X」" }] }
```

- `history/index.json` 里的 `entries` 是**整组分组文件的状态快照**，每个快照是 `{files: {文件名: 内容}}`；`cursor` 指向当前状态。
- 每次提交：截断 cursor 之后的分支 → 写新快照 → 只写内容变了的 `groups/*.jsonl`、删掉空了的分组文件 → 刷新 `outline.md` 和 `outline/<group>.md`。
- 撤销 = cursor-1 并回滚整张文件表（多写的删掉、少写的补回）；重做同理。上限 `codemark.historyLimit`（默认 50）。
- 删除另外写 `trash.jsonl`（`{deletedAt, bookmark}`），`恢复已删除的书签` 可挑回。
- 注意：只有经过扩展的改动才进 history；AI 直接改文件只触发热加载，不进撤销栈。
- 旧版单文件快照会在启动时自动转成 `{files: ...}` 的新格式并改写索引，撤销链保留；旧快照文件不删，留作备查。

## 7. AI 闭环

```
skills.md + config.json ──读──▶ AI ──追加──▶ groups/<group>.jsonl ──watch──▶ 扩展合并
        ▲                                      │
        └── outline/<group>.md（只读目标分组）   └──▶ .report.json（校验结果，供自纠）
```

- 一个分组一个文件。AI 只读 `groups/<target>.jsonl` 和 `outline/<target>.md`，不被其它分组干扰；这是防幻觉的主要手段。
- `skills.md`：格式、硬性规则（只追加、1-based 行号、逐字复制原文、group 与文件名一致）、字段表、链路写法。
- `outline.md` 只是索引（分组 + 条目数 + 链接），细节在 `outline/<group>.md`。
- `.report.json`：未命中清单 + 建议，条目里带 `group`，AI 知道该改哪个文件。
- 两条写入路径：直接改文件（热加载）、粘贴导入（`codemark.importText`，带坏行/重复 id 处理）。
- AI 只写人类可读字段，指纹/偏移由扩展现算——避免 AI 算哈希算错还静默。

### skills.md 的升级检测

`skills.md` 顶部有一行 `<!-- codemark-skills:<内容哈希> -->`，不维护版本号：

- 扩展启动时用当前模板重新算哈希，与文件里的标记比对。
- 一致 → 最新。
- 不一致但文件正文哈希 == 标记 → 是旧版生成的、没人改过，静默覆盖。
- 不一致且正文哈希 != 标记 → 用户手改过，弹窗询问；选更新会先备份成 `skills.md.bak`。

这保证插件升级后旧契约不会一直误导 AI，同时不粗暴覆盖用户的自定义。

## 8. 代码里的标题与面板选中

- 默认 `labelStyle=above`：用 **CodeLens** 在书签行上方单独占一行渲染标题。CodeLens 是 VS Code 里唯一能"独占一行"的组件；它的 tooltip 由 VS Code 控制、延迟高，所以详情不依赖 hover。
- 标题自解释：分组色圆点（CodeLens 不支持单条着色）+ 分组 + 标题 + 摘要；摘要按**显示宽度**截断（中文 2 列），总宽由 `lensSummaryWidth` 控制，默认 80。
- 点击标题 → `codemark.focusEntry`：编辑器定位（保留焦点）、侧边栏聚焦、条目高亮并**展开**详情。
- 面板里点条目 = 展开/收起；展开时发 `reveal` 并带 `preserveFocus`，编辑器滚动但侧栏保持焦点。
- 展开用 `Set<id>`：双击只增删当前条目，不影响其它已展开条目；hover 不触发展开。顶部按钮按"当前是否有展开项"切换全部展开/全部收起。展开区 13px/1.65，显示完整 title/summary/detail/路径/状态/标签/ref。
- 书签行加分组色底纹和左侧 2px 色条（`highlightLine`），解决 CodeLens 文字偏灰的问题。
- 面板列表是独立滚动容器；CodeLens 聚焦时按 `scrollTop` 精确滚动并重试两次，避免侧栏刚打开时布局未就绪导致停在上方。
- 条目右键菜单：标记已读/未读/在读、展开、编辑、删除；`已读`/`在读` 另有文字徽标。
- 条目本体不设置原生 `title`；漂移、AI、ref、路径、错误这些徽标各自有局部 tooltip，不会再出现整行双 hover。
- 行级 hover 始终保留（普通编辑器 hover），显示完整详情。
- 面板维护 `activeId`：点击条目、点 CodeLens、`codemark.reveal`、光标落到书签行都会更新；webview 高亮并滚到可见区域，同时自动展开所在分组。
- `Resolver.resolveAll` 按文件 / (ref, 文件) 分组读取，避免每条书签一次远程 stat；ref 内容另有 10 秒缓存。

## 9. 已知限制 / 下一步

- 跨分支书签要求本机有 `git`；子模块/worktree 按最近的 `.git` 识别。
- ref 内容缓存 10 秒，`validate` 会清空；分支新提交要再跑一次校验才会刷新面板。
- 分支/Commit 的只读视图不能编辑保存；改锚点用面板的"重新锚定"。
- 多根工作区未支持（只取第一个 folder）。
- group id 建议用 ASCII；非 ASCII 会被替换成短横线，多个中文分组可能落到同一个 `group.jsonl`（条目仍按 `group` 字段区分，但文件不再隔离）。
- 旧版单文件 `bookmarks.jsonl` 只做一次性迁移，迁移前的内容会留底到 `history/legacy-bookmarks-*.jsonl`。
- 追踪调用链依赖语言服务；Go interface 方法可能停在声明而非实现。
- 行内标签用 `after` decoration，不进入文本，不可被光标选中；默认已改为 CodeLens，`inline` 模式仅作备选。
- 回收站与 history 不会自动清理（history 快照会按上限删）。
- 下一步候选：拖拽排序、按 tag 的保存视图、git 过期提醒（"这条所在文件已改 N 次"）、mermaid 链路图。
