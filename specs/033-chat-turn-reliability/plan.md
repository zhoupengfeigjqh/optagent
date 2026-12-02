# 033 实施计划

## 1. 前置条件（动工门槛）

**测试套件必须先在当前机器上跑通**，否则本特性不进入实现。

当前已知障碍：`frontend` 与 `agent-backend` 的 vitest 在含中文的仓库路径下，模块 id 会被编码成乱码（`/@fs/D:/鍏徃椤圭洰/...`），导致所有 `describe` 崩在收集阶段。`032/tasks.md` 记载 2026-12-01 曾 1603 用例全绿，说明是**环境漂移**而非版本设计问题，处理方式（择一）：

- 恢复到 12-01 的 `node_modules` 状态（优先）；
- 或把仓库放到 ASCII 路径后再安装依赖；
- 或在 ASCII 路径下建测试专用副本（只读主仓库）。

**在该门槛未通过前，本特性的所有任务是「已规划、未开工」。**

## 2. 幂等键（P1）

### 2.1 契约

请求体新增可选字段（`routes/chat.ts` 的 `messageBodySchema.properties` 同源，`MESSAGE_BODY_KEYS` 自动覆盖）：

```jsonc
{ "content": "...", "client_message_id": "c_9f2a7b41d3e8" }
```

约束：`^[A-Za-z0-9_-]{8,64}$`。缺省时服务端行为与改前完全一致（TR-1、TR-23）。

### 2.2 落库

`HistoryMessage` 增 `client_message_id?: string`。只在 **user** 消息上写（assistant 不写，避免同名字段产生歧义）。`run-finalize.done/error` 组装的 user 消息透传该字段。

### 2.3 判定流程

位置固定在 `routes/chat.ts` handler 中：**`resolveAgentScope` 之后、`acquireQuota` 之前**（R1）。判定与回放本体在 `routes/chat-runs.ts`（§4.6 拆分），handler 只留一次调用：

```ts
// routes/chat.ts，acquireQuota 之前
if (
  clientId !== undefined &&
  (await maybeReplayHit(req, reply, ctx, { userId, agentName, threadId, clientId, content: body.content }))
) return
```

`maybeReplayHit` 内部：

```ts
// routes/chat-runs.ts
if (ctx.runManager.hasActive(threadId)) return false   // 轮次进行中：user 行尚未落盘，查也查不到
const hit = ctx.history.findByClientMessageId(userId, agentName, threadId, clientId)
if (hit?.assistant && hit.user.content === content) return replayHit(...)  // 已完成且同一意图 → 回放（TR-3）
// hit 但 assistant 缺失：上次中断 → 按新请求跑（TR-5）
// hit 但 content 不同：用户改了输入／术语替换结果变了 → 按新请求跑，沿用同一 client id（TR-3、TR-6）
return false
```

> `hasActive` 短路只为省一次读盘，不是语义例外：轮次进行中历史里必然没有可回放的 user 行，此时正常路径会被 `startRun` 判 409 `THREAD_RUN_ACTIVE`。

`HistoryStore` 新增只读方法（复用已有增量解析缓存，不新增全量扫描）：

```ts
findByClientMessageId(userId, agentName, threadId, clientId):
  { userIndex: number; user: HistoryMessage; assistant?: HistoryMessage } | null
```

实现：`readAll` 得到数组后线性查找满足 `role === 'user' && client_message_id === clientId` 的最后一条，取 `messages[i + 1]?.role === 'assistant'` 作为配对。

### 2.4 回放

`replayHit` 走与正常路径相同的 SSE 骨架，但**不占额度、不建实例、不调模型**：

1. `reply.hijack()` + `writeHead(200, text/event-stream)`
2. `sse.event('content', { delta: assistant.content }, 1)`
3. `sse.event('done', { finish_reason: 'completed', usage: assistant.usage, duration_seconds: assistant.duration_ms / 1000, message_id: assistant.id, agent_name, user_message_id: user.id, user_message_ts: user.ts, message_ts: assistant.ts }, 2)`
4. `sse.finish()`

日志 `chat.idempotent.replay`（TR-24）。`threadStore.touch` **不调用**（TR-4）。

### 2.5 前端

新增 `composables/useClientMessageId.ts`（≤ 80 行）：

- `next()`：生成 `c_` + 时间戳 + 随机串，或 `crypto.randomUUID().replaceAll('-', '')` 的降级封装；
- `reuse(id)` / `consume()`：`useChatStream.lastRetryableTurn` 需要携带该 id，使按钮重试复用（TR-6）。

`PendingUserMessage` 增 `clientMessageId: string`；`onRetryTurn` / `onRetryFailedRun` 传 `reuseClientMessageId`，`onRegenerate` 不传。

## 3. 发送状态机（P2）

### 3.1 新增态

`constants/events.ts` 的 `RUN_PHASE` 增 `PREPARING: 'preparing'`。

### 3.2 状态迁移

```
idle --onSend(本地校验通过)--> preparing --预检全通过--> streaming --> completed|aborted|failed
                                     \--任一步中止--> idle
```

`useChatStream` 新增两个方法（各 3 行，不增长既有逻辑）：

```ts
beginPreparing(): void   // 仅当 phase === IDLE 时置 PREPARING
clearPreparing(): void   // 仅当 phase === PREPARING 时置 IDLE
```

### 3.3 接入点

`useChatPanel.onSend`（现 383 行）在**同步校验之后**立即 `chat.beginPreparing()`，并把其后到 `chat.send` 之间的四步包进 `try/finally`：成功时 `send` 内部已切 `STREAMING`，`clearPreparing()` 因守卫不生效；中止时回到 `IDLE`（TR-9）。新增代码控制在 8 行以内。

入口守卫（TR-8）——现有 `if (mcpReady.preparing.value) return false` 之上补一条：

```ts
if (chat.phase.value === RUN_PHASE.PREPARING || chat.phase.value === RUN_PHASE.STREAMING) return false
```

> `STREAMING` 的分支保留既有例外（`pendingTerminal !== null` 时允许开新轮），因此实际写法仍以 `useChatStream.send` 内的守卫为准，`onSend` 只拦截 `PREPARING` 与「无悬念的 STREAMING」。

### 3.4 派生视图

| 名称 | 改前 | 改后 |
|---|---|---|
| `sending` | `phase === STREAMING` | **不变**（见下方说明） |
| `streaming` | `IDLE`/`COMPLETED` 时 `null` | **额外** `PREPARING` 时 `null`（不画空气泡） |
| `preparing` | 仅 `mcpReady.preparing` | `mcpReady.preparing \|\| phase === PREPARING` |
| `preparingHint` | — | `mcpReady.preparing ? '正在连接 MCP 服务…' : '正在准备…'`（TR-10 的可见提示） |

> `sending` **保持只认 `STREAMING`**（实现期调整）：它同时喂给 `useChatEscape` 与停止入口，若把 `PREPARING` 算进去，Esc 会在「还没有 run」的窗口里触发 `stop()`。禁用与提示改由 `preparing` 承担（`Composer` 已是 `sending || preparing`），重入由 `onSend` 首行的 `PREPARING` 守卫拦截。

其余（`isFailed`、`hasMessages`、`errorInfo`）不动（R5）。

## 4. 可恢复流（P3）

### 4.1 帧格式

`infra/sse.ts`：

```ts
event(type: string, data: unknown, id?: number): void {
  if (closed) return
  const head = id === undefined ? '' : `id: ${id}\n`
  raw.write(`${head}event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
}
```

不传 `id` 时输出与改前**逐字节一致**，`produced` / `scheduled-tasks` / `agents` 三个端点零感知（TR-13）。

### 4.2 序号

`RunImpl` 增 `private seq = 0`，`emit()` 内 `this.seq += 1` 并附带 `seq`（`SsePayload` 增可选 `seq`）。订阅方（`routes/chat.ts`）把 `e.seq` 传给 `sse.event`。

### 4.3 事件缓冲

`RunManager` 增：

```ts
interface RunRecord {
  runId: string          // = run.assistantMessageId
  userId: string
  events: SsePayload[]   // 已含 seq
  truncated: boolean
  finishedAt: number | null
}
private readonly records = new Map<string /*threadId*/, RunRecord>()  // 仅保留"最近一轮"
private readonly RUN_RECORD_TTL_MS = 5 * 60_000
private readonly RUN_RECORD_MAX_EVENTS = 5_000
```

- `startRun` 时创建记录并注册内部订阅：`run.subscribe((e) => record.events.push(e))`；超过上限则 `truncated = true` 并停止追加。
- `run.settled.then(() => record.finishedAt = now())`；惰性清理（每次访问先按 TTL 剔除），配 `unref` 定时器兜底（R3）。
- 只保留**每会话最近一轮**：`startRun` 覆盖旧记录。
- `attachRun(threadId, runId)` MUST 校验 `record.runId === runId`，不符按「无记录」返回 `null`（端点据此 410，TR-15）——否则旧 runId 会拿到新一轮事件。
- 内部订阅 MUST 在 `startRun` 内、`consume` 启动前注册：`Run.subscribe` 是纯回调集合、无回放（R7），晚一步就永久丢帧。

### 4.4 续传端点

`routes/chat-runs.ts` 新增（`registerChatRunRoutes`，在 `server.ts` 与 `registerChatRoutes` 并列注册）：

```
GET /api/threads/:id/runs/:runId/events?after=<seq>
```

流程（R2：**订阅先于回放，且回放阶段只写缓冲不转发实时帧**）：

1. `resolveAgentScope` + `threadStore.get`（归属校验，失败 404）
2. `runManager.attachRun(threadId, runId)` → `{ record, liveRun? } | null`；`null`（无记录 / 过 TTL / runId 不符）→ 410 `RUN_REPLAY_EXPIRED`
3. `reply.hijack()` + 头；`sse` 建立
4. 取快照 `snapshot = record.events.slice()`（长度 N），按序写出其中 `seq > after` 的帧
5. 快照写完：补写 `record.events[N..]`（订阅期间新增的部分），再切换为实时转发——此后 `liveRun.subscribe` 只转发新事件；`liveRun` 不存在则 `sse.finish()`
6. `record.truncated && after < 首条 seq`：只发一条 `done{finish_reason:'completed', message_id: runId, *_ts}` 让前端去拉历史（内容由历史兜底）

不变式：单条连接内写出的 `seq` 严格递增、不重不漏；`onSseDisconnect` 退订。日志：`chat.resume.hit` / `chat.resume.expired`（TR-24）。

主端点 `POST /messages` 在 `writeHead` 中增 `x-run-id: run.assistantMessageId`（TR-16）。

### 4.5 前端续传

- `api/types.ts`：`RawSseEvent` 增 `id?: string`；`utils/sse-parser.ts` 解析 `id:` 字段（`field === 'id'`），不影响既有用例。
- `api/sse.ts`：`postSseStream` 在 `onEvent` 之外把响应头 `x-run-id` 与「最后收到的 seq」暴露给调用方（新增可选 `onHead`/返回值）。
- 新增 `composables/useChatResume.ts`（≤ 150 行），承载续传状态机：
  ```
  lastSeq / runId / attempts(全局 1 次，断线与空洞共享，不重置 — TR-17)
  shouldResume(cause) = !isAbortError(cause) && runId !== null && phase 仍是 STREAMING && attempts === 0
  resume() → GET .../runs/{runId}/events?after={lastSeq}，复用 decodeStreamEvent + 同一 onEvent
  ```
- `useChatStream.send` 的 `catch` 分支改为：先 `await resume()`（仅一次），成功则按正常收尾继续；失败则走既有 `FAILED` + toast（TR-17）。用户点停止（`stop()` 先 `abort()`）不触发续传。
- 序号空洞检测：`onEvent` 收到 `seq` 时若 `seq > lastSeq + 1` 且 `runId` 已知 → 触发续传（TR-18）；仍受同一 `attempts` 预算约束，预算耗尽即按断流降级。

### 4.6 文件拆分（TR-25 的落地方式）

`routes/chat.ts` 现 458 行，加「schema + 去重调用 + 响应头」约 +8 行即逼近红线。故：

- 新增 `routes/chat-runs.ts`（≤ 200 行）：本期只放 `maybeReplayHit`（含 `replayHit`）与 `registerChatRunRoutes` 的注册壳；续传端点与 `chat.resume.*` 日志随批次 3 加入同一文件；
- `routes/chat.ts` 只保留：`messageBodySchema` 的 `client_message_id`、`x-run-id` 响应头、一次 `maybeReplayHit` 调用；
- `server.ts` 在 `registerChatRoutes(routeApp, ctx)` 之后并列 `registerChatRunRoutes(routeApp, ctx)`。

## 5. 收尾一致性（P4）

### 5.1 事件增字段

`run-finalize.done` 的 `done` 负载增加三个可选字段：

```jsonc
{ "user_message_id": "m_...", "user_message_ts": "ISO", "message_ts": "ISO" }
```

其中 `user_message_id` 即落库时生成的 id（当前在 `done()` 内 `genMessageId(nowMs)` 生成，需提为局部变量复用，不改变落库内容）。

### 5.2 前端补齐

- `ChatStreamDeps` 增 `appendTurn?: (threadId, turn: { user: Message; assistant: Message }) => void`。
- `useThreads` 增 `appendTurn(user, assistant)`：按 `id` 去重后 `messages.value = [...messages.value, user, assistant]`，`total += 实际新增条数`。
- `useChatStream.send` 的 `COMPLETED` 分支改为：
  1. `deps.appendTurn?.(threadId, { user, assistant })`（用 done 自带字段 + 本地 `streamingText`）
  2. `phase.value = COMPLETED`（**不再 await**）
  3. `void deps.onTurnFinished?.(threadId)`（后台校准）
- `useAppSession` 接线 `appendTurn: (id, turn) => threads.appendTurn(turn.user, turn.assistant)`。
- 同一处 MUST 删除 `pendingTerminal` 全链路（ref 声明与 032 注释、`applyTerminal` 的登记、`send` 尾部「done 已到但历史未回」的守卫分支）：它只为「等权威数据再切相」存在，改为本地补齐后即失去意义。
- 实现期落地方式（行数不足时的唯一可行解）：新增 `composables/useChatTurnLifecycle.ts`（≤ 200 行），承载「预备 / 终态 / 收尾」三段迁移（`begin` / `clear` / `reset` / `hasPendingDone` / `noteDone` / `settle`）与两条消息的本地构造；`useChatStream.ts` 只保留调用点。结果：`useChatStream.ts` 518 → 509 行（TR-25 达成）。`recover()` 内的 `await onTurnFinished` 保留（过期轮兜底，不在本轮收尾路径上）。

字段映射口径（R4）：只做「原样搬运 + `duration_seconds` 直接用 done 提供的值」，不自行把 `duration_ms` 换算成秒；`feedback` 置 `null`。

### 5.3 保底

若 `done` 缺 `user_message_id`（旧服务端）→ 跳过本地补齐，退回「await 校准」的旧路径，保证前后端版本可错配。

## 6. 实施顺序

| 批次 | 内容 | 本期 | 可独立上线 |
|---|---|---|---|
| 1 | 服务端幂等（TR-1~5）+ 前端 client id（TR-6） | **是** | 是 |
| 2 | `PREPARING` 状态机（TR-7~11）+ `create()` 幂等守卫 | **是** | 是 |
| 3 | 序号 + 缓冲 + 续传端点（TR-12~16）+ 前端续传（TR-17~18） | **否（延后，设计保留）** | 是（帧多一个 `id:` 行，旧前端忽略） |
| 4 | `done` 增字段 + 本地补齐（TR-19~22） | **是** | 是（字段可选） |

本期执行顺序：1 → 2 → 4。每批结束都必须「全量测试 + lint + typecheck」通过后才进入下一批。

批次 3 延后（2026-12-02 决定），原因与影响见 `spec.md` §4 实施范围与 R8：它是四块里唯一不产生脏数据、也不跌破体验下限的一项，且缺「断线率 / 断线时长分布 / 长回答占比」的数据支撑。其设计（§4.1~§4.5）原样保留，重新排期时按 R7 的顺序落地：序号（TR-12）→ 事件缓冲（TR-14）→ 续传端点（TR-15）→ 前端续传（TR-17/18）。

第 1 批的服务端代码仍一律先落到 `routes/chat-runs.ts`（§4.6），`routes/chat.ts` 只加调用；批次 3 恢复时续传端点加在同一文件。

## 7. 测试策略

- **后端单测（本期）**：`history.spec.ts`（按 client id 查、增量缓存复用）、`run-finalize.spec.ts`（done 三字段）
- **后端集成（本期）**：`chat-idempotency.spec.ts`（新增：重复提交不重跑、回放字段、中断后重跑、额度不重复占用、同 id 不同 content）
- **前端单测（本期）**：`useClientMessageId.spec.ts`（新增）、`useChatStream.spec.ts`（preparing 四条退出路径、appendTurn 接入、done 缺字段回退）、`useChatPanel.spec.ts`（并发 onSend 只放行一次）、`useThreads.spec.ts`（`create` 幂等 + `appendTurn` 去重）
- **延后（P3，随批次 3）**：`run-manager-replay.spec.ts`、`sse.spec.ts`、`chat-resume.spec.ts`、`useChatResume.spec.ts`、`sse-parser.spec.ts`
- **回归**：既有全量测试**不改断言**全部通过（TR-23 的判据）。T00 实测基线（2026-12-02）：前端 142 文件 / 1605 用例；后端单测 136 / 1876、集成 34 / 293，全绿
- **手工验证（本期）**：重复点击发送、弱网重试、旧历史会话打开、断网后按 R8 描述的既有行为（确认不产生重复消息）

## 8. 明确不做（本次）

- 术语替换移到发送后（改 018 语义，会影响既有交互与测试，单独立项）。
- run 状态跨进程持久化（需引入存储层）。
- 前端渲染层的增量 patch（当前节流已够，收益低于风险）。
- 多端/多标签页同步（需要广播通道）。

## 9. 宪章检查（实现前逐条结论）

| 原则 | 结论 | 本特性的落点 |
|---|---|---|
| 一 中文文档与规格驱动 | 通过 | 本三件套；实现期任何偏差回写 `spec.md` §11 修订记录 |
| 二 代码质量与模块化 | **有硬约束** | `useChatStream.ts` 不增长（删 `pendingTerminal` 换预算）、`routes/chat.ts` ≤ 500（§4.6 拆到 `chat-runs.ts`）、新模块 ≤ 200、注释只留「为什么」 |
| 三 测试完备性 | **有前置条件** | §1 门槛未过不开工；新增用例见 §7；前端 composable 与 spec 同目录同名 |
| 四 无障碍 | 通过 | `preparing` 复用既有 `role="status"` 的 MCP 提示位，不新增交互元素 |
| 五 性能与一致性 | 通过（带口径） | 收尾零网络往返为判据；状态改单次赋值；缓冲惰性清理 + `unref`；口径见 §10 |
| 六 依赖治理 | 通过 | 不新增任何运行时依赖 |
| 七 接口契约两侧同改 | **必须** | 请求体 +1 可选、`done` +3 可选、+1 端点、+1 响应头；前后端同批提交并各带用例（§11） |
| 八 测试部署简单可控 | 通过 | 四批可独立上线；无数据迁移脚本（§12） |
| 九 优雅降级与可观测 | **必须** | 本期：幂等回放日志、`done` 缺字段回退、预检中止必收敛；延后（P3）：续传 410 → 拉历史 + 提示、截断只发 `done` |

## 10. 复杂度与测量口径

- **本期**新增：1 个后端路由模块（`routes/chat-runs.ts`，仅幂等回放）、1 个前端 composable（`useClientMessageId`）、`useThreads.create` 的一处守卫。无新依赖、无新存储。
- **延后（P3）**：`useChatResume` 与进程内缓冲 `Map<threadId, RunRecord>`。缓冲上界（单会话 5000 帧 × 0.2~2 KB ≈ 1~10 MB，TTL 5 分钟释放）随批次 3 一并评估。

| 指标 | 口径 | 本期 | 采集点 |
|---|---|---|---|
| 收尾耗时 | `done` 到达 → `phase=COMPLETED`，**不含网络** | 是 | 单测断言路径内无 `await` + 手工秒表 |
| 重复提交落库数 | 同 id 同内容两次提交后的历史条数 | 是 | `chat-idempotency.spec.ts` |
| 续传补齐耗时 | 断流时刻 → 补齐最后一帧 | 否 | `chat.resume.hit` 日志 + DevTools 断网 |
| 缓冲规模 | 单轮 `record.events.length` 峰值 | 否 | `run-manager-replay.spec.ts` |

> 本期未新增同步接口（请求体只加一个可选字段，`done` 只加可选字段），故原则五的 P95 ≤ 500ms 不适用；判据为「收尾不引入往返 + 幂等不增加读盘成本」。实测数字在 T45 回填。

## 11. 契约变更清单

| 方向 | 变更 | 本期 | 缺省 / 兼容行为 |
|---|---|---|---|
| 请求 | `POST /api/threads/:id/messages` 增 `client_message_id?` | 是 | 不传 = 关闭幂等，行为与改前一致 |
| SSE 事件 | `done` 增 `user_message_id?` / `user_message_ts?` / `message_ts?` | 是 | 旧客户端忽略；前端缺字段时回退旧路径 |
| 响应头 | 同一端点增 `x-run-id` | **否（P3）** | 旧客户端忽略 |
| 端点 | 新增 `GET /api/threads/:id/runs/:runId/events?after=<seq>` | **否（P3）** | 旧客户端不调用 |
| SSE 帧 | 聊天端点增加 `id:` 行 | **否（P3）** | 解析器忽略未知字段（已核对 `sse-parser.ts`） |
| 日志 | `chat.idempotent.replay`（本期）/ `chat.resume.hit`、`chat.resume.expired`（P3） | 部分 | 不属对外契约 |

## 12. 部署与回滚

- 本期三批（1 / 2 / 4）各自独立可上线（§6），批内前后端同时发布；批次 3 恢复时同样独立。
- 无数据迁移：`client_message_id` 是可选字段，旧历史文件读为 `undefined`。
- 回滚：回滚任一批的前后端即可（新增可选字段可留在数据里，读取方忽略）；批次 3 落地后，事件缓冲与续传端点还可整体下线而不影响主收发链路。
- 观察点（本期）：`chat.idempotent.replay` 频率（应只出现在网络重试场景）；延后项 `chat.resume.expired` 需等批次 3。

## 13. 开放问题（本次不解决，已定处置）

| 编号 | 问题 | 现状 | 处置 |
|---|---|---|---|
| Q1 | 幂等键是否持久化到 `sessionStorage`（刷新后仍可复用）？ | 不持久化 | 本次不做；丢键只会退化为「可能多一条相同消息」，不会产生错误答案 |
| Q2 | 同一 run 是否支持多标签同时续传？ | 不支持 | 与「单标签页」假设一致，另立项 |
| Q3 | 缓冲是否落盘以支持进程重启后续传？ | 不落盘 | 与 032 的 run 生命周期一致，列入后续项 |
| Q4 | `content` 比对是否足以判定「同一意图」（018 术语替换后文本可能不同）？ | 只比 `content` | 不同即按新请求（TR-3），代价是多跑一轮；若线上频发再考虑比 `original_content` |
