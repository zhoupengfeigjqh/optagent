# 特性规格：对话运行时 · 工具调用记录（002）

- **特性标识**：`002-conversation-runtime`
- **状态**：已实现（2026-09-23）；**2026-11-07 增量**：`POST /api/threads/{id}/messages` 新增可选请求字段
  `skill`（用户显式选中的 `/技能名`，见 `TR-64`），历史 user 行随之新增可选 `skill`
- **影响范围**：`agent-backend`、`frontend`
- **上游依据**：本文件替代此前代码注释中引用但**在仓库中缺失**的 "spec 002"；
  原引用点（`FR-001`/`FR-002`/`FR-006`/`FR-009`、`V-04`/`V-05`）的语义修订见 §7

---

## 1. 背景与问题

| # | 现象 | 根因 |
|---|---|---|
| P1 | 刷新页面后，之前的工具调用记录彻底消失 | 工具事件只经 SSE 实时推送，从不落盘 |
| P2 | 下一轮对话中模型"不记得"上一轮工具返回了什么 | 请求无状态，且结果从未持久化 |
| P3 | 会话切换后中栏为空态，需手动点选历史 | `activeThreadId` 仅存内存 |

其中 P2 是**既有行为**（工具结果此前被明确丢弃），P1/P3 是本次一并解决的问题。

## 2. 目标与非目标

**目标**

- G1 刷新页面后，历史消息能展示当时的工具调用记录（名称/状态/耗时/体积/结果）
- G2 下一轮对话中模型能"看到"上一轮工具输出：短结果按预算回灌原文，长结果按需自取
- G3 上下文增量有界且可配置，不因工具结果体积膨胀
- G4 多用户、多会话严格隔离

**非目标**

- 不改变"平台 → 运行环境"的单向数据流边界（宪章与 `001` 规格既定）
- 不引入外部对象存储、向量检索、跨会话检索
- 不引入原生 `tool` role 消息流（保持 user/assistant 扁平结构）
- 不把工具**入参原文**落盘或下发
- **思考内容仍不落历史**（`V-04` 不变）

## 3. 术语

| 术语 | 含义 |
|---|---|
| **记录** | `tool-events.jsonl` 中的一行事件（元数据 + 可选内联结果） |
| **内联结果** | 记录行里的 `inline_content`：≤ 阈值的完整正文，或超阈值后的前 32 KB 截断版（末尾带截断说明） |
| **外置结果** | 超阈值且**留有副本**的结果（外部来源）：全文存于临时空间，记录行另记 `artifact_size` + `summary` |
| **回灌** | 组 prompt 时把 `inline_content` 投影进 messages（**不落盘**；工具结果不进系统提示词） |
| **视图链接** | 产出正文里**字段名**为 `viewUrl`（或 `filePath`）的字符串值：服务给出的"可跳转页面地址"（`TR-40`） |
| **归一化** | 把 `viewUrl` 值转成可点地址：已带 `http(s)://` 前缀则**原样**，根相对路径（单个 `/`）则补**当前页面入口**（`TR-41`） |
| **视图入口** | 由**工具结果正文**里的 `viewUrl` / `filePath` 抽出的 sidecar 字段（`view_links` = `{ url, name?, kind? }[]`；`kind:'file'` 表示空间相对路径，缺省 `'url'`），随工具记录落盘与下发，在**回答正文之后**渲染为可点入口（`TR-44`~`TR-48`） |
| **视图链接名称** | 与 `viewUrl`（或 `filePath`，此时用 `filePathName`）**同层**的可选字段 `viewUrlName`：服务给的展示名；缺失时界面显示地址（`TR-46`） |

## 4. 功能需求

### 4.1 记录与存储

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-01** | 每次工具调用在 `threads/{thread_id}/tool-events.jsonl` 追加事件行：开始记 `running`、结束记终态，读取时按 `call_id` 合并（后者覆盖前者） | 一次调用后有 2 行且合并为 1 条记录 |
| **TR-02** | 记录行含 `call_id` / `message_id` / `name` / `status` / `started_at`，终态行含 `duration_ms` / `size` | 字段类型校验通过；`message_id` 等于该轮 assistant 消息 id |
| **TR-03** | `message_id` 在 **run 启动时**生成（而非收尾时），供工具事件归属 | 工具记录与 `done` 事件的 `message_id` 一致 |
| **TR-04** | 结果 ≤ **内联阈值**（`TOOL_INLINE_MAX_BYTES`，当前 32 KB）：原文内联 `inline_content`。**超阈值时任何来源都只内联前 32 KB**（`truncated: true`），末尾附截断说明，说明的**去向分两种**：① **内置工具**不落副本（结果可用原工具按更小范围/offset 重取），说明写「完整内容未保存，要查看更多请重新调用该工具」；② **MCP 等外部来源**正文外置为 `临时空间/{thread_id}_toolresult_{call_id}.txt`，说明写出该路径（「完整正文在 …，可用 read_file 读取」），记录行另记 `artifact_size` + `summary`（外部结果可能无法复现，必须留存） | 三条分支单测：≤ 阈值原文；内置工具超阈值时临时空间**无文件**、`artifact_size` 缺席、说明不含路径；外部来源时 `inline_content` 只含前 32 KB 且说明含副本路径，副本可全量读回 |
| **TR-05** | **外部来源**单条外置副本落盘上限 **2 MB**，超限截断；内置工具不落盘，不受此上限约束。`size` 恒为**原始结果**字节数，`size > artifact_size` 即副本被上限截断（不另设布尔字段） | 超限用例：`artifact_size` 恰为上限且 `size` 更大 |
| **TR-06** | 入参只落**短标量摘要**（`args_digest`）：单值 ≤120 字符，最多 8 键，数组/对象只留形状 | 长字符串被截断；嵌套结构显示为 `<数组 N 项>` / `<对象>` |
| **TR-07** | 结果为图片内容块时只落 `[图片 mime ~体积]` 占位，**绝不落 base64** | 图片块不增加记录行体积 |
| **TR-08** | 外置写入失败（或未装配外置能力）时退化为**截断内联**，不丢记录；说明改为「完整内容未保存」并 **MUST NOT** 给出不存在的路径，`summary` 随之不落（摘要只服务真实副本） | 单测覆盖；记录仍可读、无 `artifact_size`、说明不含 `临时空间/` |
| **TR-09** | 记录生命周期 = 会话；删除会话时随 `threads/{thread_id}/` 一并删除；外置正文另随临时空间 `{thread_id}_` 前缀清理与"30 天未访问"策略回收 | 删除后目录与文件均不存在 |
| **TR-10** | 追加经 per-thread Promise 链串行化；单行一次 append 保证原子性 | 并发追加后行数与内容正确 |
| **TR-11** | 坏行跳过并告警；整体损坏（无一条合法行）→ 备份后重建并告警 | 与 `history.jsonl` 同口径 |

### 4.2 展示（前端）

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-12** | `GET /api/threads/{id}` 的消息可附 `tool_calls`：元数据 + 内联结果 + 摘要，**不含外置正文** | 响应体积不随外置结果大小变化 |
| ~~**TR-13**~~ | **2026-11-08 作废**：`GET /api/threads/{id}/tool-calls/{call_id}` 端点已删除——卡片只展示记录里的 `inline_content`（`TR-15`），模型需要全文时按截断说明里的路径用 `read_file` 取（`TR-04`），没有任何消费方还需要后端代读副本。随之删除 `ToolEventStore.readArtifact()` 与 `ToolArtifactAccess.resolveVerified()` | 路由表无此路径；`readArtifact` / `resolveVerified` 零残留引用（`npm run lint` + `typecheck` 守护） |
| **TR-14** | 正文路径由 `{thread_id, call_id}` **重新推导**，不读记录行里的任何路径；读取前过 `FileAccess.resolveVerified` 白名单与符号链接校验 | 恶意 `call_id` 无法越权；跨用户访问被拒 |
| **TR-15** | 前端工具卡片：正文**只展示记录里的 `inline_content`**（≤阈值原文，或前 32 KB 截断版），展开即见、**不发起任何请求**。截断时正文下方占一行说明，按**有无副本**分叉：无 `artifact_size`（内置工具）「结果过大，仅保留了前一部分（完整内容未保存，可让助手重新读取）」；有 `artifact_size`（外部来源）「结果过大，仅显示前一部分（完整正文 X 存于临时空间，可让助手读取）」 | 组件测试覆盖两种来源（`ToolCallList.truncated.spec.ts`）+ 纯函数逐条（`utils/tool-result-hint.spec.ts`） |
| **TR-16** | 流式态与历史态**复用同一卡片组件**；`tool_call_end` 到达后保留卡片并标记终态，不再即时移除 | 卡片渲染与刷新后一致 |
| **TR-17** | `status === 'running'`（只有开始事件）渲染为"进行中/未完成"，不假装有内容 | 组件测试覆盖 |

### 4.3 上下文回灌（模型侧）

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-18** | 组 prompt 时按**预算**回灌 `inline_content`（含外部来源的截断版，两者同一路径）：从最近往前填，总量 **128 KB**（预算即单条上限，不另设单条阈值）；预算耗尽的降级为一行占位，**外置结果的占位 MUST 带副本路径**（`完整正文在 …，可用 read_file 读取`）——索引段已删除（2026-11-07），这是模型知道"能取回"的唯一来源 | 预算分配用例（3 档体积）+ 外置占位含路径 / 内置占位不含路径 |
| **TR-19** | 回灌内容**只拼进 messages**（对应轮次的 assistant 消息），不写回 `history.jsonl` | `history.jsonl` 内容与改动前一致 |
| **TR-21** | **工具结果正文永不整体自动注入**，也 **MUST NOT** 出现在 `systemExtra`（工具结果只进 messages，2026-11-07 起无索引段）；`running` 记录不参与回灌 | 大结果正文在 messages 中出现次数为 0；`systemExtra` 不含工具结果与截断说明 |
| **TR-22** | 投影为**确定性**（同历史 → 同结果），不破坏 prompt 前缀缓存。**唯一例外：`【当前时间】` 段**（见 TR-29，每轮现算）——其变化**只波及该段之后仍存在的段（`guidance`）**，且不改动其之前任何段的字节，"稳定前缀 + 末尾追加"的整体性质不变 | 同输入（固定时钟）两次组装字节一致；真实时钟下**除该段外**逐字节一致 |
| **TR-23** | 未装配 `toolEvents` 时（既有单元测试场景）不落盘、不回灌，行为与改动前完全一致 | 回归用例 |
| **TR-29** | 每轮 `systemExtra` MUST 注入 `【当前时间】` 段，格式 `YYYY-MM-DD HH:mm:ss（周X，UTC±HH:MM）`，**精确到秒**、按运行环境本地时区并**显式标注偏移**；位置固定在 **`guidance` 之前**（`guidance` 仍为最后一段，保持"本轮指令紧邻用户消息"）；MUST NOT 进 messages、MUST NOT 落盘、MUST NOT 进历史；时钟由调用方注入（纯函数层不读系统时钟） | 固定时钟用例断言格式与位置；`history.jsonl` 与用户气泡不含该段 |

### 4.4 降级与可观测（宪章原则九）

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-24** | 工具事件落盘失败 **MUST NOT** 阻断对话：记结构化告警，SSE 照常 | 集成用例：落盘异常时本轮回答正常完成 |
| **TR-25** | 外置正文清理/缺失 → 前端降级为"内容已过期"，元数据卡片仍在 | 组件测试 |
| **TR-26** | 刷新后自动恢复上次会话（URL `?thread=` 优先、`sessionStorage` 兜底）；目标会话已删除时**静默**回空态并清除痕迹 | 工具函数单测 + 手动走查 |
| **TR-27** | 会话切换同步地址栏用 `replaceState`（不产生浏览历史）；URL/存储不可用时静默降级 | 单测覆盖不可用分支 |
| **TR-28** | `done` / `error` 广播**前** MUST 等待工具记录落盘（含外置正文写入），保证前端收到终结事件后立即刷新即可读到完整卡片 | 集成用例：终结事件到达时文件已存在；连续多次运行无偶发失败 |

### 4.5 附：MCP 连接状态自愈（2026-09-23 补充）

**问题**：`streamable-http` 是无状态请求/响应，服务被停掉时**没有 `onClose` 可听**；
旧实现的"重试 5 次后停止"叠加 `agent-factory` 的
`if (!mcp.isAvailable(server)) continue`（该判断位于 `listTools` **之前**，而
`isAvailable` 在降级时已为 false）→ `listTools`/`callTool` 根本不会被调用 →
注释里承诺的"惰性补试兜底"**事实上永不执行**。结果是服务恢复后状态与工具**永久停在不可用**，
只能靠实例换代（空闲回收 / 重启 backend）恢复；若此时无流量，状态还会反向"假绿"。

**处置**（两条互补，均属**客户端侧**）：

| 编号 | 需求 | 参数 |
|---|---|---|
| **TR-29** | 退避表（5s/15s/30s/60s/60s）用尽后**不停止**，转入低频**保活重试**；恢复即经 `adoptClient` 自动接回——状态变绿，且下一轮工具自动齐全（`agent-factory` 每轮都会重新 `listTools`，故**无需实例换代**） | 120s |
| **TR-30** | 新增主动健康探测 `McpManager.probe()`：对**已连接**服务发探针，失败且属连接级错误即降级变红并推送（复用 `degradeOnTransportFailure`，协议类 `McpError` 不误判）；不可用的服务交给 TR-29，不重复探测 | 60s（`IntervalScheduler` 驱动） |
| **TR-31** | 探针优先 MCP `ping`（最轻）；遇 `-32601 Method not found` 记下该服务并回退 `listTools`（工具服务必然实现 `tools/list`） | — |

**明确不做**：**"重新拉起服务"不属于客户端职责**——HTTP 型 MCP 服务的拉起归编排层
（compose 的 `restart: unless-stopped` 已覆盖），客户端只负责"发现不可用 → 退避重连 → 恢复后接回"。
这与业界对 stdio 型（客户端是所有者的才负责重启）与 HTTP 型（编排层负责）的分工一致。

**实测验证（2026-09-23）**：

| 场景 | 结果 |
|---|---|
| 停止 ocr 容器 | 90s 内状态自动 `connected → failed`，日志 `mcp.probe.failed`；未停的 jev **无误判** |
| 启动 ocr 容器 | 约 60s 内自动 `failed → connected`（**无需重启 backend**） |
| 外部不可达服务（hd-algorithm） | 退避用尽后日志"转入保活重试（每 120s）"，持续低频重试 |

### 4.6 工具的折叠展示（2026-10-08 补充）

**问题**：一轮里连续调多个工具时，聊天区被工具卡片刷屏——气泡高度随每个工具到达而增长，
会把回答正文与阅读位置顶走；且"这一轮有工具失败了"没有任何汇总，翻一眼看不出来。

**处置**（**纯前端展示层**；接口、`tool_calls` 契约、SSE 事件**零变更**）：

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-32** | 计数常显：`本轮 N 次调用 · 报错 M 次`。口径为**次数**（同一工具调两次算 2 次）；`M` = `status === 'error'` 的次数，`running` 不计入。**报错数 MUST 在折叠态可见**——只要有失败，不展开就能看出来 | 组件测试：失败项不是"最新一条"时，折叠态仍显示 `报错 1 次` |
| **TR-33** | **只有终态（`success` / `error`）的调用可展开**看结果；`running` 不可展开，且**不出现"展开"字样**（避免"点开却是空的"）。`running` 徽标**按语境分流**：流式进行中 → `进行中`；非流式（中断/失败轮、历史里只有开始行的记录）→ `未完成`（宪章原则九：MUST NOT 假装正常）。语境由 `live` 显式传入，**MUST NOT** 用"有无结果正文"之类的间接信号推断 | 组件测试各覆盖一次；`live` 由 `MessageBubble` 从 `streaming.phase` 传入 |
| **TR-34** | 一轮内 **≥2 次**调用时折叠为**一行摘要**：左侧只读显示最新一次调用（`最新` + 名称 + 状态 + 耗时），右侧为明细开关；**整行是一个按钮**（原生 `<button>` + `aria-expanded` + `aria-controls`），点击开合明细。明细区 MUST 是摘要行的**兄弟节点**（MUST NOT 嵌进按钮内） | 组件测试：折叠态明细区不存在；点击后出现 |
| **TR-35** | 明细区列出**本轮全部**调用，**时间正序（最早在上）**，每条仍可展开自己的结果。**只有 1 次**调用时**不设折叠层**——该卡片即全部，保持"一次点击看结果"（否则单工具从 1 次点击退化为 2 次） | 组件测试：单条行为与改版前一致 |
| **TR-36** | **查看态跨"流式 → 历史"交接保持**：明细是否展开、各条结果是否展开与是否按原始 JSON 展示。理由：流式气泡的合成消息 `id` 为空串、列表按 `key=message.id` 渲染，交接时组件重建，组件内状态必丢——表现为"刚展开的明细与正文在回答结束瞬间自己收回去"。故查看态提升为**页面级、按 `call_id` 记忆**；**不持久化**（刷新即回到收起态），切换会话不清空（键唯一，不会串味） | 组件测试：展开 → 卸载 → 同数据重新挂载 → 仍展开且正文仍可见 |

### 4.7 产出正文的视图链接（2026-10-10 补充）

**问题**：异步产出（R11）的正文里，服务会带一个 `viewUrl` 字段，值是**已经生成好的跳转地址，但常常缺 `http://host:port` 前缀**（只有路径）。缺前缀时它只是一串**死文本**——用户看得见、点不动；而"这个字段能不能点"不该由服务是否记得拼前缀决定。

**处置**（**纯前端展示层**；端点、SSE、`viewUrl` 的落盘口径**零变更**）：

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-40** | 结构化视图（`ProducedJsonView`）渲染标量时，若其**字段名**为 `viewUrl`（大小写不敏感）且值是**字符串**，则渲染为**链接**（链接文本 = 值本身），保留 `href`（可复制、可中键新标签）+ `target="_blank"` + `rel="noopener noreferrer"`。**任意层级生效**（对象行、嵌套对象、对象数组表格单元格）。判定**只按字段名**，MUST NOT 按"值像不像 URL"判定（否则正文里任何形如 `/api/…` 的普通字段都会被误链接化）。**点击口径（2026-10-20 修订）**：普通左键点击 MUST **不直接导航**，而是派发 `open-view`（载荷 `ViewLinkTarget`，`kind:'url'`），由装配层交给 `usePreview.openView()` 分流——**同源 → 右侧面板 iframe（含需下载 → 面板下载入口）、异源 / 预检失败 → 新标签页**；带修饰键（Ctrl/Cmd/Shift/Alt）或非左键 MUST 保持浏览器原生行为。该分支 MUST 只在**接了 `open-view` 的装配处**使用（当前：铃铛正文、工具卡片），组件不自行判定有无监听方 | 组件测试：对象行 / 嵌套 / 表格单元格各 1 例；非 `viewUrl` 字段不链接化 1 例；点击派发 `open-view` 且**不导航** 1 例；修饰键点击不拦截 1 例 |
| **TR-41** | 值**归一化**（唯一实现：`frontend/src/utils/view-link.ts`）：① 以 `http://` / `https://` 开头（大小写不敏感）→ **原样**使用，MUST NOT 二次拼接；② 以**单个 `/`** 开头 → 拼**当前页面入口**（`window.location.origin`）；③ 其余形态（协议相对 `//host/…`、无前导 `/`、其它 scheme、空串、含控制字符或反斜杠）→ 返回 `null`，由调用方**按普通文本**渲染 | 四类各 1 例；两条不变式断言：**① 已带前缀的值不被拼接**、**② 拼出的 host 恰为注入的 origin** |
| **TR-42** | 归一化逻辑 MUST **只有一处实现**（`view-link.ts`）；`origin` 可注入（默认 `window.location.origin`），使单测不依赖真实 `location`；链接地址走 `computed`（宪章原则五：渲染路径不重复计算） | 单测注入固定 origin 断言；组件测试断言 `href` 不含硬编码主机 |
| **TR-43** | **零变化与不引入新失败**：正文非 JSON / 无 `viewUrl` / 值非法 / 结构被既有上限截断（行 10、列 50、深度 8、正文 >256K 字符不解析）时，渲染结果 MUST 与改动前**一致**，且 MUST NOT 抛异常 | 回归用例（DOM 一致性）+ 非法值用例 |

**2026-10-20 点击口径修订**（实测反馈：铃铛正文与工具卡片展开后的 `viewUrl`，同源也整页跳走）：

- **根因**：`TR-40` 原先只规定了"渲染成 `target="_blank"` 的锚点"，点击方式由浏览器默认导航决定；而"同源 → 右侧面板"的分流只存在于入口行（`TR-47` → `usePreview.openView`）这一条链上。结构化视图与入口行因此是两套点击语义。
- **统一**：结构化视图的链接改为**派发 `open-view`**（与 `TR-47` 同一份 `ViewLinkTarget` 契约、同一个 `openView` 落点），`href` / `target` 保留给复制链接与中键新标签；带修饰键的点击仍交给浏览器。
- **接线**：铃铛（`ProducedBell`）收到后 MUST **先关闭自身模态框再开面板**——`<dialog>.showModal()` 处于 top layer，不关则右侧面板被盖住，表现为"点了没反应"；工具卡片经 `ToolCallList` → `MessageBubble` → `MessageList` → `ChatPanel` 透传（与入口行同一出口）。
- **保留的边界**：「按原始 JSON 查看」模式是 `<pre>`，其中 `viewUrl` 仍为纯文本（不链接化）；铃铛**列表行**仍不给入口（那是 sidecar 的事，见 §4.8「明确不做」）。

**明确不做**（本次）：

- **不新增接口字段、不改 `api/types.ts`、不改后端**：值本就在正文里，由展示层解析（平台仍"原样存、原样读"，契约 §10.3 不变）；
- **不做正文 >256K 字符时的定向提取**：与既有"结构化展示"同一判据（`parseProducedContent` 不解析此类正文），该类产出回落原始文本、不产生链接——登记为**已知限制**（见 [plan.md](./plan.md) §3）；
- **不在铃铛列表行上给入口**：需要后端把 `viewUrl` 由正文提升为 sidecar 字段并由列表下发（两侧同改），不在本次范围；
- **同步侧（工具结果的对话内入口）不做**：值将经过模型转写，需要提示词约定与标记解析，另立增量。

> **2026-10-10 更新**：以上第 1、3、4 条已被 **§4.8** 取代——同步工具结果侧改为**由运行时抽成 sidecar（`view_links`）下发**，且**不采用"模型转写"方案**；异步产出链路（铃铛）的"正文内解析"语义**不变**。修订对照见 §7.3。

**关于宪章原则九的判定**（登记）：值形态不匹配时**按普通文本渲染、不额外提示**，**不构成"假装正常"**——界面展示的是正文原文（信息完整、未被隐藏或替换），平台从未向用户承诺该字段一定可跳转；这属"形态不匹配"而非"降级"。本改动也**不引入静默吞错**：`resolveViewUrl()` 返回 `null` 表达"不是可识别的链接形态"，不是异常。完整论证见 [plan.md](./plan.md) §3。

### 4.8 同步侧视图入口（2026-10-10 补充）

**问题**：`viewUrl`（`TR-40`）不只出现在异步产出（R11）的正文里，**同步工具结果**里同样有——例如解析数据源后返回的表格预览页地址。但 §4.7 的处置在这条链路上够不着，三个原因：

1. **可见性**：值在工具卡片的结果正文里，用户要先展开卡片才知道"有没有能点开的地址"；
2. **拿不到**：结果超过内联阈值会被**外置**（`TR-04`，仅 MCP 等外部来源），`tool_calls` 里只有 `artifact_size` + `summary`，前端**根本没有那段值**；
3. **不可靠**：让模型在回答里把地址转写一遍，既可能抄错，也与记录**没有绑定**（模型可以不写、可以改写）。

**处置**（**两侧同改**）：运行时把结果里的 `viewUrl` **抬成 sidecar 字段**（`view_links`）随工具记录落盘、随 `tool_calls` 下发，前端在**回答正文之后**渲染成入口行。归一化仍只在前端（`TR-42` 的"唯一实现"不变，后端**不拼前缀**）。

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-44** | **抽取**（后端，唯一实现 `agent-backend/src/domain/view-links.ts`）：只做"搬运"——把结果文本里**字段名**为 `viewUrl`（大小写不敏感）的**字符串**值与**同层**的 `viewUrlName` 一起收起；**2026-10-15 扩展**：`filePath` / 同层 `filePathName`（**本地文件空间相对路径**）按同一规则收起、条目带 `kind:'file'`（外部地址缺省 `'url'`），相对路径转 `/api/files/preview?…` 仍由前端唯一负责。**不改写值、不拼前缀、不补名称**。判据与顺序固定：① 文本长于 256K 字符 / 非 JSON / 不是对象或数组 → 不抽取；② 深度 ≤8 递归，任意层级（对象、嵌套、对象数组）生效；③ **形态卫生**：值 trim 后非空、≤2048 字符、无控制字符与反斜杠；名称同规则但**超长/脏只丢名字、保留地址**；④ **按地址原值去重**（首次出现者胜），同地址重复出现时名称取**首个非空值**；⑤ 条数上限 50（防病态，不是展示上限）。**不做 scheme 合法性判定**——那是前端 `resolveViewUrl()` 的唯一职责，后端再判一遍就是第二个漂移点 | 单测 21 例：结构/层级、名称配对（同层才配对、跨层配不上视同没给）、两类脏值丢弃差异、去重与名称补齐、三条上限、全失败路径均返回 `undefined` |
| **TR-45** | **落盘与下发**：抽取结果写入 `tool-events.jsonl` 的 `view_links`（`TR-02` 的同一行口径），并经 `GET /api/threads/{id}` 的 `tool_calls[].view_links` 随详情下发。**MUST 与结果正文分离**：① sidecar **不进**上下文回灌预算（不挤占 `TOOL_REPLAY_BUDGET_BYTES`，`TR-18`）；② 正文**外置时入口照样可用**（值已在记录行里，前端不必先拉外置正文）；③ 流式事件（`tool_call` / `tool_call_end`）**仍不外发结果**，故 entry 只在终态后的详情里出现。前端取该条消息**全部**工具调用的**并集**（`collectToolViewLinks`），再归一化、**按 `href` 去重**（跨工具重复也只留一项，归一化必须用浏览器 `origin`，后端做不到） | 单测 5 例（`tests/unit/tool-events.spec.ts`）：`view_links` 成对落盘、**正文外置时 sidecar 仍在**（`content` 缺席而 `viewLinks` 有值）、无链接不写字段、混入非法项只留合法项、全非法整段丢弃；前端单测覆盖并集与跨工具去重。**不进回灌预算**是结构性保证（`tool-context.ts` 不读 `viewLinks`），无独立用例 |
| **TR-46** | **显示文本与提示**（`frontend/src/utils/view-link.ts`）：有 `name` 用名称，**没有则显示地址**（长度上限 32 字符、**中段**省略——尾部目录段与文件名才是辨识度所在，尾部省略恰好会吃掉它）；`title` = `名称 — 完整地址`，无名称时即完整地址（地址永远可核对）。**MUST NOT 推断名称**（不拿同层业务字段、不从 URL 末段取名）、**MUST NOT 编号占位**（"视图 1/2" 会随顺序漂移，等于假装有名字——宪章原则九）。名称卫生化：非字符串或空白 → 视同没给 | 单测 14 例（`view-link.spec.ts`）：`toViewLinkEntries`（归一化、按 `href` 去重、名称取首个非空值、空白名称视同没给、空输入、全非法返回空数组）、入口文案 3 例（有名称 / 无名称中段省略 / 不推断不编号）、`truncateMiddle` 3 例；组件测试断言显示文本与 `title` |
| **TR-47** | **入口行的位置与上限**：位置 = `MessageContent`（回答正文）之后、状态提示（`TypingIndicator` / `ErrorNotice`）与 `MessageActions` **之前**——它是"正文的附件"，不是"对消息的操作"，故**不并入操作区**。直接显示前 **3** 条，超出显示「另有 N 个」（点击展开、**瞬态不持久化**）。折叠的条数 **MUST 让用户看得见**，MUST NOT 静默丢弃。条为原生 `<a href>`（`target="_blank"` + `rel="noopener noreferrer"`），可点性**不只靠颜色**（边框 + 悬停 + 可见焦点环） | 组件测试 12 例（`MessageViewLinks.spec.ts`：空态 2 + 归一化与去重 3 + 文案 3 + 上限与溢出 3 + 交互 1）+ 位置与装配用例（`MessageBubble.viewLinks.spec.ts`：断言 DOM 顺序 `工具卡片 < 回答正文 < 入口行 < 操作区`，谁挪位置就红） |
| **TR-48** | **零出现与零变化边界**：① **流式期不出现**——转写中的轮次没有结果，`view_links` 天然为空，入口行**整行不渲染**（无 DOM 即无间距）；② 后端抽取失败（非 JSON / 结构不符 / 一条都没命中 / 结构校验不通过）**一律不写字段**，行为与改动前**完全一致**；③ 记录行里的 `view_links` 消费前经**白名单结构校验**（认 `{ url: string, name?: string, kind?: 'url' | 'file' }`；`kind` MUST **透传**——`kind:'file'` 一旦丢了，空间相对路径就会被当成地址、通不过 `resolveViewUrl`，入口整条消失；未知 `kind` 视同缺省 `'url'`；不符项跳过、全不符视同没有）。**降级不是异常**：后端返回 `undefined`、前端丢弃非法形态，MUST NOT 抛错、MUST NOT 打日志（宪章原则九：表达"没有可识别的视图链接"，不是"出错了"） | 回归用例：无 `view_links` 时不渲染入口行且工具卡片照常、用户消息不产生入口行（`MessageBubble.viewLinks.spec.ts` 2 例）；全非法形态不渲染空壳行（`MessageViewLinks.spec.ts` 2 例）；坏结构（`url` 非字符串）整段丢弃（后端单测 1 例）；流式期不出现由「流式记录无结果 → 并集为空」结构性保证（`tool-calls.spec.ts` 1 例断言空数组） |
| **TR-59** | **产出文件的内置工具 MUST 结构化声明文件（2026-10-21）**：`write_file` 的**成功**结果 MUST 是 JSON 对象，含 `filePath`（空间相对路径）、`filePathName`（与落盘文件名一致）、`bytes`、`message`（人话，保留给模型与日志）；MUST NOT 在后端拼 URL/前缀。失败与越权结果**仍是纯文本**（无可指资源，沿用既有文案；2026-10-29 起另带 `details.toolError` 失败标记供卡片标红，正文逐字不变）。工具说明 MUST 提示"系统会自动生成可点入口，不要在正文里重复路径或拼链接"。**其余内置工具结果形状不变**（§4.9 的"不改内置工具结果形状"仅对 `write_file` 成功结果例外） | 单测：结果可被 `extractViewLinks` 抽出 `{url, kind:'file', name}`；越权仍纯文本且 `extractViewLinks` 为 `undefined`；工具说明 golden；落盘读回 `kind` 仍在（`tool-events.spec.ts`） |

**明确不做**（本次）：

- **不做正文 >256K 字符时的定向提取**：与既有结构化展示同一判据（`VIEW_LINK_PARSE_MAX_CHARS` = `parseProducedContent` 的 256K），该类结果不产生入口——与 §4.7 同一**已知限制**；
- **不在铃铛列表行上给入口**：那需要列表接口也下发 sidecar，属另一条链路（异步产出），本次不改；
- **不做 scheme 合法性的后端判定**：合法性只在前端一处（`TR-42`），后端只做形态卫生（避免两个漂移点）；
- **不给异步产出（R11）抽 sidecar**：§4.7 的"正文内解析"语义不变，两条链路共用同一份归一化实现；2026-10-20 起**共用同一份点击口径**（`open-view` → `openView`），故两侧的"同源进面板"表现一致。

### 4.9 MCP 工具结果文本口径（2026-10-12 修正）

**问题**（实踩：解析类工具 `hd-algorithm__hd_algorithm_input_parser` 的结果里有 `viewUrl`，但**回答尾部没有入口行**）：根因不在抽取器，而在**上游的结果文本口径**——适配器把**整个** MCP `CallToolResult` 用 `JSON.stringify` 塞进一个 text 块：

```json
{"content":[{"type":"text","text":"[{\"businessType\":3,…,\"viewUrl\":\"/datapage/…\"}]"}],"isError":false}
```

于是：① 服务返回的业务正文成了"**字符串里的 JSON**"；② `TR-44` 的 `extractViewLinks` 只递归**对象/数组**、不重新解析字符串（刻意的边界，见 §4.8），`viewUrl` 因此不可达，前端"结构化查看"也只能看到一个信封；③ `type:'image'` 块的 base64 随信封进入结果文本，**绕过** `serializeToolResult` 的"不落 base64"占位保护。

**处置**：把结果文本口径的**唯一实现**下沉到 `agent-backend/src/domain/tool-result.ts` 的 `serializeToolResult()`（模型可见与落盘共用同一份），适配器侧只保留形状分发与可观测，独立成 `agent-backend/src/infra/mcp/mcp-result-text.ts`。

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-49** | **结果文本 MUST 取服务正文**：MCP 成功结果进模型与落盘的文本 MUST 是 `serializeToolResult()` 的输出——`content[].text` 按序用 `\n` 拼接、`image` 块转 `[图片 mime ~体积]` 占位、认不出形状时 JSON 兜底；**MUST NOT** 把整个 `CallToolResult` 序列化成信封 | 单测：对象结果 → 文本 == 业务 JSON（不含 `isError`、不含被转义的内层引号）；image 块 → 文本不含 base64；空 `content` / 非块形状 → JSON 兜底（不丢信息） |
| **TR-50** | **口径只有一处实现，且新逻辑不加重超限文件**：模型看到的那份与落盘的那份 MUST 出自同一函数；适配器新增逻辑 MUST NOT 堆进 `mcp-tool-adapter.ts`（该文件已超 500 行门禁，属**既有状态**，见 `async-result-url.ts` 头注释），而是独立成纯函数模块 | 端到端用例：工具结果文本 == `serializeToolResult(result).text`，且 `extractViewLinks(该文本)` 能抽到 `viewUrl`（回归本次 bug） |
| **TR-51** | **被跳过的块 MUST 可观测**：`serializeToolResult` 不认识的块类型（`audio` / `resource_link` / 内嵌 resource，以及 `text` 块但 `text` 非字符串）MUST 记一条结构化 `warn`（`event: 'mcp.result.block_unsupported'`，字段含 `service` / `tool` / `block_type`）；MUST NOT 静默丢弃（宪章原则九）。缺日志落点时不扫描、不告警 | 单测：`text` 与不支持块混排时 text 保留、被跳过块逐个上报（字段断言）；image 块**不**产生告警 |
| **TR-52** | **历史记录回填 MUST 是一次性、原子、幂等、可干跑**：旧记录（信封格式）的 `view_links` MAY 由 `scripts/backfill-view-links.ts` 回填——默认干跑、`--apply` 才写；写盘 MUST 走"临时文件 + 原子改名"，失败保持原文件不变；已有 `view_links` 的行 MUST 不动；判据 MUST 复用运行时实现（`unwrapMcpEnvelopeText` + `extractViewLinks`），**MUST NOT** 在运行时链路里加"解信封"分支（避免第二套抽取口径）；失败 MUST 以非零退出码结束 | 干跑逐条列出将改动项；`--apply` 后重跑为 0 条待回填（幂等）；无 `.tmp` 残留；回填行其余字段与其余行逐字节不变 |

**明确不做**（本次）：

- **不把 MCP 的 `image` 块原样交给引擎**：`AgentToolResult.content` 支持 `ImageContent`，但会改变模型侧语义、跨 provider 有风险、token 计量也变；本次沿用"占位"口径（与 `serializeToolResult` 既有行为一致）。要"让模型真看图"另立增量；
- **不改内置工具与 HITL 拒绝的结果形状**：`builtin-tools.ts` / `tool-intercept.ts` 本就是纯文本，一个字段都不动（**2026-10-21 例外**：`write_file` 的**成功**结果改为 JSON，以声明 `filePath`/`filePathName` ⇒ 可点入口，见 §4.8 `TR-59`；HITL 拒绝与其余内置工具仍为零改动）；
- **不给 `AgentToolResult.details` 新增用途**：平台不消费它，落盘只取 `content[].text`（不造第二份真相）；
- **不改接口与前端**：`tool_calls[].content` 的**字段与类型**不变，只是其**内容口径**回归"服务正文"；前端 `ProducedJsonView` / `MessageViewLinks` 零改动。

### 4.10 LLM 失败的有界重试与可诊断（2026-10-15 增量）

**问题**（实踩：2026-10-15 本机连续 3 次失败轮，全部是 DeepSeek `503 Service is too busy`，耗时 **318~440ms**，即"首字节之前就失败"）：

1. **可自愈的瞬时错误被直接升级为"对话失败"**：`pi-ai` 的 `retryProviderRequest` 已把 `x-should-retry` 优先、无状态码、`408` / `409` / `429` / `≥500` 判为**可重试**，并且退避可被 `AbortSignal` 打断；但它的 `maxRetries` 默认 **0**，而 `agent-backend/src/infra/llm/pi-ai-provider.ts` 与 `infra/agent-loop.ts` 从未传该选项 → **重试一次也没有发生**。
2. **原因对用户与运维都不可见**：上游原文（含 `request_id`）只落在该会话自己的 `history.jsonl`；应用日志只有 `run.end ok=false error_code='LLM_ERROR'`（无状态码、无 `request_id`、无原文）；前端按码分派而 `frontend/src/utils/error-message.ts` **没有** `LLM_ERROR` / `LOOP_ERROR` 条目 → 用户看到的是"请求失败，请稍后重试（LLM_ERROR）"（D13 口径本身没问题，缺的是**粒度**与**诊断线索**）。
3. **失败轮没有重试入口**：`canRegenerate` 只认中断轮（`phase === ABORTED && lastAbortedTurn`），失败轮的 `ErrorNotice` 按钮是「重新获取」（`recover()` 只重拉历史、不重发），用户只能手打或重开会话。**（2026-10-15 实现期修正）** 实测病灶还有相反的一处：气泡级的「重试」按钮**一直存在**，但它发出的 `retry` 事件在列表层与面板层都**没有接收方**（点了没反应）——即"文档以为没有入口，代码里其实有个悬空入口"，修复见 T081a。

**处置总览**：把**重试交给 pi-ai 既有实现**（传 `maxRetries` / `maxRetryDelayMs`），把**分类**收敛到一个纯函数模块（`agent-backend/src/domain/llm-error.ts`，`infra` 两处调用点共用），把**诊断线索**沿既有通道下发（SSE `error` 事件 + 失败轮 `history.jsonl` 行 + 结构化日志 `llm.call.failed`），前端补**可行动文案 + 诊断信息行 + 失败轮「重试本轮」**。

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-53** | **重试 MUST 有界、且 MUST 复用 pi-ai 的既有实现**：`streamChat` 与 `createStreamFn` 两条路径 MUST 都把 `maxRetries` / `maxRetryDelayMs` 传给 `provider.streamSimple()`（`StreamOptions` 上的既有字段）；**MUST NOT** 自建退避 / 重试循环（宪章原则二"同一职责只有一处实现"、原则六"用平台原生能力"）。默认 `maxRetries = 2`、`maxRetryDelayMs = 15000`，经 `.env`（`LLM_MAX_RETRIES` / `LLM_RETRY_MAX_DELAY_MS`）可配且经 zod 校验 | 单测：①构造"前两次 503、第三次 200"的假 provider，断言**只发 3 次**且最终成功；②`LLM_MAX_RETRIES=0` 时不重试；③不可重试错误（400/401）**只发 1 次**；④重试期间 `abort` → 不再重试且按 `ABORTED` 收尾 |
| **TR-54** | **失败 MUST 分类**：上游失败 MUST 归一到细粒度错误码（5xx→`LLM_UNAVAILABLE`、429→`LLM_RATE_LIMITED`、402→`LLM_INSUFFICIENT_BALANCE`、401/403→`LLM_UNAUTHORIZED`、400+上下文特征→`LLM_CONTEXT_TOO_LONG`、其余含 `LLM_ERROR` 兜底）；分类判据 MUST 只有一处实现（`domain/llm-error.ts` 的纯函数），`streamChat` / `agent-loop` 两个调用点共用 | 单测（纯函数）：逐类样本 + 边界（消息里无状态码 / 未知状态码 / 非 JSON 体 / `pi` 的 `"<prefix> (<status>): …"` 形态 / 抛出的 `Error` 带 `status`）；回归：既有 `LLM_ERROR` 兜底语义不变 |
| **TR-55** | **诊断线索 MUST 下发，上游原文 MUST NOT 下发**：`POST /api/threads/{id}/messages` 的 `error` 事件与失败轮 `history.jsonl` 行的 `error` 对象 MAY 携带 `upstream_status`（number）/ `upstream_type`（string）/ `request_id`（string）三个**可选**字段；`message` 仍是后端原始文案（沿用既有口径，前端不展示）；**MUST NOT** 把上游响应体原文透出（可能含 provider 内部信息与英文技术文本） | 单测/集成：SSE `error` 事件与落盘行含三字段（有则含、无则缺省不写 `null`）；旧前端忽略未知字段（契约向后兼容） |
| **TR-56** | **原始错误 MUST 落结构化日志**（原则九）：失败收尾 MUST 记一条 `event: 'llm.call.failed'`，字段含 `code` / `upstream_status` / `upstream_type` / `request_id` / `provider` / `model` / `message`（截断）+ 既有 `user_id` / `thread_id` / `agent_name`；需人工介入的两类（`LLM_INSUFFICIENT_BALANCE` / `LLM_UNAUTHORIZED`）MUST 带 `alert: true` | 单测：注入假 logger 断言事件名与字段（含 `alert` 仅这两类为真）；日志缺失时不影响收尾 |
| **TR-57** | **前端 MUST 给可行动文案 + 诊断信息**：新增错误码 MUST 有中文文案（如"模型服务暂时过载（上游 503），已自动重试仍未成功，请稍后再试"）；错误块 SHOULD 增补一行**诊断信息**（错误码 · 上游状态码 · `request_id`），用**纯函数**生成（唯一实现）、缺失字段自动省略；**MUST NOT** 展示上游原文 | 单测：文案映射完整性（每个新码都有文案）；诊断行生成（全字段 / 部分字段 / 无诊断字段 → 不渲染该行）；组件测试：诊断行存在与缺省两种情况 |
| **TR-58** | **失败轮 MUST 可「重试本轮」**：失败轮 MUST 与中断轮一样缓存"上一轮用户消息"（缓存字段语义由"中断轮"扩为"可重试轮"，字段 `lastRetryableTurn`），`canRegenerate` 对 `FAILED` 同样为真；`ErrorNotice` 的按钮在**可重试**时显示「重试本轮」（真正重发），仅在**不可重试**（如流断了但后端其实已答完）时保留「重新获取」语义。**「可重试」的判据即"后端能否安全接收重发"**：`aborted`（本轮已丢弃）与服务端**已终局**的 `failed`（收到 `error` 终结事件：后端已落盘并释放实例）MUST 置位缓存；`failed` 但属**断连/传输层**（流无终结事件、请求异常）时后端那一轮可能仍在跑（断连 = 仅退订），重发会被 `409 THREAD_RUN_ACTIVE` 挡回，MUST NOT 置位缓存（按钮落回「重新获取」）；缓存非 `null` ⇔ 可重发，是该字段的不变式。面板级与气泡级两个入口 MUST 用同一判据、同一文案（「重试本轮」）；分流 MUST 落在函数里（**MUST NOT** 写成模板三元表达式 `@retry="a ? f : g"`——它被编译为语句而非处理器，点击不触发）；**历史失败轮**（已落盘、由历史渲染的那一条，如刷新后再看）MUST 同样可「重试本轮」——载荷 MUST 取自历史里该轮的上一条 `user` 消息（`lastRetryableTurn` 只覆盖本次会话内刚失败的那一轮），且该消息不在已加载分页窗口内时 MUST NOT 渲染入口（不得留一个点了没反应的按钮） | 单测：失败轮后缓存可用、`canRegenerate` 为真、重发走 `onSend` 全链路；中断轮既有行为不变；不可重试失败的按钮文案仍为「重新获取」；历史失败轮：列表层解析同轮用户消息 → 装配层复用 `onSend` 重发（本轮进行中不响应、不清草稿），窗口切分导致解析不出该用户消息时不渲染入口；缓存判据两态：`error` 终结事件 → 置位、流无终结事件（断连）→ 不置位；面板级分流两态：文案随 `canRegenerate` 切换且点击落到面板重试入口（可重发走 `onRegenerate`、断连走 `onRecover`）；`ErrorNotice` 契约：`retryLabel = null` 时不渲染入口 |

**明确不做**（本次）：

- **不做"降级到备用模型 / 备用供应商"**（配置多条目切换）：涉及产品语义（记账归谁、是否自动切换、如何告知），用户 2026-10-15 明确**暂不降级**；
- **不把上游响应体原文展示给用户**：仍守 D13/V-12 口径——用户看分类文案 + `upstream_status` + `request_id`，原文进日志（`TR-56`）；
- **不自建重试/退避实现**：`pi-ai` 的 `retryProviderRequest` 已含指数退避、抖动、`x-should-retry` / `Retry-After` 尊重与可打断睡眠；
- **不新增"总时长"超时配置**：单请求超时沿用 pi/OpenAI SDK 默认（**10 分钟**，`ProviderRequestOptions.timeoutMs` 的文档口径），重试次数上限保证总尝试 ≤ `1 + LLM_MAX_RETRIES`；本次**不设** `timeoutMs`（对流式长回答，SDK 的 `timeout` 会连同正文读取一起截断，风险高于收益——如需另立增量并单独评估）；
- **不改"流到一半失败"的语义**：`retryProviderRequest` 只在**响应到达前**重试；正文已产出后的失败仍按 §4.4 与 `TR-33` 的既有口径（半截回答与已成功的工具记录照常保留与落盘、未完项显示 `未完成`），由用户在 `TR-58` 的入口重发；
- **不给"重试次数"单独出一个 SSE 事件**：重试期间的等待态由既有流式"生成中"承载（原则九的"暴露等待状态"），改契约面为一个小事件不值得。

### 4.11 MCP 预热与「发送前就绪门」（2026-10-18 增量）

**问题**（体验，实测）：

1. **状态恒灰**：实例是**惰性创建**的（只有发消息才走 `getOrCreateAgent`），而状态端点只读实例池 → 新登录 / 切换数字人 / 空闲回收后，`GET /api/agents/current/mcp` 恒为 `unknown`；此前**唯一**能让它变绿的动作就是"发一轮对话"。
2. **首轮可能拿不到工具**（比 1 更实质）：建连是 fire-and-forget，而每轮工具装配按 `isAvailable` 过滤 —— 实例刚创建就开跑时，连接还在飞行中，该轮**静默缺少 MCP 工具**，随后状态才变绿（用户感受是"这轮白问"）。
3. 切人瞬间的旧快照可能被当成本人的结果（SSE 与 GET 交错），会让"等待门"凭旧数据误放行。

**处置总览**：① 后端提供**显式预热**入口（幂等）；② 建连**有界超时** + 落定信号；③ 发消息前**有界等待**落定（正确性兜底）；④ 前端"点击发送时仍有灰 → 等出连接结果再提交"，超时降级放行。

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-59** | **预热入口**：新增 `POST /api/agents/current/mcp/warm`，语义为"确保当前数字人实例已创建并开始建连"，返回**与 `GET .../mcp` 同形**的快照（`CurrentMcpResponse`，**不新增字段/类型**）。幂等：实例已在池 → 不重复创建，已落定则立即返回。未选中 → `{ agent_name: null, mcp_servers: [] }`。池满 / 配置损坏 / 建连超时 → **不抛错**，照常返回当前快照（灰由调用方超时兜底）。**`GET .../mcp` 保持纯只读**（查询不产生建实例副作用） | 集成：未选中为空快照；未预热时 GET 仍 `unknown` 且池为空；预热后实例入池且返回**非 unknown**（不可达服务 ⇒ `failed`）；重复预热命中同一实例；预热后 GET 与 POST 结果一致 |
| **TR-60** | **实例创建 MUST 单飞**：同一 `(user_id, agent_name)` 的并发取用只创建一次（预热与发消息会并发）。否则会建出两套 `McpManager`，后入池者覆盖前者，被覆盖实例的 MCP 连接/子进程**无人关闭** | 单测/集成：并发两次取用返回**同一实例对象**；池满时两方都收到同一次拒绝且不产生泄漏实例 |
| **TR-61** | **建连 MUST 有界**：新增 `MCP_CONNECT_TIMEOUT_MS`（默认 **10s**，与工具调用上限 `MCP_TIMEOUT_MS`=60s **刻意分开**）。超时即判该服务 `failed`（有连接结果，不再永久 `unknown`）并交给既有退避重连接管；**超时后迟到的连接 MUST 主动关闭**（不得留下无人管理的客户端/进程） | 单测：挂起建连 → 到点 `failed` 并推送；迟到连接被 `close()`；状态**不会**永久停在 `unknown` |
| **TR-62** | **开跑前 MUST 有界等待落定**：`POST /api/threads/{id}/messages` 在 `getOrCreateAgent` 之后、`startRun` 之前 MUST `await agent.mcpReady(MCP_CONNECT_TIMEOUT_MS)`（已落定 → **立即返回**，稳态首字延迟零影响）；超时 MUST 降级继续（不阻断本轮）+ 记结构化 `mcp.ready.timeout` | 单测/集成：已落定路径不额外等待；未落定路径等到结果后工具**齐全**；超时仍开跑且日志有 `event`/`timeout_ms` |
| **TR-63** | **前端发送前就绪门**：`onSend`（**唯一发送链路**）在 `chat.send` 之前，若仍有 `unknown` MUST 先调预热并**有界等待**（≤10s）到每个服务都有结果（`connected` / `failed`，红色同样放行）；超时 MUST **放行**并给用户可感知提示（"MCP 服务连接超时，本轮可能缺少相关工具"），**MUST NOT** 因单个服务挂掉而阻断聊天（原则九）。等待期间 MUST 有可见状态（"正在连接 MCP 服务…"）并禁用输入与两个发送入口（防重复提交）。快照 MUST 校验 `agent_name` 归属（旧数字人的绿不得被采用），切换数字人时 MUST 先清空旧结果。挂载与切换时 SHOULD 主动预热（把等待前移到用户打字期间） | 单测：有灰 → `ensureMcpReady` 先于 `chat.send`；无灰 → **零等待**；等待中重复点击只发一次；超时 → 仍提交 + 提示；SSE 推来他人快照被丢弃；切换后不残留旧结果 |
| **TR-64** | **显式技能 MUST 只影响本轮、且只有一条落盘路径**（2026-11-07）：请求体可选 `skill`（1–64 字符）；MUST 命中该数字人 `skills/` 目录清单，否则 `400 VALIDATION_FAILED`（不占并发额度、不开 SSE）；命中后 System Prompt **只插入该技能**、本轮**跳过意图聚焦**、并随 user 行落盘为可选 `skill`。前端 MUST 由输入区 `/技能名` 落标记，提交时**剥离标记**并把技能走结构化字段（展示与提交同源） | 集成：非法/越界技能名 400；合法技能名 → 提示词只含该技能、聚焦记录 1 条 `skipped`；历史 user 行回放出 `skill`；前端单测：请求体带 `skill` 且乐观气泡同带 |

**明确不做**（本次）：

- **不新增 `connecting` 状态值**：`unknown` 仍表示"尚无连接结果"（建连进行中也算），前端用本地 `preparing` 表达"正在连接"，避免动三值枚举（后端 `statusOf`、前端类型、配色与一批测试）；
- **不做"红色就不许发送"**：红色 = 已有明确结论，阻塞没有收益（且会让服务一挂就完全不能聊天）；
- **不改"建连不阻断实例就绪"的既有口径**：`connectAll` 仍是 fire-and-forget，本次只是**增加可等待的落定信号**，不让创建实例本身变慢；
- **不恢复常驻轮询**：仅在"点击发送且仍有灰"的窗口内兜底拉取（上限 10s），SSE 仍是常态通道。**（2026-11-07 调整：兜底间隔 500ms → 2s）** 轮询只是 SSE 订阅不上时的兜底，不是主通道；一次 10s 窗口的请求数由约 20 次降到 ≤6 次。代价是 SSE 已推送结果、但等待循环正处于 sleep 时，最多再多等一个间隔才提交（≤2s）。

### 4.12 工具执行期的等待提示（2026-11-16 增量）

**问题**（体验，实测）：

1. 等待提示的判据是 `showTyping = isStreaming && message.content === ''`。模型最常见的形态是**先说一句「我来解析一下这张订单」再调工具** → `content` 已非空，等待提示整轮消失；
2. 工具执行可能持续数秒到数十秒（OCR + 三表匹配），此期间界面上只剩工具卡片一行**静态灰字「进行中」**（不可点、无转圈、无计时），其余完全静止——与 §4.11 记下的「点了没反应会被当成卡死」是同一类体验缺陷；
3. 后端 `tool_call_end` 只带 `call_id` + `status`（无 `name`、无耗时），`sse.ts` 空档期只有 15s 一次的心跳注释帧，因此前端**收不到任何"仍在进行"的业务事件**，只能靠本地状态推断。

**处置**：只改前端判据与文案，不动后端事件契约。

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-65** | **等待提示 MUST 覆盖工具执行空档**：判据由「正文为空」扩展为「正文为空 **或** 本轮存在 `status==='running'` 的工具调用」。文案 MUST 点名工具（取 `label`，缺省回退 `name`；单个 → `正在执行 <名称>…`，多个去重后 → `正在执行 N 个工具…`），无 running 时回落缺省 `思考中`。MUST 仅在 `phase==='streaming'` 生效——已终结轮次即使残留 running 记录也不提示。〔**2026-11-26：判据整条由 `TR-68` 取代**——"工具全结束且正文非空时不补提示"正是空档来源，现改为本轮 streaming 全程常驻；本条的**文案分档**与 `role="status"` 口径继续有效〕 | 组件测试 8 例（`MessageBubble.typing.spec.ts`）：空正文无工具 → 「思考中」；正文非空 + 1 个 running → 点名；2 个 running → 计数；同名去重；无 `label` 回退 `name`；全结束 + 正文非空 → 不提示；空正文 + 已结束 → 仍「思考中」；`completed` 阶段残留 running → 不提示 |
| **TR-66** | **静默心跳兜底**：实测一轮 16s 的真实对话（SSE 时间线：`+8.0s content(1201字)` → `+14.7s tool_call write_file`），两次事件之间**6.6s 没有任何业务事件**——thinking 关闭时没有思考增量，`infra/sse.ts` 的 15s 心跳又是注释帧（前端解析器直接丢弃），界面只能被判成卡死。本轮 `streaming` 期间 MUST 每 500ms 检查「距上一个业务事件」的时长，**≥2.5s 置 `stalled`**，气泡底部改显「模型正在思考…」；任一业务事件到达 MUST **立即回落**（不残留）。HITL 挂起（`pendingInteraction` 非空）**MUST NOT** 视为静默（界面上有确认弹窗）。本轮终结 / `reset()` MUST 停表（定时器不得跨轮存活） | `useChatStream.stalled.spec.ts` 5 例（超时置位 / 事件到达回落 / done 停表 / reset 停表 / HITL 不置位）+ `MessageBubble.typing.spec.ts` 3 例（静默文案 / 工具名优先于泛化文案 / 回落即改说「正在生成…」，见 `TR-68`） |

| **TR-67** | **渲染段（A-lite）**：气泡原先把「全部工具卡片 → 整段正文」固定成两段，多轮工具时后到的卡片会插到已流出正文**上方**，观感变成"工具跑完才出字"（实测一轮 5 次工具、18s，正文其实 18→53→1121→1391 分数批到达）。流式轮 MUST 按事件到达顺序记录「文字段 / 工具段」（`content` 续写当前文字段，`tool_call` 开新工具段，其后的 `content` **必须另起文字段**；`tool_call_end` 只改段内状态、不移位），气泡 MUST 按段数组顺序渲染。段序**只服务流式**：历史消息无段序（`history.jsonl` 仍只存整段 `content` + `tool_calls`），按旧顺序渲染；`segments` 为空时 MUST 回退旧顺序。段序为流式瞬态，`reset()` 与 `finally` MUST 清空。段渲染的卡片 MUST 隐藏顶部计数行（`hideHead`）——每段只有 1 次调用，否则一轮 5 次工具会重复出现 5 行"本轮 1 次调用" | `useChatStream.segments.spec.ts` 6 例（段序/续写/结束不移位/收口清空/reset 清空/新一轮清空）+ `MessageBubble.segments.spec.ts` 4 例（交错顺序/缺 segments 回退/历史顺序/单段无空卡片）+ `ToolCallList.spec.ts` 2 例（`hideHead` 隐藏计数行 / 默认仍渲染） |

**明确不做**（本次）：

- **不改 SSE 契约**：不新增"工具进度"事件、不给 `tool_call_end` 补 `name`/`duration`（属独立增量，需同时改 §6 接口契约与契约文档）；
- **不改 `history.jsonl` 与历史接口**：段序不落盘（A-full 才需要新增段序/字符偏移字段 + 契约 + 存量兼容），因此刷新后历史仍按旧顺序渲染；
- **不加计时器**：无 `started_at` 下发，前端计时只能凭本地收包时刻，跨刷新不可复现，留待与上一项一起做；
- **不做百分比/顶部全局进度条**：没有进度来源，只能表达"仍在处理"，气泡底部一行足够。

### 4.13 本轮进行期间的等待提示常驻（2026-11-26 增量）

**来源**：用户口径——「只要对话没结束，聊天界面就必须有『正在计算中』一类的提示，不能什么都没有」。

**问题**（体验，实测）：§4.12 的三条判据（正文为空 / 有 `running` 工具 / `stalled`）仍有三种空档：① 工具刚结束、模型尚未吐出下一段正文；② 正文已流出但仍在长、未触发静默阈值；③ 已终结且正文为空的合成气泡被列表层丢弃（`streamingMessage` 返回 `null`），中断轮的「已停止生成」随之消失——用户看到的就是一片空白。

**处置**：只改前端展示层，不动 SSE 契约、不动 `history.jsonl`。

| 编号 | 需求 | 验收 |
|---|---|---|
| **TR-68** | **等待提示 MUST 在全轮进行期间常驻**：`MessageBubble` 的显示判据收敛为单一条 `phase==='streaming'`，MUST NOT 再以「正文非空」「无 running 工具」「未超静默阈值」为由隐藏。文案分档（优先级自上而下）：有 `running` 工具 → 点名 / 计数（同 `TR-65`）；`stalled` → 「模型正在思考…」（同 `TR-66`）；正文为空 → 「思考中」；其余 → 「正在生成…」。终结态（`completed` / `failed` / `aborted`）MUST NOT 渲染该提示——已收尾的轮次继续转圈等于谎报"还在跑"。**列表层**：中断轮正文为空时 MUST 保留合成气泡，以渲染「已停止生成 · 内容未保存」；失败轮正文为空时 MAY 丢弃气泡（本轮错误由 `ChatPanel` 的 `ErrorNotice` 承载，避免空壳）。会话级的两处空档另由既有条目兜底：MCP 就绪等待期显示「正在连接 MCP 服务…」（`TR-63`）、无消息时的空状态占位。**〔2026-12-03（034）补充：刷新/重启后历史里只有 user 行时，改由 `TurnRecoveryNotice` 呈现「本轮未生成回复」+「重试」，MUST NOT 走合成气泡——合成气泡只代表"本端在收流时中止"〕** | `MessageBubble.typing.spec.ts` 12 例（首 token 前「思考中」/ 单工具点名 / 多工具计数 / 同名去重 / 无 `label` 回退 `name` / 工具全结束仍显「正在生成…」/ 工具收尾+正文停住仍显提示 / 静默文案 / 工具优先于泛化文案 / 静默回落改说「正在生成…」/ `completed` 残留 running 不提示）+ `MessageList.spec.ts` 3 例（streaming 空正文留气泡并显「思考中」/ 中断空正文留气泡并显「已停止生成」/ 失败空正文不留空气泡） |

**无障碍**：提示仍是 `role="status"` + `aria-live="polite"`，且**文案只在阶段切换时变化**——逐 token 的正文变化不进入该节点，故不会反复打断读屏（与 §9 的"只播结论"口径一致）。

## 5. 数据模型

### 5.1 `threads/{thread_id}/tool-events.jsonl`

> **路径根（2026-10-14）**：完整落点是 `users/{uid}/user-data/{数字人}/threads/{thread_id}/tool-events.jsonl`——`threads/` 与三个文件空间同属**数字人级**数据域（用户级共享布局已由一次性迁移搬入归属数字人目录，见 §5.2 的漂移登记）。

```jsonl
{"call_id":"call_a1","message_id":"m_abc_0001","name":"read_file","status":"running","started_at":"2026-09-23T09:12:03.120Z","args_digest":{"path":"数据准备/生产计划/9月计划.xlsx"}}
{"call_id":"call_a1","message_id":"m_abc_0001","name":"read_file","status":"success","started_at":"2026-09-23T09:12:03.120Z","duration_ms":84,"size":120,"inline_content":"车间,计划量\n冲压,1200"}
{"call_id":"call_b2","message_id":"m_abc_0001","name":"ocr_image","status":"success","started_at":"2026-09-23T09:12:05.400Z","duration_ms":1620,"size":1843200,"truncated":true,"inline_content":"车间,计划量\n冲压,1200 …\n\n（记录已截断：原文 1.8 MB，仅保留前 32.0 KB；完整正文在 临时空间/{thread}_toolresult_call_b2.txt，可用 read_file 读取）","summary":"识别到 12 页产能表（共 480 行）","artifact_size":1843200,"view_links":[{"url":"/datasource/ds1/dst1/t9/xlsx","name":"产能表预览"}]}
```

- `view_links`（2026-10-10，`TR-44`/`TR-45`）：结果正文里 `viewUrl`（+ 同层可选 `viewUrlName`）抽出的 **sidecar**，值是服务给的**原值**（未拼前缀、未归一化）。它与正文**分离**：所以上面这行正文已外置、`inline_content` 缺席，入口仍然可用；也不进回灌预算。
- `inline_content` 的口径（2026-10-12，`TR-49`）：它是 `serializeToolResult()` 的输出——MCP 工具即**服务返回的 `content` 文本本身**（**不是**整个 `CallToolResult` 的信封）；因此结果里的业务字段（如 `viewUrl`）在第一层就能被抽取与结构化展示。改动前后的差异见 §7.4。

### 5.2 外置正文

- 落点：`users/{userId}/user-data/{数字人}/临时空间/{thread_id}_toolresult_{call_id}.txt`
- 文件名由 `artifactFileName(threadId, callId)` **唯一推导**（`call_id` 做 `[A-Za-z0-9_-]` 安全化并截断 64 字符）
- 落在三个文件空间之内，因此：模型可 `read_file` 按需取回、删会话时随前缀清理、界面可见

> **（2026-10-14 修订，`009-agent-data-isolation`）** 上文的 `临时空间` 与 §5.1 的 `threads/` 多了一层**数字人目录**：数据域由用户级收敛到数字人级（`users/{uid}/user-data/{数字人}/{数据准备|共享空间|临时空间|threads}`）。
>
> 〔**2026-11-18 起上文空间枚举部分作废**（`specs/025-remove-shared-space`）：`共享空间` 已下线，数据域为 `users/{uid}/user-data/{数字人}/{数据准备|临时空间|threads}`。本特性的产物落点（`临时空间`）与"落在文件空间之内"的判断不受影响。〕
>
> **既有漂移登记**：本规格此前若写作 `users/{uid}/threads/`（无 `user-data/` 一层，见 `TR-37`），该写法与实现始终不一致——真实落点一直是 `user-data/` 之下；本次一并更正为数据域口径，`TR-37` 的实施 MUST 以 `users/{uid}/user-data/{数字人}/threads/{thread_id}/run.jsonl` 为准。
>
> 另：会话的**归属与作用域**由「平台当前选中的数字人」决定（服务端权威）：跨数字人取会话一律 `404`（与不存在同形）；「新建对话」是视图态、会话由首条消息创建。契约见 `specs/001-digital-human-platform/contracts/runtime-api-delta.md` §18。

### 5.3 参数表

| 参数 | 默认值 | 位置 |
|---|---|---|
| 内联阈值 | 32 KB | `TOOL_INLINE_MAX_BYTES` |
| 单条落盘上限 | 2 MB | `TOOL_ARTIFACT_MAX_BYTES` |
| 回灌总预算 | 128 KB | `TOOL_REPLAY_BUDGET_BYTES` |
| 占位条数上限 | 20 | `TOOL_PLACEHOLDER_MAX_ITEMS` |
| 摘要字符上限 | 200 | `TOOL_SUMMARY_MAX_CHARS` |
| 视图链接条数上限 | 50 | `VIEW_LINK_MAX_ITEMS`（`domain/view-links.ts`） |
| 视图地址字符上限 | 2048 | `VIEW_URL_MAX_CHARS` |
| 视图名称字符上限 | 120 | `VIEW_URL_NAME_MAX_CHARS` |
| 视图链接解析字符上限 | 256 K | `VIEW_LINK_PARSE_MAX_CHARS`（与前端 `parseProducedContent` 同判据） |
| 视图链接递归深度上限 | 8 | `VIEW_LINK_MAX_DEPTH` |
| 入口行直接显示条数 | 3 | `VIEW_LINK_DISPLAY_MAX`（前端；超出走「另有 N 个」） |
| 无名称地址显示字符上限 | 32 | `VIEW_LINK_ADDRESS_MAX_CHARS`（前端；中段省略） |

> 无独立「单条回灌上限」：总量预算即单条上限（`selectReplay` 以 `bytes <= remaining` 判定），故不单列。
> `view_links` 的五个上限（`VIEW_LINK_*` / `VIEW_URL_*`）是**防病态**上限，不是展示上限——展示上限在前端（`VIEW_LINK_DISPLAY_MAX`）。

## 6. 接口契约增量

| 接口 | 变更 |
|---|---|
| `GET /api/threads/{id}` | 消息新增可选字段 `tool_calls: ToolCallRecord[]`（仅该轮确有调用时返回）；**2026-10-10**：`ToolCallRecord` 再新增可选字段 `view_links: ViewLink[]`（结果里的视图链接；仅确有链接时返回，`TR-45`） |
| ~~`GET /api/threads/{id}/tool-calls/{call_id}`~~ | **2026-11-08 删除**（原为"200 返回副本全文 / 410 `TOOL_RESULT_EXPIRED` / 404 `TOOL_CALL_NOT_FOUND`"）。理由：卡片不再拉取副本（`TR-15`），模型需要全文时按截断说明里的路径用 `read_file` 取——没有任何消费方还需要后端代读副本 |
| `POST /api/threads/{id}/messages`（SSE） | **无变化**：`tool_call` / `tool_call_end` 仍只透出工具名与状态，结果不经事件总线外发。**2026-10-15**：`error` 事件的 `error` 对象新增**可选**诊断字段（见下，`TR-55`）。**2026-11-07**：请求体新增**可选** `skill` 字段（见下，`TR-64`） |
| `GET /api/agents/current/mcp` | **不变**：仍为纯只读快照（实例未创建时 `unknown`）。**2026-10-18**：明确"查询 MUST NOT 产生建实例副作用" |
| `POST /api/agents/current/mcp/warm` | **新增**（2026-10-18，`TR-59`）。预热：建实例 + 有界等建连落定；200 → 与 `GET .../mcp` **同形**的快照（未选中 → `{ agent_name: null, mcp_servers: [] }`）；幂等；池满/配置损坏/超时不抛错，返回当前快照 |

`ToolCallRecord`（snake_case）：

```ts
{ call_id, name, status, started_at, duration_ms?, size?,
  content?,          // 内联结果正文
  artifact_size?,    // 有值 = 正文在临时空间
  truncated?, summary?, args_digest?,
  view_links? }      // 2026-10-10：结果里的视图链接（与正文分离下发）

// ViewLink（前后端同名同形）：url = 服务给的原值（未拼前缀、未归一化），name 可选
{ url: string; name?: string }
```

**2026-10-10 的契约增量（`TR-44`~`TR-48`）**：`tool_calls[].view_links` 是本次**唯一**的接口字段变化——`GET /api/threads/{id}/tool-calls/{call_id}` 与 SSE 均**零变更**（结果正文仍不经事件总线外发，故入口只在终态后的详情里出现）；`view_links` 与结果正文分离，因此**正文外置时仍随详情下发**。

**2026-10-15 的契约增量（`TR-54` / `TR-55`）**：SSE `error` 事件与 `GET /api/threads/{id}` 消息项的 `error` 对象 MAY 携带三个**可选**诊断字段——`upstream_status`（上游 HTTP 状态码）/ `upstream_type`（上游错误类型，如 `service_unavailable_error`）/ `request_id`（上游请求 id）；同时新增一批**流级错误码**（`LLM_UNAVAILABLE` / `LLM_RATE_LIMITED` / `LLM_INSUFFICIENT_BALANCE` / `LLM_UNAUTHORIZED` / `LLM_CONTEXT_TOO_LONG`），**既有 `LLM_ERROR` 保留为兜底**（语义不变）。权威表与字段定义见 [`runtime-api-delta.md` §19 R20](../../001-digital-human-platform/contracts/runtime-api-delta.md)（运行环境侧契约的登记处；`contracts/backend-api.md` 并不存在，见本节前的落点说明）。前端 `api/types.ts` 的 `ErrorInfo` **同批**新增这三个可选字段（宪章原则七：契约、类型、后端 schema、测试四处同步）。

**2026-11-07 的契约增量（`TR-64`）**：`POST /api/threads/{id}/messages` 的请求体新增**可选** `skill`（用户用输入区 `/技能名` 显式选中的技能名，1–64 字符）；终态历史里 user 行随之新增**可选** `skill`，`GET /api/threads/{id}` 原样回放。前端同一批改：`useChatStream` 在**请求体与乐观气泡**同时带该字段（刷新前即可见），`MessageBubble` 按 `skill` 渲染 `/技能名` 胶囊。断言落点：`agent-backend/tests`（端点集成）与 `frontend/src/composables/useChatStream.spec.ts`、`frontend/src/components/chat/MessageBubble.skill.spec.ts`。

## 7. 对既有规格的修订

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| `FR-001` | 工具 **args 永不复制** | 不变：入参原文不落盘/不下发；新增 `args_digest` 短标量摘要 | 保留"不泄漏入参原文"，同时让界面能说明"查了什么" |
| `FR-002` | 工具 **result 永不复制** | **修订**：结果落 `tool-events.jsonl`（供展示与受控回灌），但 **SSE 仍不外发结果**、**上下文永不自动整体注入** | 原语义导致刷新丢失与下一轮失忆；新语义在"可见"与"上下文有界"之间取平衡 |
| `V-04` | 思考与工具均不落历史 | **收窄为"思考不落历史"**；工具记录落**独立文件**（不进 `history.jsonl`） | 保持 `history.jsonl` 的纯净（前端展示源），工具记录与会话同生命周期 |
| `V-05` | 工具徽标 `tool_call_end` 到达即移除 | **修订**：保留并标记终态，本轮收尾时统一交给历史接管 | 让流式态与刷新后的历史展示一致 |

### 7.1 修订记录（2026-10-08）：工具调用的折叠展示

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| `TR-15` | 前端工具卡片：内联结果展开即见、外置结果展开才懒加载、已清理降级、失败可重试 | **扩展**：卡片不再平铺，改为「计数行 + 摘要行（≥2 次时）+ 明细区」；上述四种展示态语义**不变**（降级与懒加载照旧） | 一轮多次调用时刷屏、失败被淹没（见 §4.6） |
| `TR-17` | `status === 'running'` 渲染为"进行中/未完成" | **明确分流口径**：流式进行中 → `进行中`；非流式 → `未完成`；且 `running` **不可展开**（无结果可看） | 原文未区分两种语境；历史里只有开始行的记录显示"进行中"是假状态（宪章原则九） |

**接口与数据零变更**：`Message.tool_calls` 字段、`GET /api/threads/{id}/tool-calls/{call_id}`、SSE `tool_call` / `tool_call_end` 均不动，故 `contracts/` 无改动。

### 7.2 修订记录（2026-10-10）：产出正文的视图链接

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| §10.3「平台不解析产出正文」 | 平台原样存、原样读 | **不变**：`viewUrl` 仍是正文里的业务字段，解析只发生在**前端展示层**（与既有结构化展示同口径） | 保持"平台不解析"的边界，避免为展示引入后端解析 |
| `TR-25`（正文过期降级） | 读取失败显示"内容已过期" | **不变**：读取失败时不产生链接 | 无链接 = 无内容可跳，语义自洽 |
| — | — | **新增** §4.7：`TR-40`~`TR-43`（视图链接的字段判定、值归一化、唯一实现、零变化边界） | 服务给的地址常缺 `http://host:port` 前缀，端到端体验不完整 |

**接口与数据零变更**：`GET /api/produced`、`GET /api/produced/raw?job_id=`、`POST /api/files/put`（异步回写）、SSE 均不动；`api/types.ts` 不动；`agent-backend` 不动。故 `contracts/` 无改动，唯一的**跨侧文档**增量是 [`异步MCP服务接入约定.md`](../../异步MCP服务接入约定.md) §4.7（`viewUrl` 的字段名与值形态约定）。

### 7.3 修订记录（2026-10-10）：同步侧视图入口

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| §4.7「明确不做」第 1 条 | 「**不新增接口字段、不改 `api/types.ts`、不改后端**」 | **收窄到异步产出链路**：异步产出侧仍"正文里解析、平台不解析"；**同步工具结果侧**改为 sidecar 下发（新增 `view_links` 字段、新增 `ViewLink` 类型、`tool-events.ts` 写/读该字段） | 两条链路的**可获取性不同**：异步产出的正文由前端主动整段拉取；同步结果的外置正文前端拿不到 |
| §4.7「明确不做」第 3 条 | 「**不在铃铛列表行上给入口**：需要后端把 `viewUrl` 由正文提升为 sidecar 字段并由列表下发（两侧同改），不在本次范围」 | **该手段已实施，但落点不是铃铛列表，而是同步工具结果**：`viewUrl` 由运行时抽成 sidecar（`view_links`）随工具记录落盘与下发，在**回答正文之后**渲染入口行 | 同步结果超过内联阈值会外置（`TR-04`，仅外部来源），前端**根本拿不到那段值**；入口因此不能靠"展示层解析正文"实现 |
| §4.7「明确不做」第 4 条 | 「**同步侧（工具结果的对话内入口）不做**：值将经过模型转写，需要提示词约定与标记解析，另立增量」 | **本次实施**（`TR-44`~`TR-48`），但**不采用"模型转写"方案**：值由运行时从结果文本直接搬运，模型不参与 | 模型转写可能抄错，且正文与记录**没有绑定**（模型可以不写、可以改写）；sidecar 与记录天然同源 |
| `TR-40`~`TR-43` | §4.7 的字段判定与值归一化 | **不变，且复用**：§4.8 只做"搬运"（后端不拼前缀、不判 scheme），归一化唯一实现仍是 `frontend/src/utils/view-link.ts`（`TR-42`） | 保持"唯一实现"，避免后端再判一遍变成第二个漂移点 |
| `TR-02`（记录行字段） | 行含 `call_id` / `message_id` / `name` / `status` / `started_at`，终态行含 `duration_ms` / `size` | **扩展**：行可再含 `view_links`（sidecar，与正文分离） | 入口必须在正文外置时也可用（见 §5.1 示例） |
| `TR-15`（工具卡片的展示态） | 内联结果展开即见 / 外置结果展开才懒加载 / 已清理降级 / 失败可重试 | **扩展**：结果正文能解析为对象或数组时**结构化展示**（复用 `ProducedJsonView`，与产出弹窗同构），并提供「按原始 JSON 查看 / 按结构化查看」一键切换；非 JSON、标量、超 256K 一律回落 `<pre>` 原文（与 `parseProducedContent` 同判据）。原四种降级态语义**不变** | 工具结果多为 JSON，`<pre>` 原文难读；开关与"查看态"同放 `useToolPanels`，故**不随流式→历史交接丢失**（与 `TR-36` 同口径） |
| `TR-18`（回灌预算语义） | 只回灌内联结果原文，总预算 128KB | **不变**：sidecar 与正文分离存放，`tool-context.ts` 不读 `viewLinks`，故不占用预算 | 入口的可用性不应以"挤占模型上下文"为代价 |

**契约与文档增量（跨侧）**：

- **接口**：`tool_calls[].view_links` 是本次**唯一**字段变化；`GET /api/threads/{id}/tool-calls/{call_id}` 与 SSE 无变化，故 `contracts/` 无改动；
- **前端类型**：`api/types.ts` **由"不动"改为新增** `ViewLink` 与 `ToolCallRecord.view_links?`（**两侧同批**，宪章原则七）；
- **跨侧文档**：`异步MCP服务接入约定.md` §4.7 同批更新（新增 `viewUrlName` 名称字段约定 + 平台"搬运"行为说明 + 同步链路的下发语义）。

### 7.4 修订记录（2026-10-12）：MCP 工具结果文本口径

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| —（原实现无规格条目） | 适配器把**整个** MCP `CallToolResult` 用 `JSON.stringify` 塞进一个 text 块 | **新增** §4.9：`TR-49`~`TR-52`（结果文本取服务正文 / 唯一实现 / 被跳过块可观测 / 历史回填一次性原子幂等） | 业务正文成了"字符串里的 JSON"，`viewUrl` 抽不到——同步侧视图入口（§4.8）整条链路对该形状失效；且 `image` 块 base64 随信封落盘 |
| §5.1 记录行 `inline_content` | 描述为"已序列化的结果文本"（MCP 工具实为信封） | **明确**：MCP 工具即**服务返回的 `content` 文本本身**（`serializeToolResult()` 的输出） | 把口径写进规格；删掉那层多余编码 |
| §4.8 `TR-44`（抽取输入） | "结果文本里字段名为 `viewUrl` 的字符串值" | **不变**：`view-links.ts` **零改动**；本次只修**上游喂给它的文本** | 抽取器本身无缺陷（只递归对象/数组是刻意边界，见 §4.8 头）；在抽取器里"解字符串"会引入第二套解析规则与第二个漂移点 |
| §8 宪章落实 · 八（门禁） | 后端门禁列有"类型检查"，但 `package.json` **缺** `typecheck` 脚本 | **补齐**：`agent-backend/package.json` 新增 `"typecheck": "tsc --noEmit"` | 宪章「开发工作流与质量门禁」：脚本缺失时 MUST 先补齐，MUST NOT 以"没有脚本"为由跳过，并在规格中登记 |

**接口与数据零变更**：`tool_calls[].content` / `view_links` 的字段、类型、端点与 SSE 全部不动，故 `contracts/` 与前端 `api/types.ts` **无改动**；本次只改**该字段的内容口径**，外加一份历史落盘数据的**一次性回填**（`TR-52`）。

**跨侧文档**：`异步MCP服务接入约定.md` §4.7 同批追加"平台侧口径修正（服务写法不变）"说明。

### 7.5 修订记录（2026-10-15）：LLM 失败的有界重试与可诊断

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| —（原实现无规格条目） | LLM 调用失败即一轮失败：无重试、无分类，原因只落在该会话自己的 `history.jsonl` | **新增** §4.10：`TR-53`~`TR-58`（有界重试复用 `pi-ai` 实现 / 失败分类唯一实现 / 诊断字段下发 / 原始错误入结构化日志 / 前端可行动文案与诊断行 / 失败轮可「重试本轮」） | 实踩 3 次 DeepSeek `503 Service is too busy`（318~440ms）：本可自愈的瞬时错误被升级为对话失败，且用户与运维都看不到原因 |
| §4.4（降级与可观测） | "影响用户体验的调用 MUST 做降级分析、失败 MUST 可观测" | **具体化**：LLM 失败 MUST 记 `llm.call.failed`（含上游状态码 / `request_id` / 截断原文）；`LLM_INSUFFICIENT_BALANCE` 与 `LLM_UNAUTHORIZED` MUST 带 `alert: true`；重试有界（默认 2 次、单次等待上限 15s、总尝试 ≤3） | 把原则九的抽象要求落成可断言的字段与上限 |
| §4.4（用户可见状态） | 失败轮用户可见"通用文案 + 错误码" | **收窄**：按细分错误码给可行动文案，并增加一行"诊断信息"（码 · 上游状态码 · `request_id`）；**仍不展示上游原文**（守 D13/V-12） | "请求失败，请稍后重试（LLM_ERROR）"既不可行动、也无法向上游报障 |
| `TR-33`（`未完成` 徽标口径） | 中断/失败轮、只有开始行的记录显示 `未完成` | **不变**：本次只改"失败之后能做什么"，不改徽标与既有降级展示 | 避免借改动之机放大范围（宪章「不追溯」） |

**接口与数据变更**：SSE `error` 事件的 `error` 对象新增三个可选字段（`TR-55`），失败轮 `history.jsonl` 行的 `error` 对象**同形**；新增一批流级错误码（`TR-54`）。前端 `api/types.ts` 的 `ErrorInfo`、`frontend/src/utils/error-message.ts` 的文案表与 `frontend/src/components/common/ErrorNotice.vue` 的展示**同批**变更（宪章原则七）。运行环境侧契约登记在 [`runtime-api-delta.md` §19 R20](../../001-digital-human-platform/contracts/runtime-api-delta.md)。

### 7.6 修订记录（2026-10-18）：MCP 预热与发送前就绪门

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| —（原实现无规格条目） | 实例惰性创建；MCP 状态靠"发一轮对话"激活；状态端点只读池 | **新增** §4.11：`TR-59`~`TR-63`（预热端点 / 创建单飞 / 建连有界超时 / 开跑前有界等待 / 前端就绪门） | 新登录与切人后状态恒灰是**体验**问题；更实质的是**首轮可能静默缺少 MCP 工具**（建连在飞行中即装配工具） |
| §4.5 / `TR-29`（自愈） | 退避 + 保活重连，状态可自动恢复 | **不变**：本次只给建连加**上限**（超时判 `failed` 并交给既有重连），不改退避表与保活周期 | 自愈逻辑是既有资产，不因新需求重写 |
| 性能口径（`SC-001` 首字延迟） | 建连 fire-and-forget，不阻断实例就绪 | **收窄为"创建实例不等待"**：创建仍不 await；**仅在实例尚未落定**时，发消息前有界等待（已落定 ⇒ 零成本） | 首字延迟与工具正确性在此处冲突，取"首次付一次、稳态不付" |

**接口与数据变更**：新增一个端点（`POST /api/agents/current/mcp/warm`，与 `GET .../mcp` 同形），新增一个环境变量（`MCP_CONNECT_TIMEOUT_MS`）；**无数据模型变更**（不落盘、不改历史行），前端 `api/types.ts` **零新增类型**。运行环境侧契约登记在 [`runtime-api-delta.md` §20 R21](../../001-digital-human-platform/contracts/runtime-api-delta.md)。

**顺序偏离登记（如实记录，2026-10-18）**：本次为「需求分析 → 代码 → 规格回写」的**同批落盘**，**未严格遵循原则一的"先规格后代码"**（规格文件在代码之后写入工作区）。补救与约束：

1. 本规格 / [tasks.md](./tasks.md) / 跨侧契约已与实现**逐条核对**：端点路径与响应形状、环境变量名与默认值、日志事件名（`mcp.warm.failed` / `mcp.warm.timeout` / `mcp.ready.timeout` / `mcp.ready.error`）、测试文件名与用例名；
2. [tasks.md](./tasks.md) 的 T086（规格回写）保留在任务序列首位并标记完成，供后续审计追溯实际顺序；
3. 本次**不作为先例**：后续同类增量 MUST 先回写规格再改代码（原则一）；`§9.6` 的验收项只证明"文档与实现一致"，不表示顺序合规。

### 7.7 修订记录（2026-10-20）：结构化视图 `viewUrl` 的点击口径

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| `TR-40` | 结构化视图里 `viewUrl` 渲染为 `target="_blank"` 的锚点，点击由浏览器导航 | **修订**：渲染形态不变（仍保留 `href` / `target`），**普通左键点击改为派发 `open-view`**，交给 `usePreview.openView()` 做同源预检分流；修饰键与无监听方保持原生行为 | 同源地址在铃铛正文与工具卡片里都会整页跳走，与入口行"同源进右侧面板"不一致；用户对同一个 `viewUrl` 的预期不该因展示位置而变 |
| `TR-47` | 入口行点击进右侧面板 | **不变**：仍是唯一出口，只是 `TR-40` 现在也汇入它 | 复用既有分流实现，避免第二套同源判定 |
| §4.8「不改异步产出（R11）链路」 | 异步产出只做正文内链接化 | **收窄表述**：仍不抽 sidecar，但点击口径与同步侧统一 | 「正文内解析」与「怎么打开」是两件事，前者不动、后者共用 |

**接口与数据零变更**：`viewUrl` 的抽取、落盘、下发与 `api/types.ts` 均不动，`agent-backend` 零改动；改动仅在前端展示层（`ProducedJsonView.vue` / `ProducedBell.vue` / `ToolCallList.vue` / `MessageBubble.vue` / `ChatPanel.vue`）。

### 7.8 修订记录（2026-10-21）：产出文件的可点入口

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| §4.9「明确不做：不改内置工具结果形状」 | 内置工具结果一律纯文本，一个字段都不动 | **例外（收窄）**：`write_file` 的**成功**结果改为 JSON（`filePath` / `filePathName` / `bytes` / `message`）；失败与越权仍纯文本；其他内置工具与 HITL 拒绝零改动（`TR-59`） | 用户在临时空间生成了 HTML，路径拿得到却**点不开**——纯文本里的路径前端刻意不识别（不可信内容、必然误报） |
| `TR-44` / `TR-48`（`kind` 口径未登记，实为缺陷） | 抽取产出 `kind:'file'`，但读回白名单只认 `{url, name?}`，**`kind` 被丢弃**；`filePath` 也未登记 | **修正**：`TR-44` 补登记 `filePath`/`filePathName`；读回**透传** `kind`（未知值视同 `url`）。修复后**存量记录**（落盘 JSON 里本来就有 `kind`）无需回填即可恢复入口 | 单测里 file 入口能开、真实链路永远不出现：入口在 `resolveViewUrl` 处被当成非法地址丢掉 |

**接口与数据变更**：无新端点、无前端类型变更；`tool-events.jsonl` 行内 `view_links[].kind` 为**可选**（缺省 = `url`，向后兼容），经 `GET /api/threads/{id}` 原样下发。契约登记在 [`runtime-api-delta.md`](../../001-digital-human-platform/contracts/runtime-api-delta.md) 的内置工具表。

### 7.9 修订记录（2026-11-07）：就绪门兜底轮询间隔 500ms → 2s

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| §4.11「明确不做」第 4 条 | 发送前就绪门在"仍有灰"的窗口内按 **500ms** 兜底拉取（上限 10s） | **修订**：兜底间隔改为 **2s**（上限与降级语义不变） | 轮询只是 SSE 订阅不上时的兜底；一次窗口内请求数由约 20 次降到 ≤6 次。代价是 SSE 已推送结果、等待循环正在 sleep 时最多多等一个间隔（≤2s） |

**接口与数据零变更**：`GET /api/agents/current/mcp`、`POST /api/agents/current/mcp/warm`、SSE 与后端代码全部不动；改动仅 `frontend/src/composables/useAgents.ts` 的常量与注释，以及对应单测的假时钟推进量。

### 7.10 修订记录（2026-11-07）：工具结果的体积分流（超阈值只内联前一段；外部来源另存副本；回灌只走 messages）

**来源**：同日的两条反馈。① 内置工具（`read_file` / `grep_files` / `list_dir`…）读到大文件时，旧口径一律把正文外置——一份既能用原工具按 `offset` 重取、又没人会去第二轮翻的副本；② 外部来源（MCP）虽必须留存副本，但记录里一个字节都不留，模型下一轮只能靠系统提示词里的索引段知道"有这么个结果"，而它与 messages 里的正文是**两套口径**。

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| `TR-04`（超阈值一律外置） | 结果 > 内联阈值 → 正文外置，记录行只留 `artifact_size` + `summary` | **任何来源超阈值都只内联前 32 KB**（`truncated: true`）+ 截断说明：内置工具**不落副本**、说明写"完整内容未保存，要查看更多请重新调用该工具"；外部来源**另存副本**、说明写出副本路径（`read_file` 可取回），记录行再记 `artifact_size` + `summary` | 内置工具结果可**原样重取**，副本只污染临时空间；外部结果重取可能产生副作用或无法复现，**必须**留存，且模型应能在 messages 里就近看到路径 |
| `TR-05`（2 MB 落盘上限） | 所有超阈值结果受此上限约束 | **收窄为"外部来源的副本"**；`size` 恒为原始结果字节数，`size > artifact_size` 即副本被截断（不另设布尔字段） | 上限的作用是防病态大文件落盘；内置工具已无落盘动作 |
| `TR-08`（外置失败退化截断内联） | 仅"外置写失败"时截断内联 | **扩展为**「内置工具 / 外置能力缺失 / 外置写失败」共用同一路径；写失败时说明改回"未保存"并 **MUST NOT** 给出不存在的路径，`summary` 不落 | 三种情形对模型是同一件事（记录里只有前 32 KB）；写失败还给路径等于让模型去读一个不存在的文件 |
| `TR-20`（外置索引段，10 条） | 外置结果在 `systemExtra` 注入索引行（名称 · 体积 · 摘要 · 路径），最多 10 条 | **整条作废**：索引段删除，`TOOL_INDEX_MAX_ITEMS` / `ArtifactIndexItem` / `formatArtifactIndex` 一并移除 | 截断版已进 messages 且自带路径，索引段是同一事实的**第二套口径**；预算耗尽的结果改由占位行带路径（见 `TR-18`） |
| `TR-18`（预算回灌） | 只回灌内联结果原文 | **扩展**：外部来源的截断版走同一路径；被预算挤出的**占位行 MUST 带副本路径** | 删掉索引段后，占位行是模型唯一还能知道"可以 `read_file` 取回"的来源 |
| `TR-15`（卡片展示） | 外置结果展开才懒加载、已清理显示"已清理" | **改为**只展示记录里的 `inline_content`，**不拉取副本**；截断说明按有无副本分叉（未保存 / 副本在临时空间） | 记录里已有正文，拉 2 MB 全文只为看一眼既慢又重；摘要卡 + 一行说明足够，全文需要时让助手 `read_file` 分段读（2026-11-08 定稿） |
| §5.3 内联阈值 64 KB | 64 KB | **32 KB** | 128 KB 回灌预算下，64 KB 的两条大结果就能吃掉全部预算；32 KB 让预算覆盖更多条 |

**接口净减一个端点**：本次先让 `GET /api/threads/{id}/tool-calls/{call_id}` 失去前端调用方，随后在同日二次定稿中**删除该端点**（`TR-13` 作废，见 §6）。SSE 仍只透工具名与状态；`tool-events.jsonl` 无新字段（`inline_content` 在外部来源上也开始出现，属**语义扩展**，存量行无需迁移）。

**同日二次定稿（2026-11-08）**：卡片不再拉取副本——`TR-15` 收敛为"只展示记录里的正文"。前端删除整条装配链（`ChatPanel` / `MessageList` / `MessageBubble` / `ToolCallList` 的 `loadToolResult` 透传、`useChatPanel.onLoadToolResult`、`useThreads.toolCallResult`、`api/threads.toolCallResult` 与 `ToolCallResult` 类型），`useToolPanels` 的 `content` / `loading` / `expired` / `error` 四个字段一并移除（正文完全由 props 决定，不再有第二种来源）；后端删除该端点、`ToolEventStore.readArtifact()` 与 `ToolArtifactAccess.resolveVerified()`（写口 `write()` 保留，落盘行为不变）。**结果**：副本只有两个读者——模型（`read_file`）与临时空间清理策略，后端不再代读。

**代码结构（高内聚-低耦合）**：分流策略自 `tool-events.ts` 抽为纯函数 `domain/tool-result-split.ts`（`planSplit` / `planTruncatedInline`，不做 IO）；截断说明的**唯一实现**在 `tool-result.ts` 的 `withRecordTruncationNote`（有副本给路径 / 无副本说未保存）；`tool-context.ts` 只做"记录 → messages 片段"的投影，不再拼任何系统提示词段；同时移除已无引用的 `isArtifactFileName()`（路径推导与校验已由 `artifactRelPath()` + `FileAccess.resolveVerified` 承担）。

**未做（登记）**：① 不回溯重算存量记录——历史内置工具结果仍以副本形式留在临时空间，按既有清理策略自然回收；存量"外置但无 `inline_content`"的记录，前端仍走原「内容已被临时空间清理（原 X）」降级；② 不新增接口字段（`truncated` / `artifact_size` / `size` 已有，副本是否被上限截断由 `size > artifact_size` 推断）；③ 不调整 `READ_TRUNCATE_KB`（模型当轮拿到的仍是完整结果，本次只动**记录/回灌**这条线）；④ 回灌预算由此只能容纳约 4 条 32 KB 结果——接受该后果（`TOOL_REPLAY_BUDGET_BYTES` 可配置，需要时调大）。

### 7.11 修订记录（2026-11-26）：发送入口与运行生命周期的四处护栏

**来源**：一次针对 `POST /api/threads/:id/messages`（S1）的逐行复核。两条实测结论决定了修法：① Fastify 会把参数里的 `%2F` / `%5C` 解码回分隔符，`path.join` 再归一化 `..`；② Node ≥16 服务端 `req` 的 `close` 在**请求体读完**时就触发，客户端断开只体现在 `res` 上。

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| 会话标识（无规格条目） | 路由参数直接进 `threadDir()` 拼接 | **新增**：`^[A-Za-z0-9_-]{1,64}$` 断言落在 `threadDir()`（单点，34 处调用点共享）；不满足 → `400 THREAD_ID_INVALID` | 实测 `..%2F..%2Ffoo` 会解码成 `../../foo`，可读到并追加写其它数字人 / 其它用户的线程历史；断言放 domain 层，路由漏改一个入口也不破防 |
| `FR-026`（断连仅退订） | `req.raw.on('close', …)` | **改为** `reply.raw`（`infra/sse.ts` 的 `onSseDisconnect`，同时监听 `close` / `error`，清理幂等） | 挂 `req.raw` 时事件早已触发，监听器永不执行——"断连即退订"实际是死代码 |
| 关闭期的 `503` | 在 MCP 就绪之后判定 | **前移到配额占位之前** | 否则关闭期每个请求仍要取实例、白等一次 MCP 超时（默认 10s）才被拒，期间还占并发名额 |
| `DELETE /api/threads/:id` | `stop()` → 排空三个写入链 → 删目录 | **新增** `awaitIdle(threadId, 5000)`：等本轮真正收尾再排空、再删 | `stop()` 只是发 abort，finalize 之后的 tool-events / history 写入仍会 `mkdirSync`，留下没有 `meta.json` 的孤儿目录 |
| `hijack()` 之后 | 无错误出口 | **新增** try/catch：记 `sse.attach.failed`、`run.stop()`、`raw.end()` | 头可能已发出，改不了状态码；不能让"没人消费事件流"的 run 继续烧 token |
| `content` / `tool_tips` | 只有 `minLength`，条数不限 | `content` / `original_content` `maxLength: 32000`；`tool_tips` `maxItems: 5` + 服务端 `normalizeToolTips` | 此前仅靠全局 `bodyLimit` 兜底，一条超长粘贴会整段进历史与提示词；卡片侧本就有 5 条上限，请求侧不应更宽 |

**两侧同改**：前端新增 `MAX_MESSAGE_CHARS = 32000`（`api/messages.ts`）并在唯一发送链路 `useChatPanel.onSend` 本地拦截（超限提示、不发请求）；`api/types.ts` 的 `tool_tips` 注释同步。

**测试**：`thread-id-guard.spec.ts`、`sse-disconnect.spec.ts`、`run-manager-await-idle.spec.ts`、`next-actions-tool-tips.spec.ts`、`chat-guards.spec.ts`（含"穿越 id → 400 且不建目录""关服 → 503"），前端 `useChatPanel.attachmentOnly.spec.ts` 追加长度上限两例。

### 7.12 修订记录（2026-11-26）：等待提示改为全轮常驻

| 既有条目 | 原语义 | 修订后 | 理由 |
|---|---|---|---|
| `TR-65`（判据部分） | 正文为空 **或** 有 `running` 工具 **或** `stalled` 时才提示；工具全结束且正文非空时 **MUST NOT** 补提示 | **改为** `phase==='streaming'` 即常驻（`TR-68`），文案分档不变 | 用户口径是「对话没结束就不许有空档」；原口径的三条判据各能漏出一段数秒的空白 |
| `TR-65`（文案档位） | 无 running 时回落缺省「思考中」 | **新增一档**：正文非空且无 running、未静默 → 「正在生成…」 | 提示常驻后，「思考中」在正文已在长时会误导 |
| `MessageList.streamingMessage`（无规格条目） | 终结态（失败/中断）且正文为空 → 丢弃合成气泡 | **改为**仅失败轮丢弃；中断轮保留，以渲染「已停止生成 · 内容未保存」 | 中断轮在面板层没有任何提示位，丢弃后就是一片空白 |

**接口与数据零变更**：SSE 事件、`api/types.ts`、`agent-backend` 全部不动；改动仅前端展示层（`MessageBubble.vue` / `MessageList.vue` / `TypingIndicator.vue` 的注释与判据）及其组件测试。`TR-66` 的静默心跳、`TR-67` 的段序渲染均**保持**——它们各自解决不同的空档，本次只是把"显示条件"这一层收敛掉。

## 8. 宪章符合性

| 原则 | 落实 |
|---|---|
| 二（模块化，≤500 行） | 新增 `tool-result.ts` / `tool-events.ts` / `tool-context.ts` / `ToolCallList.vue`，均为单一职责；`run-manager.ts` 因本次改动触发门禁，按"抽纯函数"拆出 `run-events.ts`（事件类型）/ `run-impl.ts`（Run 实例）/ `message-format.ts`（消息标识与格式化），**603 → 495 行**，外部引用路径经 re-export 保持不变 |
| 三（测试完备） | 后端新增 24 例（`tool-events` 10 + `tool-context` 9 + 主链路 5），前端新增 20 例（卡片 10 + 会话恢复 10） |
| 五（数据一致性） | 追加经 per-thread 串行链；单行 append 原子；投影不落盘、单一权威源 |
| 七（契约两侧同改） | 后端 `routes/threads.ts` 与前端 `api/types.ts` + `api/threads.ts` 同批变更 |
| 九（优雅降级与可观测） | 落盘失败不阻断（TR-24）、正文过期降级（TR-25）、会话恢复失败静默（TR-26）、坏行告警、结构化日志 `tool-events.recover` |

**2026-10-08 增量（§4.6 折叠展示）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | **先**回写本规格（§4.6 / §7.1）与 [tasks.md](./tasks.md)，**再**改代码；接口零变更故 `contracts/` 无改动 |
| 二（模块化，≤500 行） | 查看态抽到 `frontend/src/composables/useToolPanels.ts`；计数、分组键、状态文案与"是否可展开"抽到 `frontend/src/utils/tool-calls.ts` 纯函数；摘要行与明细条目**共用同一套类名与纯函数**，规则单一来源 |
| 三（测试完备） | 组件测试改写 2 例、新增 7 例；新增 `useToolPanels.spec.ts` 与 `tool-calls.spec.ts`（该模块此前无同名测试，随本次改动补齐）；`src/utils/tool-calls.ts` 登记进模块覆盖率阈值清单 |
| 四（无障碍） | 摘要行为原生 `<button>`（Tab/Enter/Space 原生可用）+ `aria-expanded` / `aria-controls`，DOM id 用 `useId()` 保证同页多实例唯一；报错以**文本 + 颜色**双通道表达；不可展开的条目用 `disabled` 而非"静默无反应"；不引入动效（无需 `prefers-reduced-motion` 分支） |
| 五（性能） | 计数与"最新一条"走 `computed`（单次遍历）；明细区仅在展开时渲染；无新增网络请求 |
| 六（依赖控制） | 零新增依赖（不引折叠组件库） |
| 七（契约一致） | 无契约变更：`api/types.ts`、端点、SSE 事件均不动 |
| 九（优雅降级） | `running` 按语境分流为 `进行中` / `未完成`（不再假装正常）；运行中显式不可展开（不是静默无反应）；既有"已清理/加载失败可重试/截断"降级全部保留 |

**2026-10-10 增量（§4.7 视图链接）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | **先**回写本规格（§3 / §4.7 / §7.2 / §8 / §9.2）与 [plan.md](./plan.md) / [tasks.md](./tasks.md)，**再**改代码 |
| 二（模块化，≤500 行） | 新增纯函数模块 `frontend/src/utils/view-link.ts`（单一职责：字段判定 + 值归一化）；渲染改动集中在 `ProducedJsonView.vue`（278 → 约 320 行）；**同一规则只有一处实现**（`TR-42`） |
| 三（测试完备） | 新增 `view-link.spec.ts`（同名测试，含两条不变式）；`ProducedJsonView.spec.ts` 追加渲染用例；新模块登记进 `vite.config.ts` 模块阈值清单（80%）；无端点变更故无缺集成测试 |
| 四（无障碍） | 用**原生 `<a href>`**（读屏可识别为链接、Tab/Enter 原生可用）；下划线 + 链接色**双通道**表达（不只靠颜色）；新窗口带 `rel="noopener noreferrer"` |
| 五（性能） | 链接判定走 `computed`，不在模板中重复计算（`TR-42`） |
| 六（依赖控制） | 零新增依赖（`URL` 与正则的原生能力） |
| 七（契约两侧同改） | 无端点与 `api/types.ts` 变更；唯一跨侧文档增量为 `异步MCP服务接入约定.md` §4.7（同批更新） |
| 八（简单可控） | 门禁仍是 `npm run lint / typecheck / test:coverage / build` 单条入口 |
| 九（优雅降级） | 形态不匹配 → 按普通文本渲染（判定与理由见 §4.7 末段）；**不新增静默吞错**：纯函数返回 `null` 表达"非链接形态"，不是异常 |

**2026-10-10 增量（§4.8 同步侧视图入口）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | **先**回写本规格（§3 / §4.8 / §5.1 / §5.3 / §6 / §7.3 / §8 / §9.3）与 [plan.md](./plan.md) / [tasks.md](./tasks.md)，**再**改代码 |
| 二（模块化，≤500 行） | 后端新增纯函数模块 `agent-backend/src/domain/view-links.ts`（175 行，单一职责：抽取 + 形态卫生）；前端新增 `MessageViewLinks.vue`（146 行，单一职责：入口行渲染）；归一化与去重仍只在 `frontend/src/utils/view-link.ts`（173 行）一处；`ToolCallList.vue`（428 行）的结构化分支复用既有 `ProducedJsonView` 与 `parseProducedContent`，**未新增第二套解析实现**；触及的 `api/types.ts` 为 489 行（≤500，但已接近上限，登记为后续拆分观察项） |
| 三（测试完备） | 后端新增 26 例（`view-links.spec.ts` 21 + `tool-events.spec.ts` 5，两者均同名同目录）；前端新增 41 例（`view-link.spec.ts` +14、`tool-calls.spec.ts` +5、`ToolCallList.spec.ts` +5，以及新增 `MessageViewLinks.spec.ts` 12 与 `MessageBubble.viewLinks.spec.ts` 5）；`src/domain/view-links.ts` 登记进后端模块覆盖率阈值清单（80%） |
| 四（无障碍） | 入口为**原生 `<a href>`**（读屏识别为链接、Tab/Enter 原生可用）+ `rel="noopener noreferrer"`；可点性**不只靠颜色**（边框 + 悬停 + `:focus-visible` 焦点环）；溢出按钮为原生 `<button>` 且带 `aria-expanded`，折叠条数以文本明示（不静默丢弃） |
| 五（性能与数据一致性） | 抽取只发生在**落盘那一跳**（写行时一次），读取只做结构校验；前端 `collectToolViewLinks` / `toViewLinkEntries` 均走 `computed`（渲染路径不重复计算）；`ToolCallList` 只解析**已展开**的卡片（不为折叠卡片付 `JSON.parse` 成本）；`view_links` 与正文分离存放，回灌负载不变（`TR-18` 语义保持） |
| 六（依赖治理） | 零新增依赖（两侧 `package.json` 未变） |
| 七（接口契约两侧同改） | 后端 `routes/threads.ts` 的 `tool_call` 序列化与前端 `api/types.ts` / `utils/tool-calls.ts` **同批**变更；跨侧文档 `异步MCP服务接入约定.md` §4.7 同批更新 |
| 八（简单可控） | 门禁仍是单条入口：后端 `npm run test:coverage`；前端 `npm run lint / typecheck / test:coverage / build` |
| 九（优雅降级与可观测） | 抽取失败一律 `undefined`：**不写字段、不抛错、不打日志**（表达"没有可识别的视图链接"，不是"出错了"）；落盘行的坏结构经白名单校验后丢弃；值形态非法由前端丢弃且**不产生入口**（绝不产生"点不开的链接"）；"服务没给名字"与"名称脏"两种情形都退化为**显示地址**（信息不缺失，仅少了一个更友好的称呼） |

**2026-10-12 增量（§4.9 MCP 结果文本口径）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | **先**回写本规格（§4.9 `TR-49`~`TR-52` / §5.1 口径 / §7.4 修订记录 / §8 / §9.4）与 [plan.md](./plan.md) §13 / [tasks.md](./tasks.md)，**再**改代码；跨侧文档 `异步MCP服务接入约定.md` §4.7 同批追加 |
| 二（模块化，≤500 行） | 新增纯函数模块 `agent-backend/src/infra/mcp/mcp-result-text.ts`（137 行，单一职责：形状分发 + 被跳过块上报 + 历史信封解包）；文本生成规则仍**只有一处实现**（`domain/tool-result.ts` 的 `serializeToolResult`）；`mcp-tool-adapter.ts` 为**既有超限文件**（532 行，在 [tasks.md](./tasks.md) 已登记拆件），本次仅净 +3 行（1 行 import + 2 行接线）、新逻辑不堆进去 |
| 三（测试完备） | 新增同名测试 `tests/unit/mcp-result-text.spec.ts`（17 例：形状分发 / JSON 兜底 / 上报 / 信封解包 / **适配器端到端回归**——`viewUrl` 可抽出）；新模块登记进 `vitest.config.ts` 模块阈值清单（80%）；无端点变更故无缺集成测试 |
| 六（依赖治理） | 零新增依赖（复用 `pino` 类型与既有 `serializeToolResult`） |
| 七（接口契约两侧同改） | **无契约变更**：字段与类型不动，前端零改动；跨侧文档增量已在同批落盘 |
| 八（简单可控） | 补齐后端缺失的 `typecheck` 门禁脚本（`tsc --noEmit`），四侧门禁口径对齐；回填脚本**默认干跑**、`--apply` 才写、失败非零退出码 |
| 九（优雅降级与可观测） | 降级**用户可感知**：不支持的块在结果文本里以 `[不支持的块类型 X]` 显式占位，不假装正常；同时记结构化 `warn`（`mcp.result.block_unsupported`，含 service/tool/block_type），不静默吞错；`view-links.ts` 的"返回 `undefined` 不算异常"判定原样保留 |
| 五（数据一致性） | 回填写盘走"临时文件 + 原子改名"，失败保持原文件不变；只改 `view_links` 一个字段，未改动行逐字节原样；重复执行幂等（已有字段的行不动） |

**2026-10-15 增量（§4.10 LLM 失败的有界重试与可诊断）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | **先**回写本规格（§4.10 / §6 / §7.5 / §8 / §9.5）与 [plan.md](./plan.md) / [tasks.md](./tasks.md) + [`runtime-api-delta.md` §19 R20](../../001-digital-human-platform/contracts/runtime-api-delta.md)，**再**改代码 |
| 二（模块化，≤500 行） | 新增纯函数模块 `agent-backend/src/domain/llm-error.ts`（单一职责：上游报文 → 错误码 + 诊断字段），`infra` 两处调用点（`pi-ai-provider.ts` / `agent-loop.ts`）共用同一实现；前端诊断行由纯函数 `formatErrorDiagnostics()` 生成（唯一实现）；改动文件行数实测见 §9.5 |
| 三（测试完备） | 后端新增 `tests/unit/llm-error.spec.ts`（分类逐类 + 边界）、重试接线用例（假 provider：503×2 → 200 只发 3 次 / 不可重试只发 1 次 / 重试中 `abort`）、`run-finalize` 的日志与字段断言；前端新增文案与诊断行单测、`ErrorNotice` 组件用例、失败轮可重试的 composable 用例 |
| 四（无障碍） | 诊断信息是**文本 + 颜色**双通道（不只靠颜色）；`ErrorNotice` 根 `role="alert"` 保持；新按钮沿用原生 `<button>`（Tab/Enter 原生可用） |
| 五（性能） | 分类是纯字符串/JSON 解析，只在**失败收尾那一刻**执行一次；诊断行由 `computed` 生成，不在模板里重复计算；重试不引入轮询 |
| 六（依赖治理） | **零新增依赖**：重试复用 `pi-ai` 既有 `retryProviderRequest`；分类只用平台原生 `JSON` / `RegExp`；配置只加两个 `.env` 标量 |
| 七（契约两侧同改） | 契约（[`runtime-api-delta.md` §19](../../001-digital-human-platform/contracts/runtime-api-delta.md)）+ 前端类型（`api/types.ts` 的 `ErrorInfo`）+ 后端类型（`types.ts` 的 `LlmEvent.error` / `HistoryMessage.error`）+ 测试**同批**变更 |
| 八（简单可控） | 门禁仍是单条入口：后端 `npm run typecheck / lint / test:all`；前端 `npm run lint / typecheck / test:coverage / build` |
| 九（优雅降级与可观测） | 重试**有界**（默认 2 次、单次等待 ≤15s、总尝试 ≤3、可被「停止」打断）；重试期间用户看到既有流式等待态（既不是无反馈，也不假装正常）；原始错误**进结构化日志**（`llm.call.failed`，含上游状态码与 `request_id`），需人工介入的两类带 `alert: true`；用户侧给可行动文案 + 诊断行，**不**展示上游原文（不泄漏 provider 内部信息） |

**2026-10-18 增量（§4.11 MCP 预热与发送前就绪门）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | 规格落点：本规格（§4.11 `TR-59`~`TR-63` / §6 / §7.6 / §8 / §9.6）+ [tasks.md](./tasks.md) + [`runtime-api-delta.md` §20 R21](../../001-digital-human-platform/contracts/runtime-api-delta.md) + 根 `README.md` 运行参数表。**⚠️ 顺序偏离**：本次规格与代码**同批落盘**（未做到"先规格后代码"），偏离原因、逐条核对结果与"不得作为先例"的约束见 §7.6 末段 |
| 二（模块化，≤500 行） | 等待逻辑独立成 `frontend/src/composables/useMcpReadyGate.ts`（工厂 + 注入包装，便于单测）；`useChatPanel.ts` 仅 +5 行（**499 行**，未越门禁）；后端落点都在既有单一职责文件内（`mcp-manager` / `agent-factory` / `routes/agents` / `routes/chat`），**未新增第二套状态口径**（`statusOf` 仍是唯一状态实现） |
| 三（测试完备） | 后端新增 7 例（`mcp-manager.spec` 超时/迟到关闭/落定 5 例 + 新集成 `agent-mcp-warm.spec` 5 例）；前端新增 13 例（`useMcpReadyGate.spec` 5 + `useAgents.spec` 5 + `useChatPanel.retry.spec` 门 4）；`useMcpReadyGate.ts` 登记模块覆盖率阈值 |
| 四（无障碍） | 等待态用 `role="status"` 文本提示（不只靠颜色/动画），并同时禁用两个发送入口（不是"点了没反应"） |
| 五（性能与数据一致性） | 稳态（已落定）等待为**零成本**（不发请求、不轮询）；仅在"点击发送且仍有灰"的窗口内兜底轮询（500ms、上限 10s）；SSE 仍是常态通道 |
| 六（依赖治理） | 零新增依赖；新增 1 个 `.env` 标量（`MCP_CONNECT_TIMEOUT_MS`） |
| 七（契约两侧同改） | 新端点契约（`runtime-api-delta.md` §20）+ 后端路由 + 前端 `api/agents.ts`（`warmMcp`）+ 测试**同批**；`api/types.ts` **零新增类型**（复用 `CurrentMcpResponse`） |
| 八（简单可控） | 门禁仍是单条入口：后端 `npm run typecheck / lint / test:all`；前端 `npm run lint / typecheck / test:coverage / build` |
| 九（优雅降级与可观测） | 等待**有界**（建连 10s / 前端 10s），超时一律**降级放行**并让用户可感知（提示"本轮可能缺少相关工具"）；原始原因落结构化日志（`mcp.warm.failed` / `mcp.warm.timeout` / `mcp.ready.timeout` / `mcp.ready.error`），不静默吞错；红色（failed）视为"已有结论"照常提交 |

**2026-10-20 增量（§4.7 点击口径修订）的宪章落实**：

| 原则 | 落实 |
|---|---|
| 一（规格驱动） | **先**回写本规格（§4.7 `TR-40` + 修订说明 / §4.8 表述收窄 / §7.7 / §9.2 旧条目注记 / §9.7 / 本节），**再**改代码 |
| 二（模块化，≤500 行） | 归一化与跳转目标的构造仍只在 `utils/view-link.ts`（`toViewLinkTarget` 复用）；组件只加"派发 / 透传"，**未新增第二套同源判定**（仍是 `usePreview.openView` 唯一实现） |
| 三（测试完备） | 4 个改动组件各补 1~3 例（共 6 例）：派发与载荷、递归上抛、修饰键放行、铃铛先关弹窗、工具卡片与气泡透传 |
| 四（无障碍） | 仍是原生 `<a href>`（读屏识别为链接、Tab/Enter 可用）；修饰键与中键保留"新标签"这一标准预期，不劫持用户明确意图 |
| 五（性能与数据一致性） | 点击路径零新增请求（仅在既有 `openView` 里做一次预检，与本条链路此前一致）；无残留状态（铃铛关面板即清正文） |
| 六（依赖治理） | 零新增依赖 |
| 七（契约两侧同改） | **无契约变更**（`view_links`、`api/types.ts`、端点、SSE 均不动）；`open-view` 是组件内事件，沿用 `TR-47` 已有的 `ViewLinkTarget` 契约 |
| 九（优雅降级与可观测） | 异源 / 预检失败仍降级为新标签页（用户可感知，不是"点了没反应"）；组件不自行探测监听方，`TR-40` 明文约束该分支只在**已接 `open-view`** 的两处装配点使用（避免出现"点了没反应"的死链） |

## 9. 验收清单

- [x] 刷新页面后，历史消息展示工具卡片（内联内容可直接展开）
- [x] 大结果点开才拉取；正文被清理时卡片降级不报错
- [x] 下一轮 prompt 含上一轮短结果原文（2026-11-07 前的口径是"大结果只在 systemPrompt 留一行索引"，该索引段已于同日删除，见 §7.10 / §9.8）
- [x] `history.jsonl` 内容与改动前一致（无工具痕迹、无回灌痕迹）
- [x] 多用户/多会话隔离：路径从鉴权身份推导，恶意 `call_id` 无法越权
- [x] 刷新后自动回到原会话；会话已删除时静默回空态
- [x] 后端 265 单测、29 集成测试全绿；前端 322 测试全绿；两侧 lint 与 `tsc` / `vue-tsc` 通过

### 9.1 2026-10-08 增量验收清单

- [x] 一轮多次调用时，聊天区只显示一行摘要（最新一次调用）+ 计数（含报错数）；点摘要行才展开明细
- [x] 明细按时间正序（最早在上）列出本轮全部调用；每条仍可展开自己的结果（含懒加载与降级）
- [x] 运行中的调用不可展开（无"展开"字样）；历史里中途退出、只有开始行的记录显示"未完成"
- [x] 展开态在回答结束（流式 → 历史交接）后保持，且不重复请求外置正文
- [x] 只有 1 次调用时行为与改版前一致（不设折叠层）
- [x] 测试与覆盖率门禁全绿（33 文件 / 425 用例；两个新模块阈值与上调后的全局地板均通过）、`vite build` 成功
- [ ] `npm run lint` / `npm run typecheck` 全绿——**卡在存量问题上**（详见 [tasks.md](./tasks.md) T015：99 errors / 34 warnings 与 7 条 `TS6133`，全部落在本次未改动的文件里；本次改动文件单独检查为 0 问题）

### 9.2 2026-10-10 增量验收清单

- [x] 铃铛里点开某条产出，正文里 `viewUrl` 值为**无前缀的相对路径**（如 `/datasource/…/xlsx`）时，该值显示为**可点击链接**（组件测试：对象行 / 嵌套 / 表格单元格各 1 例）。**2026-10-20 起**点击口径改为同源进右侧面板（见 §9.7），不再是"一律新窗口"
- [x] 值**已带** `http://` / `https://` 前缀时**原样**跳转（MUST NOT 被二次拼接）——组件测试断言 `href` 与值完全一致，单测覆盖协议大小写
- [x] 值非法（`//host/…`、无前导 `/`、`javascript:`）时按**普通文本**显示：不产生链接、不抛错（单测 8 类拒绝形态 + 组件测试 3 例）
- [x] 正文无 `viewUrl` / 非 JSON / 超 256K 字符时渲染与改动前**一致**（回归用例：普通对象无链接且键列表不变；超 256K 走既有原始文本与逃生舱路径）
- [x] 对象行、嵌套对象、对象数组表格单元格里的 `viewUrl` 都能点；非 `viewUrl` 字段（如 `path: "/api/x"`）**不**被链接化（用例各 1 条）
- [x] 测试与覆盖率门禁通过：**35 文件 / 478 用例全绿**；`view-link.ts` 语句 96.29 / 分支 89.65 / 函数 100 / 行 100（≥80%）；全局地板 50.66 / 57.93 / 41.09 / 49.43 ≥ 48 / 55 / 38 / 47；改动文件最大 **298 行**（≤500）；**无新增依赖**；无端点与前端类型契约变更
- [x] 构建与静态检查：`npx vite build` 退出码 0；本次 5 个改动文件 `eslint` **0 问题**；`typecheck` 仅剩**存量**报错（`src/router/index.ts`、`src/views/datapage/*`、`src/views/demo/*`，均非本次改动文件，沿 [tasks.md](./tasks.md) T015 口径）

### 9.3 2026-10-10 增量验收清单（同步侧视图入口）

- [x] 工具结果正文里带 `viewUrl` 时，**回答正文之后**出现入口行；地址为**当前页面入口 + 值**（组件测试断言 `origin` 拼接，不硬编码主机）
- [x] 结果**超过内联阈值被外置**时入口**照样出现**（值已在 `view_links` sidecar 里，不必先加载外置正文）——单测：`content` 缺席而 `viewLinks` 有值
- [x] 服务给了 `viewUrlName` 时显示名称、悬停给「名称 — 完整地址」；**没给名字时显示地址**（中段省略，首尾都保留），**不推断、不编号占位**
- [x] 一条回答里多个工具调用给出的地址**合并去重**；同一地址重复出现时名称取**首个非空值**（首个已给名称不被后面的空名称抹掉）
- [x] 值非法（`//host/…`、无前导 `/`、`javascript:` 等）**不产生入口**——绝不渲染"点不开的链接"；全是非法形态时**整行不渲染**（无 DOM 即无间距）
- [x] 流式期不出现入口行（转写中的轮次没有工具结果）；正文没有 `viewUrl`、非 JSON、>256K 字符时行为与改动前**一致**（后端不写字段、前端无入口行、DOM 无变化）
- [x] 落盘行里的 `view_links` 消费前经**白名单结构校验**：混入非法项只留合法项，一条都不合法则整段丢弃（等价于没有视图链接）
- [x] `view_links` **不进上下文回灌**：回灌内容仍只由 `inline_content` 决定，128KB 预算不变
- [x] 工具卡片结果正文：可解析为对象/数组时**结构化展示**（与产出弹窗同构），并可一键切回**原始 JSON**；非 JSON / 标量 / 超 256K 回落 `<pre>` 原文（四种既有降级态不变）
- [x] 测试与覆盖率门禁通过：后端 **39 文件 / 497 用例全绿**（新增 `view-links.spec.ts` 21 例；`view-links.ts` 语句 100 / 分支 97.91 / 函数 100 / 行 100 ≥ 80）；前端 **37 文件 / 519 用例全绿**（较上一版 +2 文件 / +41 例；`view-link.ts` 98.11 / 94.33 / 100 / 100、`tool-calls.ts` 100 / 94.44 / 100 / 100、`useToolPanels.ts` 全 100；全局地板实测 51.39 / 58.93 / 41.82 / 50.13 ≥ 48 / 55 / 38 / 47）
- [x] 硬门禁：源码与测试文件最大 **436 行**（`ToolCallList.spec.ts` / `tool-events.ts`，均 ≤500；本次新增源文件最大 `view-links.ts` 175 行、`MessageViewLinks.vue` 146 行）；**无新增依赖**（两侧 `package.json` 未变）
- [x] 静态检查：本次改动文件 `eslint` 两侧均 **0 问题**；后端 `tsc --noEmit` 退出码 0；前端 `npx vite build` 退出码 0；`vue-tsc` 仅剩 **11 条存量报错**（`src/router/index.ts`、`src/views/datapage/task-result.vue`、`src/views/demo/**`，均非本次改动文件，沿 [tasks.md](./tasks.md) T015 口径）
- [ ] `npm run lint` / `npm run typecheck` 全绿——**仍卡在存量问题上**（同上，沿用 T015 口径；本次改动文件单独检查为 0 问题）

> 附：`docs/viewurl-chat-demo.html`（1093 行）是本次为确认"入口行落点与观感"而做的**独立静态演示页**（双击即开、不接任何接口、不参与构建与门禁），不适用源码 ≤500 行的硬门禁；其中字段名用的是设计期的 `view_urls`，与落地字段 `view_links` 不一致，**以本规格为准**。

### 9.4 验收清单（2026-10-12 增量：MCP 工具结果文本口径）

**功能（`TR-49`~`TR-51`）**

- [x] 对象结果（`{content:[{type:'text',text}]}`）→ 结果文本 == 服务正文 JSON 本身：**不含 `isError`、不含被转义的内层引号**（适配器端到端断言）
- [x] 同一份结果文本交给 `extractViewLinks()` → 抽出 `viewUrl`（**回归本次 bug**：`hd-algorithm__hd_algorithm_input_parser` 场景单测化）
- [x] 多块 text 用 `\n` 拼接；`image` 块 → `[图片 mime ~体积]` 占位，**base64 不出现在结果文本里**
- [x] 空 `content` / `content` 非数组 / 非 content 对象 → JSON 兜底（不丢信息）
- [x] 字符串结果 → 原样返回（旧行为不变，`mcp-tool-adapter` 既有用例全绿）
- [x] `audio` / `resource_link` / 非字符串 text 块 → 记结构化 `warn`（`event: 'mcp.result.block_unsupported'`，含 `service` / `tool` / `block_type`）；无日志落点时不扫描、不告警
- [x] 文本生成规则**只有一处实现**：`mcp-result-text.ts` 不含任何拼块 / 占位 / 兜底逻辑（全部委托 `serializeToolResult`）

**历史回填（`TR-52`）**

- [x] 干跑（默认）：逐条列出将改动项，**不写盘**
- [x] `--apply`：本机 `.opt-agent` 命中 **1 行**（`b5aa7eba…` / `call_00_9kG2Qz6BGaXxg8KJod4u1418`）并原子写回
- [x] 重跑 → 待回填 **0 行**、已有 `view_links` **1 行**（幂等）
- [x] 无 `.tmp` 残留；该文件总行数不变，未命中行逐字节原样
- [x] 根目录不存在时**非零退出码**结束

**门禁（宪章原则八 + 硬门禁）**

- [x] `npm run typecheck`（**新增脚本**，`tsc --noEmit`）/ `npm run lint` / `npm run build` 三者退出码 **0**
- [x] 后端测试 **40 文件 / 514 用例全绿**（`npm run test:all`：单测 + 端点集成）
- [x] 覆盖率：新模块 `src/infra/mcp/mcp-result-text.ts` = **95.34 / 86.11 / 100 / 100**（≥80% 阈值）；`src/domain/view-links.ts` = 100 / 97.91 / 100 / 100（**未变**）；全局地板 67.62 / 63.2 / 67.41 / 69.37，**未下调**
- [x] 单文件 ≤500 行：本增量新增最大 250 行（测试）/ 199 行（脚本）/ 137 行（模块）；`src/infra/mcp/mcp-tool-adapter.ts` 532 行属**既有超限**（本次仅 +3 行接线，未借机重构）
- [x] **零新增依赖**；`package.json` 仅新增 `typecheck` 脚本
- [x] 前端**零改动**，但仍跑一遍回归确认不破坏既有功能：`frontend/npm run test` **43 文件 / 562 用例全绿**
- [x] 真实结果端到端复核：用本次实踩的 `hd-algorithm__hd_algorithm_input_parser` 返回值（信封形状）跑修复后实现 → 结果文本 = 业务 JSON，`extractViewLinks()` 抽出 `/datapage/production-line-electricity?…`
- [x] 前端、`contracts/`、端点、SSE、`api/types.ts` 零改动

### 9.5 验收清单（2026-10-15 增量：LLM 失败的有界重试与可诊断）

**功能（`TR-53`~`TR-58`）**

- [ ] 503×2 → 200：假 provider 断言 `streamSimple` 只被调用 **3 次**且最终成功（`LLM_MAX_RETRIES=2`）
- [ ] `LLM_MAX_RETRIES=0` 时不重试；不可重试错误（400/401）只尝试 1 次；重试等待期间 `abort` → 立即停止且按 `ABORTED` 收尾
- [ ] 分类逐类断言：5xx→`LLM_UNAVAILABLE`、429→`LLM_RATE_LIMITED`、402→`LLM_INSUFFICIENT_BALANCE`、401/403→`LLM_UNAUTHORIZED`、400+上下文特征→`LLM_CONTEXT_TOO_LONG`、其余→`LLM_ERROR`（含"无状态码 / 非 JSON 体 / 抛出带 `status` 的 `Error`"三种边界）
- [ ] 真样本回归：本机 2026-10-15 的 `503 Service is too busy` 报文 → `upstream_status=503`、`upstream_type=service_unavailable_error`、`request_id` 可解析；SSE `error` 与失败轮落盘行**同形**
- [ ] 日志：`llm.call.failed` 字段齐备（`code` / `upstream_status` / `upstream_type` / `request_id` / `provider` / `model` / 截断 `message` + `user_id` / `thread_id` / `agent_name`）；仅 `LLM_INSUFFICIENT_BALANCE` / `LLM_UNAUTHORIZED` 带 `alert: true`；无 logger 时不抛错、不影响收尾
- [ ] 前端：每个新码都有中文文案；诊断行在"三字段齐全 / 部分齐全 / 全缺"三种情形分别渲染与省略
- [ ] 失败轮后「重试本轮」可用且**真正重发**（走 `onSend` 全链路）；不可重试的失败仍是「重新获取」；中断轮既有行为不变
- [ ] 回归不变：`LLM_ERROR` 兜底语义、`ABORTED` 中断语义（本轮不落盘、token 照记）、失败轮落盘（`status:'failed'` + `error` + `usage` + 工具记录）逐字不变

**门禁（宪章原则八 + 硬门禁）**

- [ ] （实测值见 [tasks.md](./tasks.md) 对应任务）后端 `npm run typecheck` / `lint` / `test:all` 与覆盖率全绿
- [ ] （实测值见 [tasks.md](./tasks.md) 对应任务）前端 `npm run lint` / `typecheck` / `test:coverage` / `build` 全绿
- [ ] （实测值见 [tasks.md](./tasks.md) 对应任务）单文件 ≤500 行；**零新增依赖**

### 9.6 验收清单（2026-10-18 增量：MCP 预热与发送前就绪门）

**功能（`TR-59`~`TR-63`）**

- [x] 新登录 / 切换数字人后不再恒灰：`loadCurrent` 末尾自动预热 → SSE 推送落定结果（集成：预热返回非 `unknown`）
- [x] `GET .../mcp` 仍纯只读：未预热时查询**不建实例**（集成用例断言池为空）
- [x] 预热幂等：重复预热命中同一实例（集成用例断言对象同一）
- [x] 建连挂起 → 到 `MCP_CONNECT_TIMEOUT_MS` 判 `failed` 并推送；迟到连接被关闭（单测 2 例）
- [x] 发消息前有界等待：已落定立即返回；未落定等出结果后工具齐全；超时降级继续且记 `mcp.ready.timeout`（`chat.ts`）
- [x] 前端发送前门：有灰 → 先等再提交；无灰 → 零等待；等待中重复点击只发一次；超时 → 提交 + 提示（`useChatPanel` 4 例）
- [x] 快照归属校验：别的数字人的 SSE 快照被丢弃；切换后不残留旧结果（`useAgents` 2 例）
- [x] 等待态可见：显示"正在连接 MCP 服务…"并禁用输入与两个发送入口（组件层）

**门禁（宪章原则八 + 硬门禁）**

- [x] 后端 `npm run typecheck` / `lint` / `test:all` 全绿（58 个测试文件，含新增 `agent-mcp-warm.spec.ts`）
- [x] 前端 `npm run lint` / `typecheck` / `test:coverage` 全绿（80 个测试文件；`useMcpReadyGate.ts` 已登记模块阈值）
- [x] `useChatPanel.ts` 499 行（≤500）；**零新增依赖**

### 9.7 验收清单（2026-10-20 增量：结构化视图 `viewUrl` 的点击口径）

**功能（`TR-40` 2026-10-20 修订）**

- [ ] 铃铛点开某条产出 → 正文里的**同源** `viewUrl` 点击后：弹窗关闭、右侧面板以 iframe 渲染（可放大）；异源 / 预检失败仍新标签页
- [ ] 工具卡片展开 → 结果正文里的 `viewUrl` 点击后表现同上（经 `ToolCallList` → `MessageBubble` → `MessageList` → `ChatPanel` 透传）
- [ ] 任意层级（对象行 / 嵌套对象 / 表格单元格）的 `viewUrl` 都走同一出口（递归实例逐层上抛）
- [ ] `href` / `target="_blank"` 保留：复制链接与中键新标签不受影响；Ctrl / Cmd / Shift / Alt 点击**不被拦截**
- [ ] 「按原始 JSON 查看」模式仍是 `<pre>` 纯文本（`viewUrl` 不链接化）；铃铛列表行仍无入口（sidecar 未下发）
- [ ] 无 `viewUrl` / 值非法 / 非 JSON 时渲染与改动前一致（`TR-43` 回归不变）

**门禁（宪章原则八 + 硬门禁）**

- [x] 组件测试：`ProducedJsonView` +3（点击派发 / 修饰键放行 / 表格单元格）、`ProducedBell` +1（先关弹窗再上报）、`ToolCallList` +1（透传）、`MessageBubble` +1（工具卡片链路）
- [x] 后端零改动（`viewUrl` 抽取、落盘、下发、`api/types.ts` 均不动）；**零新增依赖**
- [x] 改动文件 ≤500 行；前端 `lint` / `typecheck` / `test` 全绿

### 9.8 验收清单（2026-11-07 增量：工具结果的体积分流）

**功能（`TR-04` / `TR-05` / `TR-08` / `TR-15` / `TR-18` / `TR-20` 作废 / `TR-21`，见 §7.10）**

- [x] 结果 ≤ 内联阈值 → 原文内联；**恰好等于阈值**仍内联（判据是 `≤`）
- [x] 内置工具超阈值 → 截断版内联 + 说明「完整内容未保存，要查看更多请重新调用该工具」，`truncated: true`，临时空间**无文件**、`artifact_size` 缺席、说明不含路径（`tool-result-split.spec.ts` / `tool-events.spec.ts`）
- [x] MCP 等外部来源超阈值 → 截断版内联（**说明含副本路径**）+ 副本外置，`size` 为原始字节、`artifact_size` 为落盘字节、`summary` 齐备；副本可全量读回（`tool-events.spec.ts`）
- [x] 副本超 2 MB → `artifact_size` 恰为上限且 `size` 更大（前端据此提示"已按单条上限截断"）
- [x] 外置能力未装配 / 写失败 → 截断内联且说明改为「未保存」、**不含** `临时空间/` 路径、`summary` 不落（`tool-result-split.spec.ts` / `tool-events.spec.ts`）
- [x] 回灌只走 messages：外部来源的截断版与内置工具同路径；被预算挤出的外置占位**带副本路径**，内置占位不带（`tool-context.spec.ts`）
- [x] `systemExtra` 不含任何工具结果段（索引段删除）：主链路用例断言截断说明与副本路径都不出现在 `systemExtra`（`run-manager-tool-events.spec.ts`）
- [x] 前端：卡片**只展示记录里的正文**，展开不发起任何请求；内置与外部来源各一例（`ToolCallList.truncated.spec.ts` 2 例）；有副本的旧数据（无 `inline_content`）显示"无结果内容"，不报错
- [x] 提示文案的唯一判据是纯函数 `utils/tool-result-hint.ts`，三种情形逐条单测（未截断 / 未保存 / 副本在临时空间）
- [x] 前端装配链不再有"结果加载器"：`ChatPanel` → `MessageList` → `MessageBubble` → `ToolCallList` 均无 `loadToolResult`；`useToolPanels` 只剩 `open` / `raw`
- [x] `TOOL_INLINE_MAX_BYTES ≤ TOOL_REPLAY_BUDGET_BYTES` 不变式仍成立（`tool-context.spec.ts`）

**门禁（宪章原则八 + 硬门禁）**

- [x] 后端 `npm run typecheck` / `lint` / `test:all` 全绿（92 个测试文件 / 1195 例）
- [x] 前端 `npm run lint`（0 error，5 条既有 warning 属甘特图）/ `typecheck` / `test` 全绿（114 个文件 / 1310 例）
- [x] Prettier 格式检查全绿（两侧改动文件）
- [x] 改动文件均 ≤500 行（`ToolCallList.vue` 480；提示判定抽为 `utils/tool-result-hint.ts` 后回到门禁内）；**零新增依赖**
- [x] 接口**净减一个端点**：`GET /tool-calls/{call_id}` 删除（`TR-13` 作废），无新字段（`inline_content` 在外部来源开始出现属语义扩展）；`routes/threads.ts` 已无该路由，`readArtifact` / `resolveVerified` 零残留（lint + typecheck 守护），后端测试随之少 1 例

## 10. 增量登记（2026-10-08）：运行可恢复与跨服务追溯（**未实施**）

> **来源**：[docs/architecture/review-2026-10-08.md](../../docs/architecture/review-2026-10-08.md)（第一性原理复盘）。
> **状态**：以下为**登记项**，不含任何实现；对应复盘的 P1。规格先行，实施时按 `TR-37`~`TR-39` 验收。

- **TR-37**: **运行事件日志（run journal）**：一轮运行的每次状态变更 MUST **追加**写入 `users/{uid}/threads/{thread_id}/run.jsonl`（复用既有 JSONL 写法、per-thread 串行链与坏行告警口径），事件至少含 `run_started` / `tool_call` / `tool_end` / `interaction_pending` / `interaction_resolved` / `text` / `run_finished` / `run_aborted`。**理由**：当前"一轮运行"只存在于进程内存（`run-manager` 的 `active` 表、SSE 订阅、`interaction-gate` 挂起项），进程重启即在途轮与挂起确认全部丢失；而 `history.jsonl` 只记已完成的轮。
- **TR-38**: **恢复语义**：启动或首次访问时 MUST 能依据 run journal 恢复——①未闭合的 run MUST 呈现为**终态**（`未完成`，与 `TR-33` 同一判据，MUST NOT 显示"进行中"）；②未决的 HITL 挂起项 MUST 可重建（用户重开会话仍可见待确认）；③已落盘历史 MUST 不受影响。内存 run 表由此降级为"本地执行器缓存"，MUST NOT 再作为权威状态。
- **TR-39**: **流式事件可续传**：SSE 消费端 MUST 能以**事件游标**（如 `?since=<seq>` 或 `Last-Event-ID`）从 run journal 增量续拉，使**多实例**部署下任一实例都能推进同一轮；事件 MUST 携带序号与 `trace_id`。MUST NOT 把"只有创建它的那个进程能推"当作唯一路径。

**实施后验收判据**：①重启后：在途轮显示 `未完成`、挂起确认可继续、历史不损；②起两个实例：中断 / 确认 / HITL 在任一实例均生效；③外置正文不重复请求（`TR-36` 语义保持）。
