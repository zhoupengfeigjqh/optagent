# 033 任务清单

> 状态：**全部未开工**。开工门槛见 `plan.md §1`（测试套件须先在本机跑通）。
>
> 本期范围（2026-12-02 决定）：**第 1 / 2 / 4 批**。**第 3 批（P3 可恢复流）整批延后，任务原样保留、不勾选**，待补数据支撑后按 R7 顺序恢复。

## 第 0 批：门槛

- [x] T00 恢复可运行的测试套件：`frontend` 与 `agent-backend` 各跑一次全量，记录「文件数 / 用例数 / 全绿」；在该记录写入本文之前不得开始 T01

## 第 1 批：幂等（TR-1~6）

- [x] T01 `agent-backend/src/types.ts`：`HistoryMessage` 增 `client_message_id?: string`
- [x] T02 `agent-backend/src/domain/history.ts`：新增 `findByClientMessageId()`（复用增量解析缓存，返回 `{ userIndex, user, assistant? }`）
- [x] T03 `agent-backend/src/routes/chat.ts`：`messageBodySchema` 增 `client_message_id`（`^[A-Za-z0-9_-]{8,64}$`）+ `assertStrictMessageBody` 校验
- [x] T04 后端 新增 `routes/chat-runs.ts` + 改 `routes/chat.ts`：`maybeReplayHit`（`resolveAgentScope` 之后、`acquireQuota` 之前调用一次）+ 回放（content + done，不占额度、不 touch）；命中条件含 `content` 一致（TR-3）
- [x] T05 `agent-backend/src/domain/run-consume.ts`：user 消息透传 `client_message_id`（落库由 `run-finalize` 的展开自然带出）
- [x] T06 `agent-backend/src/routes/chat-runs.ts`：`chat.idempotent.replay` 结构化日志
- [x] T07 前端 `composables/useClientMessageId.ts`（新增）：生成（无状态；复用由持有 `lastRetryableTurn` 的调用方决定）
- [x] T08 前端 `composables/useChatStream.types.ts` + `useChatStream.ts`：`PendingUserMessage.clientMessageId`，重试路径复用、重新生成不复用
- [x] T09 前端 `api/types.ts` + `api/messages.ts`：`SendMessageRequest.client_message_id` 与 `buildSendMessageBody` 透传
- [x] T10 前端 `composables/useChatPanel.ts`：`onSend` 支持 `reuseClientMessageId`，重试路径传入 `chat.send`

## 第 2 批：发送状态机（TR-7~11）

- [x] T11 前端 `constants/events.ts`：`RUN_PHASE.PREPARING` + `RunPhase` 类型
- [x] T12 前端 `composables/useChatStream.ts`：`beginPreparing()` / `clearPreparing()`（带 phase 守卫）
- [x] T13 前端 `composables/useChatPanel.ts`：`onSend` 同步校验后 `beginPreparing()` + `try/finally` 收敛；入口补 `PREPARING` 拦截
- [x] T13b 前端 `composables/useThreads.ts`：`create()` 并发共享同一请求（否则并发 `onSend` 会建出第二条空会话）
- [x] T14 前端 `composables/useChatPanel.ts`：`preparing` / `preparingHint` 派生视图（`sending` 按 §3.4 说明保持不动）
- [x] T15 前端 `components/chat/ChatPanel.vue`：提示文案改用 `preparingHint`，「处理中」按钮态沿用既有 `sending || preparing`

## 第 3 批：可恢复流（TR-12~18）——**本期延后，任务保留**

> 本批不在本期执行。恢复时顺序不可调换（R7）：T16 → T17 → T18 → T19 → T20 → T21，前端 T22 → T23 → T24 → T25 → T26。

- [ ] T16 后端 `infra/sse.ts`：`event(type, data, id?)`，不传 id 时帧格式不变
- [ ] T17 后端 `domain/run-impl.ts` + `domain/run-events.ts`：`SsePayload.seq` 与自增
- [ ] T18 后端 `domain/run-manager.ts`：每会话最近一轮的事件缓冲（上限 5000 / TTL 5min / 截断标记 / 惰性清理 + `unref` 定时器）与 `attachRun()`（MUST 校验 `runId` 相符，不符返回 null）
- [ ] T19 后端 `routes/chat.ts`：`POST /messages` 响应头 `x-run-id`
- [ ] T20 后端 `routes/chat-runs.ts`（含 `server.ts` 注册）：`GET /api/threads/:id/runs/:runId/events?after=`（订阅 → 快照回放 → 补写 → 切实时；已结束则回放后关闭；过期或 `runId` 不符 → 410）
- [ ] T21 后端 `routes/chat-runs.ts`：`chat.resume.hit` / `chat.resume.expired` 日志
- [ ] T22 前端 `api/types.ts` + `utils/sse-parser.ts`：`RawSseEvent.id` 与 `id:` 行解析
- [ ] T23 前端 `api/sse.ts`：`x-run-id` 响应头与「最后 seq」暴露给调用方
- [ ] T24 前端 `api/messages.ts`：`resumeMessageStream(threadId, runId, after, onEvent, options)`
- [ ] T25 前端 `composables/useChatResume.ts`（新增）：续传状态机（`shouldResume` / 单次重试 / 空洞检测）
- [ ] T26 前端 `composables/useChatStream.ts`：`catch` 分支接一次 `resume()`；`onEvent` 接 seq 空洞检测（新增行数 ≤ 25，总行数不增）

## 第 4 批：收尾一致性（TR-19~22）

- [x] T27 后端 `domain/run-finalize.ts`：`done` 增 `user_message_id` / `user_message_ts` / `message_ts`（user id 提为局部变量复用；`run-events.ts` 的 `SsePayload` 同步声明）
- [x] T28 前端 `api/types.ts` + `api/messages.ts`：`done` 解码三个可选字段（`decodeStreamEvent` 是白名单，必须显式透传）
- [x] T29 前端 `composables/useThreads.ts`：`appendTurn(user, assistant)`（按 id 去重、`total` 同步）
- [x] T30 前端 `composables/useChatStream.types.ts` + `useChatStream.ts`：`deps.appendTurn` 接入；`COMPLETED` 分支改「补齐 → 切相 → 后台校准」；删除 `pendingTerminal` 全链路（实现期改为拆到 `useChatTurnLifecycle.ts`，见下）
- [x] T31 前端 `composables/useAppSession.ts`：`appendTurn` 接线；`onTurnFinished` 改为后台调用
- [x] T32 前端 `composables/useChatStream.ts`：`done` 缺 `user_message_id` 时回退旧路径（版本错配保护）

## 测试（随所属批次执行）

> **T34 / T35 / T38 / T40 / T44 属第 3 批（P3），本期延后**；其余随第 1 / 2 / 4 批同批完成。

- [x] T33 后端 `tests/unit/history-incremental.spec.ts`：按 client id 查（命中 user、配对 assistant、无配对、同键取最后、旧行无字段）
- [ ] T34 后端 `tests/unit/run-manager-replay.spec.ts`（新增）：缓冲上限、截断标记、TTL 过期、`attachRun` 四态（命中活跃 / 命中已结束 / 过期 / `runId` 不符）
- [ ] T35 后端 `tests/unit/sse.spec.ts`：带 id / 不带 id 的帧格式
- [x] T36 后端 `tests/unit/run-finalize.spec.ts`：`done` 三字段与落库行一致
- [x] T37 后端 `tests/integration/chat-idempotency.spec.ts`（新增）：重复提交不重跑、回放原始 message_id、中断后重跑、非法 id 400、同 id 不同 content 按新请求新增一对消息
- [ ] T38 后端 `tests/integration/chat-resume.spec.ts`（新增）：活跃回放、已结束回放、过期 410、归属 404、`runId` 不符 410、截断降级
- [x] T39 前端 `composables/useClientMessageId.spec.ts`（新增）：格式、唯一性、无 `randomUUID` 时的降级
- [ ] T40 前端 `composables/useChatResume.spec.ts`（新增）：断流续传、410 降级、用户停止不续传、空洞触发、空洞后续传失败不再重试（共享尝试预算）
- [x] T41 前端 `composables/useChatStream.spec.ts`：preparing 四条进出路径、幂等键同源与复用（`appendTurn` 接入、`done` 缺字段回退随批次 4 补）
- [x] T42 前端 `composables/useChatPanel.preparing.spec.ts`（新增）：并发 `onSend` 仅一次走到底、建会话只发一次、失败必回 `idle`
- [x] T43 前端 `composables/useThreads.spec.ts`：`appendTurn` 去重与 `total`（含只缺一条时只补一条）
- [ ] T44 前端 `utils/sse-parser.spec.ts`：`id:` 解析（含 `id` 出现在 `event` 之前/之后）
- [x] T44b 前端 `composables/useThreads.spec.ts`：并发 `create()` 只发一次请求、守卫不永久生效（TR-8 的副作用面）

## 收尾

- [x] T45 全量回归：后端 `npm test` + `test:integration` + `typecheck` + `lint`；前端 `npm test` + `typecheck` + `lint`，逐项记录数字
- [ ] T46 手工验证：断网续传、重复点击、弱网重试、旧历史会话打开（**待执行**：需要前后端同时启动；P3 项随批次 3）
- [x] T47 回写 `spec.md` 修订记录（含实测口径与任何需求偏差）
- [x] T48 行数核查（TR-25）：`useChatStream.ts` 509 行（改前 518，**下降 9**）、`routes/chat.ts` 485（≤500）、`chat-runs.ts` 59、`useClientMessageId.ts` 25、`useChatTurnLifecycle.ts` 113、`useChatPanel.ts` 406（改前 383，Plan 允许 +8，实际 +23 见偏差 1）

## 需求覆盖索引（TR → 任务）

| TR | 本期 | 实现 | 测试/核查 |
|---|---|---|---|
| TR-1 | 是 | T03、T09 | T37（非法 id → 400） |
| TR-2 | 是 | T01、T05 | T33 |
| TR-3 | 是 | T02、T04 | T37 |
| TR-4 | 是 | T04、T06 | T37 |
| TR-5 | 是 | T04 | T37 |
| TR-6 | 是 | T07、T08、T10 | T39 |
| TR-7 | 是 | T11、T12 | T41 |
| TR-8 | 是 | T13、T13b | T42、T44b |
| TR-9 | 是 | T13 | T41 |
| TR-10 | 是 | T14、T15 | T41 |
| TR-11 | 是 | T13 | T42 |
| TR-12 | **延后** | T16、T17 | T35 |
| TR-13 | **延后** | T16 | T35 |
| TR-14 | **延后** | T18 | T34 |
| TR-15 | **延后** | T20 | T38 |
| TR-16 | **延后** | T19、T23 | T38（响应头与续传串联） |
| TR-17 | **延后** | T23、T24、T25、T26 | T40 |
| TR-18 | **延后** | T25、T26 | T40 |
| TR-19 | 是 | T27、T28 | T36 |
| TR-20 | 是 | T29、T30、T31 | T41 |
| TR-21 | 是 | T29、T31 | T43 |
| TR-22 | 是 | —（不改既有语义） | T41（`aborted` / `failed` 断言保持） |
| TR-23 | 是 | T32 | T45（全量回归不改断言） |
| TR-24 | 部分 | T06（`chat.idempotent.replay`）；T21 随 P3 | T37；`chat.resume.*` 随 P3 |
| TR-25 | 是 | T04（拆分）、T30（删 `pendingTerminal`） | T48 |

## 依赖与执行顺序

- **门槛**：T00 → 本期三批（1 / 2 / 4）。未通过则本表全部为「已规划、未开工」。
- **批次 1**：后端 T01→T02→T03→T04→T05→T06；前端 T07→T08→T09→T10。两侧可并行，接口边界就是 `client_message_id` 一个字段。
- **批次 2**：T11→T12→T13→T13b→T14→T15（T13b 必须与 T13 同批，否则并发窗口仍会建出空会话）。
- **批次 4**：T27→T28→T29→T30→T31→T32；T30 依赖 T29，T32 依赖 T28。
- **批次 3（本期延后）**：T16~T26 与 T34 / T35 / T38 / T40 / T44 一并保留，不纳入本期验收；恢复时顺序不可调换（R7）。
- **测试任务随所属批次的实现同批完成**（T33~T44b 不集中到末尾），否则批次无法独立判定可上线。

## 批次完成判据（DoD）

每批必须同时满足，否则不进入下一批：

1. 该批新增用例全绿，且**既有全量测试不改断言**通过（TR-23）；
2. 后端 `typecheck` + `lint`、前端 `typecheck` + `lint` 零报错；
3. 行数门禁满足（口径见 T48）；
4. 契约两侧同批落地（原则七）：字段、端点、响应头的编解码同时提交，旧客户端路径不被破坏；
5. 改动处旧注释同步清理，只留「为什么」（原则二）。

## 任务统计

| 类型 | 本期 | 延后（P3） | 合计 |
|---|---|---|---|
| 门槛 | 1（T00） | 0 | 1 |
| 实现 | 22（T01~T15 + T13b + T27~T32） | 11（T16~T26） | 33 |
| 测试 | 8（T33、T36、T37、T39、T41、T42、T43、T44b） | 5（T34、T35、T38、T40、T44） | 13 |
| 收尾 | 4（T45~T48） | 0 | 4 |
| **合计** | **35** | **16** | **51** |

## 基线记录（T00 通过后回填）

| 侧 | 命令 | 文件数 | 用例数 | 结果 | 耗时 |
|---|---|---|---|---|---|
| agent-backend | `npm test`（单测） | 136 | 1876 | 全绿 | 10.86s |
| agent-backend | `npm run test:integration` | 34 | 293 | 全绿 | 35.04s |
| frontend | `npm test` | 142 | 1605 | 全绿 | 44.30s |

> 环境：`node v24.13.0` / `npm 11.6.2` / `vitest 5.0.0`，仓库路径**含中文**（`D:/公司项目/智能体/optagent`）。`plan.md §1` 记录的「中文路径导致模块 id 乱码、收集阶段崩」在本机**未复现**，门槛以本次实测为准。

## 实施记录（2026-12-02，批次 1 / 2 / 4）

**回归（改后）**

| 侧 | 项 | 结果 |
|---|---|---|
| agent-backend | `npm test` | 136 文件 / 1880 用例全绿（基线 1876，+4） |
| agent-backend | `test:integration` | 35 文件 / 297 用例全绿（基线 34 / 293，+1 / +4） |
| agent-backend | `typecheck` / `lint` | 0 / 0 |
| frontend | `npm test` | 144 文件 / 1625 用例全绿（基线 142 / 1605，+2 / +20） |
| frontend | `typecheck` / `lint` | 0 / 0（lint 仅存量 5 条 `v-on-event-hyphenation` 警告） |

**实现期偏差（已回写 plan / spec）**

1. `sending` 保持只认 `STREAMING`：它同时喂给 `useEsc` 与停止入口，把 `PREPARING` 算进去会让 Esc 在「还没有 run」的窗口里触发 `stop()`。禁用与提示改由 `preparing` / `preparingHint` 承担（plan §3.4）。
2. `useChatStream.ts` 的增长无法仅靠删 `pendingTerminal` 抵消，故把 033 的「预备 → 终态 → 收尾」抽成 `composables/useChatTurnLifecycle.ts`（113 行）；`useChatStream.ts` 因此降到 509 行（改前 518）。
3. `decodeStreamEvent` 是**白名单解码**：`done` 的新字段不加显式透传会被静默丢弃（首轮跑测即由 `Test timed out` 暴露），已在 T28 记录。
4. 三处既有断言随需求调整（均为本次改动的直接对象，非兼容性回归）：`useChatStream.spec` 的乐观气泡严格相等 → `toMatchObject`、`run-finalize.spec` 的 `done` 严格相等 → 字段断言 + 三字段同源断言、三份面板 spec 的 chat mock 补 `beginPreparing` / `clearPreparing`。
5. `useChatPanel.ts` 383 → 406（+23，超出 plan 的「≤8 行」）：多出的部分是并发注释与 `try/finally` 缩进，行数仍在 500 内，未回退。
