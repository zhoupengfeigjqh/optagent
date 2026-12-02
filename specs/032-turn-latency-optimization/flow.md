# 对话执行全流程：从点发送到收尾

> 本文是**现状梳理**（as-is），不是设计文档，也不含改动方案。
> 代码快照日期：2026-12-01。行号仅供定位，符号名才是权威锚点。

## 一句话概览

一条消息的生命周期是：**前端本地闸门 → 4 次预检 → 立乐观气泡 → 后端同步校验链 → 劫持成 SSE → 上下文组装与意图聚焦并行 → 消费 LLM 事件流 → 先落盘后广播 → 前端延迟切相收口**。

---

## 0. 两个基础名词

### 乐观气泡（optimistic bubble）

- **白话**：点发送后立刻把用户消息"假装"画到界面上，不等服务端确认；否则会有几秒"话消失了"的空窗。
- **专业术语**：`optimistic update`（乐观更新）。本地占位数据先渲染，服务端权威数据回来后对账替换（reconcile）。
- **代码**：`frontend/src/composables/useChatStream.ts` 中的 `pendingUserMessage`。发送瞬间赋值，`finally` 中置 `null`，真身由历史消息接管。
- **不变式**：乐观气泡只用于渲染，绝不作为"已落库"的证据；它的 id 是本地临时的，不参与任何后端调用。

### hijack 建 SSE（劫持响应流）

- **白话**：正常 POST 是"问一句、收一包、结束"。聊天需要"答一点推一点"，所以后端把这个请求的应答通道**抢过来自己接管**，改成一条持续写入的管子。
- **专业术语**：`reply.hijack()` + `Server-Sent Events`。后者是单向服务端推送，帧格式 `event: <type>\ndata: <json>\n\n`。
- **代码**：`agent-backend/src/routes/chat.ts`（`app.post('/api/threads/:id/messages')`）+ `agent-backend/src/infra/sse.ts`（`openSseConnection`）。
- **关键约束**：**200 头一旦写出就无法再改状态码**。因此"后端拒绝"和"后端跑到一半失败"是两条完全不同的路径（见环节 D / H）。

---

## 环节 A：前端本地闸门（全同步，未联网）

**做什么**：剥掉 `@文件` 与技能 token → 判空 → 判长度（`MAX_MESSAGE_CHARS`，与服务端 `MAX_CONTENT_CHARS` 同值 32000）→ 附件是否仍存在 → 是否正在等 MCP。

**代码**：`frontend/src/composables/useChatPanel.ts` → `onSend`。

**结束条件**：任一校验不通过即 `return false`，一个字节都不发（只弹 toast）。

**术语**：`client-side validation` / `pre-flight guard`。

---

## 环节 B：发送前预检——4 次 `await`

顺序固定，全部在 `onSend` 内：

| # | 动作 | 阻塞时长 | 失败语义 |
|---|---|---|---|
| 1 | `termGate.review` 术语替换确认弹窗 | 等用户点击（可能很久） | 用户取消 → 返回 `false` |
| 2 | `mcpReady.waitMcpReady` 等 MCP 就绪 | 上限 10s（`MCP_READY_TIMEOUT_MS`） | 超时**降级继续** + info toast |
| 3 | `uploadPanel.flushPending` 粘贴件落盘 | 一次 IO | 返回 `null` → 放弃本轮 |
| 4 | `threads.create()` 建会话 | 一次网络往返 | 仍无 `activeId` → 放弃本轮 |

**结束条件**：四次全部 resolve 且均未中止。

**关键点（已知缺口）**：这整段时间 `phase` 仍是 `idle`、`pendingUserMessage` 仍为 `null`。界面既没有乐观气泡，也不认为"正在发送"。若用户在此窗口内再点一次发送，两次请求会互相覆盖输入。这是**请求发出前的状态缺口**（no in-flight marker during pre-flight），本轮梳理**不修**。

---

## 环节 C：立气泡、进入 STREAMING

**做什么**：清上一轮残留（`segments` / `error` / `usage` / `planProgress` / `pendingTerminal`）→ 写 `pendingUserMessage` → `phase = STREAMING` → 心跳起算 → 组装请求体 → `AbortController` → `fetch`。

**代码**：`useChatStream.ts` → `send`。

**结束条件**：`phase === STREAMING && pendingTerminal === null` 视为"本轮在跑"，此时新发送被丢弃。

**术语**：`in-flight guard`，同一会话同时只允许一个 run。

**例外**：`done` 已到但历史未回（`pendingTerminal` 已登记）时**允许**立即开新轮，避免这段窄窗口里点发送被静默忽略。

---

## 环节 D：`POST /api/threads/:id/messages` —— 后端同步校验链

串行关卡，任何一步失败都抛 `ApiError`：

1. 取当前用户与数字人归属（未选定数字人 → 409 `AGENT_NOT_AVAILABLE`）
2. `skill` 必须命中该数字人 `skills/` 目录清单
3. 会话必须属于该数字人（否则 404，且**不区分"不存在"与"不属于你"**）
4. `model` 必须在配置清单内
5. 附件路径合法且文件真实存在
6. 服务是否正在关闭（503）
7. **并发额度占位**（`acquireQuota`）：同用户活跃回复 ≥3 → 409 `THREAD_BUSY_LIMIT`；同会话已有 run → 409 `THREAD_RUN_ACTIVE`
8. 取/建数字人实例：池耗尽 409 `POOL_EXHAUSTED`，配置损坏 409 `AGENT_NOT_AVAILABLE`
9. MCP 就绪兜底等待（超时只 `warn`，降级继续）
10. 检查用户是否已点停止：`takeCancel` 命中 → 409 `RUN_CANCELLED`
11. `startRun` 注册本轮

**结束条件（分水岭）**：

- 全通过 → 进入环节 E；
- 任一失败 → **返回普通 JSON + HTTP 状态码，SSE 从未建立**。前端在 `fetch` 阶段直接抛错。

**术语**：`fail-fast validation chain`；`quota reservation`（先占额度再注册 run，封闭 `acquireQuota` 到 `startRun` 之间的 TOCTOU 超发窗口）；`graceful degradation`（MCP 超时不阻断本轮）。

---

## 环节 E：劫持 + 建流

**做什么**：

1. `reply.hijack()`
2. `writeHead(200, text/event-stream)`，附 `cache-control: no-cache, no-transform`、`x-accel-buffering: no`
3. 立刻写首帧 `: connected`（建连即首字节）
4. 起 15s `: ping` 心跳（`SSE_HEARTBEAT_MS`，需显著小于 Nginx `proxy_read_timeout` 60s）
5. `run.subscribe` 把每个事件翻成 SSE 帧；遇 `done` / `error` 调 `sse.finish()`
6. 挂 `onSseDisconnect`

**结束条件**：

| 情形 | 处理 |
|---|---|
| 正常终结 | `done` / `error` 触发 `finish()`：清心跳 + `raw.end()` |
| 客户端断开 | 只 `dispose + unsubscribe`，**不掐后端 run**（关页面后仍可能跑完落盘） |
| 建流本身失败 | `run.stop()` + `raw.end()`，避免"无人消费还烧 token" |

**术语**：`keep-alive comment frame`（注释帧零负载）、`backpressure`（关掉反向代理缓冲，否则流式退化为一次性返回）。

---

## 环节 F：后端开跑——上下文组装与意图聚焦并行

**做什么**（`agent-backend/src/domain/run-consume.ts` → `consumeTurn`）：

1. 构造 `userMessage`（含 attachments / skill）与 `FinalizeTurn`
2. `agent.prefetchTools()` 预热外部服务能力清单（失败静默，绝不影响本轮）
3. **并行**发起 `intentFocus.judge`（判定入参不含上下文消息，故与组装无数据依赖）
4. `buildPrompt`：先发起 `produced(...)`（唯一异步 IO，扫后台产出目录），同时同步读摘要、`history.readAll`、`toolEvents.readAll`
5. 合并 `focusPrompt` 与客户端 `tool_tips` 指令进 `systemExtra`

**结束条件**：

- 组装成功 → 进入环节 G；
- 组装抛错 → 立即 `emit error(PROMPT_BUILD_FAILED)` 并 `controller.abort()` 取消并行判定请求，`return`。

那次 abort 的含义就是**子任务必须跟着父请求一起取消**：否则额度已归还、判定模型仍在跑，还会落一条"永不入库 messageId"的幽灵聚焦记录，客户端重试即可无限产生额度外消耗。

**术语**：`fan-out / join`、`cancellation propagation`；`TTFT`（Time To First Token）的起点是 `startRun` 时刻。

---

## 环节 G：消费 LLM 事件流（本轮大头）

**做什么**：`for await (const ev of agent.run(...))` 逐条翻译：

| LLM 事件 | 下发 SSE | 落盘 |
|---|---|---|
| `thinking_delta` | `thinking` | 否 |
| `content_delta` | 过 `tailCapture` → `content` | 进 `run.buffer` |
| `tool_call_start` | `tool_call` | `tool-events.jsonl` 追加起始行 |
| `tool_call_end` | `tool_call_end` | 追加结束行（含耗时、结果摘要） |
| `plan_progress` | `plan_progress` | **不留痕**（不写历史、不持久化） |
| `done` / `error` | 终态 | 交给收尾 |

前端侧同时：增量写入 `segments`（唯一真相，正文与工具列表都是它的派生视图）；记录 `firstTokenMs`；连续 2.5s 无事件 → `stalled` 为真，气泡底部改说"响应较慢，仍在等待"。

**结束条件——有且只有 5 个出口**：

1. `done` 事件
2. `error` 且 `code === 'ABORTED'`（用户停止）
3. `error` 其他（LLM 故障）
4. 流自然结束但未收到 `done` → 兜底 `LLM_ERROR`
5. 抛异常 → `INTERNAL_ERROR`（同时销毁实例、落失败痕迹）

**术语**：`async iterator consumption`、`terminal state`、`idempotent finalize`（每个出口只允许发一个终态事件）。

---

## 环节 H：收尾落库——先落盘，后广播

代码：`agent-backend/src/domain/run-finalize.ts` → `RunFinalizer`。

| 分支 | 落盘 | 广播 |
|---|---|---|
| `done` | 并行写 `user` + `assistant(completed)` + `toolEvents.flush()` | 成功后才定稿卡片，再 `emit done` |
| `error` | 并行写 `user` + `assistant(failed)` | `emit error` |
| `aborted` | **不落盘** | `emit done{finish_reason:'stop', message_id:null}` |

落盘失败 → 状态改记 `error`，改发 `error(HISTORY_WRITE_FAILED)`（本轮只允许一个终态事件）。

**结束条件**：`emit` 终态后，`finally` 里依次：从 `active` 摘除本轮 → `activeThreads--` → `threadStore.touch()` 只刷新 `updated_at` → 写 `run.end` 日志（含 `ttft_ms`、`duration_ms`、`error_code`）→ `gate.dispose()`。

**术语**：`write-ahead broadcast`（先落盘再广播，否则前端一收到 `done` 就刷新会读不到刚写的工具卡片）、`atomic settle`。

---

## 环节 I：前端收口（"结束"的真正定义）

代码：`useChatStream.ts` → `send` 收尾段。

1. `type === 'done'` → **不立刻切相**，只登记 `pendingTerminal`：
   - `message_id !== null` → `COMPLETED`
   - `message_id === null` → `ABORTED`
   - 同时 `applyNextActions`
2. `type === 'error'` → `phase = FAILED`，并标记 `terminalFailure = true`（服务端已终局，可安全重发）
3. 读循环结束后的三分支：
   - `COMPLETED` → `await onTurnFinished()`（内部 `threads.refresh()` + `loadList()` 两个往返）→ **拿到历史之后**才切 `COMPLETED`，让"乐观气泡消失"与"真身出现"在同一帧完成
   - `ABORTED` → 直接切
   - 什么都没登记还停在 `STREAMING` → 判 `NETWORK_ERROR` → `FAILED`
4. `AbortError` → `ABORTED`（其它错误 → `FAILED` + toast）
5. `finally`：停心跳 → 清 `segments` → 登记 `lastRetryableTurn`（`ABORTED`，或"服务端已终局"的 `FAILED`）→ `pendingUserMessage = null`

**结束条件**：`phase ∈ {COMPLETED, ABORTED, FAILED}`。三者任一成立之前，`in-flight guard` 一直生效。

**术语**：`deferred phase transition`（延迟切相，避免"气泡闪空 + 用户消息重复"）、`reconciliation`（乐观数据与权威数据对账）。

---

## 环节 J：异常与取消分支

| 场景 | 前端 | 后端 |
|---|---|---|
| 用户点停止 | 先发 `POST /stop`，同时 `controller.abort()`，本地立刻 `ABORTED`，不等返回 | `run.stop()` → `aborted` 收尾，不落盘 |
| 停止发生在"已占额度、实例未就绪"之间 | 同上 | 记为 `cancelRequested`，请求走到该步时 `takeCancel` 命中 → 409 `RUN_CANCELLED` |
| 断网 / 关页面 | `AbortError` → `ABORTED` | 只取消订阅，run 继续跑完并落盘（刷新可见） |
| 切换会话 | `runToken + 1` 作废旧轮，旧流的 `catch/finally` 经 `stale()` 全部丢弃 | 不受影响 |
| 服务端关闭中 | — | 新请求 503；在跑的 run 转 `draining`（非终态，仍会正常收尾） |

**术语**：`run token / generation counter`（代际令牌，解决竞态写）、`cancel-before-start`。

---

## 汇总表：每个环节的结束条件

| 环节 | 结束条件 |
|---|---|
| A 本地校验 | 通过 → 进 B；任一失败 → 直接返回 |
| B 预检 4 次 await | 全部 resolve；**期间 `phase` 仍是 `idle`** |
| C 立气泡 | `phase = STREAMING` 且 `pendingTerminal === null` |
| D 后端校验链 | 全通过 → 占额度并 `startRun`；任一失败 → JSON 错误、无 SSE |
| E hijack | 200 头写出即交出控制权；`done`/`error` → `finish()` 关流 |
| F 组上下文 | 成功 → 进 G；失败 → `error` + abort 并行子任务 |
| G 消费事件流 | 5 个出口之一（done / aborted / error / 流断 / 抛异常） |
| H 收尾落库 | 落盘完成 → 广播终态 → `finally` 摘 run、记 `run.end` |
| I 前端收口 | `COMPLETED`（历史已到）/ `ABORTED` / `FAILED` |
| J 取消 | 本地先 `ABORTED`；后端走不落盘分支 |

---

## 关键代码锚点

| 环节 | 文件 | 符号 |
|---|---|---|
| A–C | `frontend/src/composables/useChatPanel.ts` | `onSend` |
| B | `frontend/src/composables/useMcpReadyGate.ts` | `waitMcpReady`、`MCP_READY_TIMEOUT_MS` |
| C–I | `frontend/src/composables/useChatStream.ts` | `send`、`applyTerminal`、`stop`、`reset` |
| C–I | `frontend/src/api/sse.ts` | `postSseStream` |
| D–E | `agent-backend/src/routes/chat.ts` | `registerChatRoutes` |
| E | `agent-backend/src/infra/sse.ts` | `openSseConnection`、`onSseDisconnect` |
| F–G | `agent-backend/src/domain/run-consume.ts` | `consumeTurn`、`buildPrompt` |
| H | `agent-backend/src/domain/run-finalize.ts` | `RunFinalizer.done/error/aborted` |
| 收尾接线 | `frontend/src/composables/useAppSession.ts` | `onTurnFinished` |

---

## 梳理中发现的已知缺口（本轮不修，仅记录）

1. **预检窗口无 in-flight 标记**（环节 B）：两次发送互相覆盖输入。
2. **半截回答的落库语义未定**：`error` 分支会把当前 `run.buffer` 作为 `assistant(failed)` 落盘（含已生成的部分答案），尚无明确产品口径。
3. **`HistoryStore` 损坏重建为同步执行**，与异步 `append` 可能交错；根治需整体异步化。
4. **每轮全量解析 `tool-events.jsonl`**、**跨会话扫描后台产出目录**：两处固定开销，尚未做增量/缓存。
