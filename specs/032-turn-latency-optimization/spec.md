# 032 一轮对话的延迟可观测性与装配优化

- 状态：实现中
- 创建：2026-12-01
- 关联：002-conversation-runtime（MCP 预热与就绪门）、028-task-planning、027 改写

## 1. 背景与问题

一轮对话的首字等待由「上下文组装 → 意图聚焦（改写 + 语义判定）→ 工具装配 → 规划」串行构成，
但当前**只有一个端到端指标** `run.end.duration_ms`，且它**不含**「取实例 + MCP 就绪等待」。
因此无法回答三个管理问题：客户等第一个字等了多久、慢在哪一段、有没有静默降级。

同时，工具装配路径存在两处可直接消除的浪费：

1. 每个外部服务的能力清单（MCP `tools/list`）在 `for` 循环里**串行**询问；
2. 该询问**每轮重问**，且借用「算法类工具执行」的 90s 超时口径。

## 2. 目标

- G1 可观测：给出「请求到达 → 首字」的三段分解，且能定位到具体阶段。
- G2 消除尾部风险：单台外部服务无响应不再把首字等待放大到 90s × 服务数。
- G3 零语义变化：工具清单的**内容与顺序**、失败兜底行为与改前逐字节一致。
- G4 前端长回答不抖动：流式正文的渲染更新频率与既有 50ms 节流口径一致。

## 3. 非目标

- 不改「先落库再推送 done」的一致性取舍。
- 不改查询重写（027）与 Laya 判定（016）的提示词与契约。
- 不引入前端上报通道；前端指标仅在本轮内记录与暴露。
- 不做历史文件的尾读优化（`history.readAll` 全量解析），仅登记为后续项。

## 4. 需求

| 编号 | 需求 | 验收 |
|---|---|---|
| TR-1 | 后端 MUST 记录 `prepare_ms`（请求进入 → `startRun` 返回）与 `sse_ready_ms`（→ SSE 首字节），随一条 `chat.request.prepared` 结构化日志下发 | 单测：三字段存在且非负；日志级别 info |
| TR-2 | 后端 MUST 在 `run.end` 日志中给出 `ttft_ms`（本轮首个对用户可见的 `content` 增量时刻 − `run.startedAt`）；未出字时字段缺省 | 单测：出字 → 数值 ≥ 0；未出字 → 无该字段 |
| TR-3 | 后端 MUST 记录 `tools.assembled` 日志，含 `assemble_ms`、`mcp_servers`、`mcp_list_ms`、`tools` 数 | 单测：字段齐全；`mcp_list_ms ≤ assemble_ms` |
| TR-4 | 外部服务能力清单 MUST 并行获取，结果顺序 MUST 严格等于 `mcpServers` 配置顺序 | 单测：三台服务乱序返回 → 工具顺序与配置顺序一致 |
| TR-5 | 单台服务获取失败 MUST NOT 影响其他服务，也 MUST NOT 让本轮失败 | 单测：一台抛错 / 一台超时 → 其余工具齐全且不抛出 |
| TR-6 | 能力清单结果 MUST 按实例缓存，并在「连接重建 / 传输降级 / 实例销毁」时失效；配置变更由既有 `configFingerprint` 换实例天然失效 | 单测：两次调用只发一次 `tools/list`；断线后重问 |
| TR-7 | 能力清单 MUST 使用独立超时 `runtime.mcp_list_timeout_ms`（缺省 15000），缺省口径**不得**沿用 `mcp_timeout_ms`；超时即抛错并由既有降级链处理 | 单测：超时值独立生效；配置越界拒绝启动 |
| TR-8 | 前端流式正文（`segments`）MUST 与 `streamingText` 同源节流（50ms）；结构变化（新增/清空）MUST 立即生效 | 单测：窗口内合并、结构变化立即、卸载清理定时器 |
| TR-9 | 前端 MUST 记录本轮 `firstTokenMs`（首个 `content` 事件 − 发送时刻），仅本地记录不展示 | 单测：首个 content 赋值、后续不覆盖、`reset` 清空 |
| TR-10 | `produced` 产物清单读取 MUST 与三路同步上下文读取解耦（提前发起），不改变其内容 | 单测：调用顺序无关，结果一致 |

## 5. 影响面

- 后端：`config.ts`、`infra/mcp/mcp-manager.ts`、`infra/agent-factory.ts`、`domain/run-consume.ts`、`routes/chat.ts`、`server.ts`
- 前端：`composables/useThrottledSegments.ts`（新增）、`composables/useChatPanel.ts`、`composables/useChatStream.ts`、`composables/useChatStream.types.ts`
- 契约：仅新增日志字段与可选配置键，**SSE 事件与 HTTP 请求/响应不变**

## 6. 风险

- R1 并行化若丢失顺序 → 提示词字节序变化 → 上游缓存命中与评测基线漂移。以 `Promise.allSettled` 保序消解。
- R2 能力清单超时改小可能误判慢服务不可用 → 用 15s 保守缺省 + 可配置 + 失败日志 `alert` 消解，不做更激进取值。
- R3 缓存可能滞后于服务端热更新能力清单 → 失效点覆盖重连与配置变更，并在规格中明示该滞后窗口。

## 7. 修订记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 初稿：确定三段埋点、装配并行、清单缓存与独立超时、前端节流 |
| 2026-12-01 | 实现完成（T01–T15）。补充说明：`runtime.mcp_list_timeout_ms` 缺省取 **15s** 而非 3–5s——首次上线先求「不误伤冷启慢的服务」，实测分布由 `tools.assembled.mcp_list_ms` 采集后再收紧；`mergeListedTools` 独立成模块以便单测且不撑大 `agent-factory.ts`。实测口径：三段相加 = 端到端首字（`prepare_ms + sse_ready_ms + ttft_ms`） |
