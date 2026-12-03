# 034 实施计划：进行中轮次的可见性与刷新恢复

**Branch**: `034-inflight-run-recovery` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/034-inflight-run-recovery/spec.md`（6 个用户故事 / 29 条功能需求 / 6 条成功标准；澄清 5 项全部收敛，无待澄清项）

## 1. 摘要

三处缺口的修法各自独立、可分批交付：

1. **可见性**：会话元数据新增 `first_turn_at`（首轮开始即写入），`ThreadStore.list` 判据由「`created_at === updated_at`」改为「已开始过轮次 **或** 有活跃轮次」；活跃判据由路由注入 `runManager.hasActive`（已覆盖 `reserving` 占位，因此等 MCP 建连期也可见）。
2. **写入先行**：user 消息在 `RunManager.startRun` 内落盘（所有轮次入口的唯一汇聚点），收尾只写 assistant；`aborted` 保留 user 行，未被收尾的轮次由「最后一条是 user」派生为「未完成」。
3. **恢复**：刷新恢复改以详情接口为准（只有 404 或空壳才清指针）；`running` 时显示「仍在生成」并有界轮询、提供停止入口。

本期**不做**事件续流（033 P3），不引入依赖、不新增端点、不新增错误码。

## 2. Technical Context

**Language/Version**：Node ≥ 20（镜像 Node 22）／TypeScript 6 ESM（后端）；Vue 3 + TypeScript（前端）

**Primary Dependencies**：Fastify 5（后端 HTTP/SSE）、Vitest 5（两侧测试）、ESLint 10、`vue-tsc`（前端类型检查）；**零新增依赖**

**Storage**：文件系统（`meta.json` / `history.jsonl` / `tool-events.jsonl`），无数据库

**Testing**：后端 `npm run test`（单测）+ `npm run test:integration`（端点）+ `npm run test:coverage`；前端 `npm run test`（含同名 spec）。全部在宿主机本地执行

**Target Platform**：交付 Linux 容器（`agent-backend` 容器内 3000）；开发机 Windows

**Project Type**：web（前后端两个子项目：`agent-backend` + `frontend`）

**Performance Goals**：`GET /api/threads` P95 ≤ 500ms；刷新后恢复中位耗时 ≤ 1 次列表 + 1 次详情往返（本机 < 1s）

**Constraints**：单文件 ≤ 500 行；列表接口零 N+1（只读 `meta.json`）；不引入 `Last-Event-ID` 续流；`useChatStream.ts` 行数不增长

**Scale/Scope**：单用户并发 ≤ 3 轮；每（用户，数字人）会话规模数十至数百；改动两侧共约 20 个文件

## 3. Constitution Check

*GATE：Phase 0 前通过；Phase 1 设计后复核。*

| 原则 | 判定 | 依据 |
|---|---|---|
| 一、中文文档与规格驱动 | PASS | 本目录 5 份产物全中文；spec 已有修订记录；§10 的 6 条上游条文与实现同批回写 |
| 二、代码质量与模块化 | PASS | 判据在 `domain/thread-store.ts` 单点；路由只注入活跃判据；前端轮询与未完成判定落在新 composable，`useChatStream.ts` 不增长；新增/改动处只留必要注释 |
| 三、测试完备性 | PASS | 新增 `useRunningThreadWatch.ts` 配同名 spec；后端 `ThreadStore`/`RunFinalizer` 单测 + 两个端点集成；覆盖率门禁沿用；平台差异登记于 §11 |
| 四、无障碍 | PASS | 「生成中」用文本 + `aria-label`（不只靠颜色/动效）；停止/重试为原生 `button`，键盘可达；动效遵循 `prefers-reduced-motion` |
| 五、性能与一致性 | PASS | §8.4 记录 P95 口径；列表零 N+1；`meta.json` 改原子替换；轮询有界（3s / 10min 上限 / 单飞）；删除仍二次确认 |
| 六、依赖治理 | PASS | 零新增依赖（research D11） |
| 七、接口契约一致性 | PASS | 契约文档 `contracts/threads-api-delta.md`、前端 `api/types.ts`、后端 mapper、测试四处同批更新；`running` 可选 |
| 八、测试部署简单可控 | PASS | 沿用既有 `npm run gate` 与前端四项；quickstart 提供非交互打点 |
| 九、优雅降级与可观测 | PASS | user 落盘失败不阻断本轮并记 `chat.user_message.persist_failed`；轮询失败一次即降级为静态提示；停止失败提示「远端状态未知」 |

**存量补测待办结论（宪章文首第 1 条）**：本次**不发起**存量补齐专项。本特性只保证新增模块（`useRunningThreadWatch.ts`）与改动模块的新增行为有测试；剩余清单（宪章登记：`src/api/**` 7 个、`src/composables/**` 13 个，共 20 个模块仍为 0%）继续挂账，建议随各自下一次功能改动逐个补齐；若需集中补齐，另立特性，不并入本次。

**Phase 1 复核**：无新增违规；无 Complexity 例外需要豁免。

## 4. 技术决策（详见 [research.md](./research.md)）

| 编号 | 决策 | 关键理由 |
|---|---|---|
| D1 | 可见性判据用 `meta.first_turn_at`，不读历史文件 | 保持 009 FR-016「基于元数据、零 N+1」；避开同毫秒时间戳碰撞 |
| D2 | 活跃判据由路由注入 `list(..., { isActive })` | `hasActive` 已覆盖 `reserving`，天然覆盖等 MCP 建连的窗口；domain 不依赖运行态 |
| D3 | 写入先行落在 `RunManager.startRun` | 所有轮次（手动/定时/重试）的唯一入口；`history` 的按会话串行链保证 user 先于 assistant |
| D4 | 收尾只写 assistant；同 `client_message_id` 复用已落盘 user 行 | 写入先行后「只有 user 行」是正常中间态，不能重写 |
| D5 | 恢复以详情为准，仅 404 或空壳清指针 | 列表是可见集合，不是存在集合 |
| D6 | 本期有界轮询，不做事件续流 | 续流属 033 P3；轮询与其正交、可平滑替换 |
| D7 | 未完成轮次由数据派生，不落占位消息 | 崩溃场景没有收尾钩子，占位覆盖不到 |
| D8 | 停止入口在新 composable，不改 `chat.stop` 守卫 | 避免改变 Esc / 停止按钮的既有语义 |
| D9 | 列表项下发 `running` | 左栏需显示任意条目的生成中；逐项拉详情会退化 |
| D10 | `meta.json` 改 tmp + `renameSync` 原子替换 | `touch` 频率翻倍，半写会让会话直接从列表消失 |
| D11 | 零新增依赖 | 宪章原则六 |
| D12 | 平台差异与测试落点 | 见 §11 |

## 5. 后端设计（文件级）

### 5.1 `src/domain/thread-store.ts`

- `ThreadMeta` / `MetaFile` 增可选 `firstTurnAt` / `first_turn_at`；`get()` 映射。
- 新增 `markTurnStarted(userId, agentName, threadId): boolean`：读 meta → `updatedAt = now`、`firstTurnAt ??= now` → 写回；异常返回 `false`（由调用方记日志）。**写入一次后不再改写** `firstTurnAt`。
- `writeMeta` 改原子替换：写 `meta.json.tmp` → `renameSync`；失败降级 `writeFileSync` 并返回 `false`（新增返回类型或内部告警回调）。
- `list(userId, agentName, opts?: { isActive?: (threadId: string) => boolean })`：
  - `active = opts?.isActive?.(m.threadId) ?? false`；
  - `started = m.firstTurnAt != null || m.updatedAt !== m.createdAt`（与 `data-model.md §5` 的 `first_turn_at != null` 同口径）；
  - `if (!started && !active) continue`；
  - 崩溃窗口定向校验：`started && !active && m.updatedAt === m.firstTurnAt && !this.history?.hasAny(...)` → `continue`；
  - 排序、标题派生不变。

### 5.2 `src/domain/history.ts`

- 新增 `hasAny(userId, agentName, threadId): boolean`：`statSync` 文件存在且 `size > 0`；异常返回 `false`。O(1)，不解析内容。

### 5.3 `src/domain/run-impl.ts`

- 新增 `userRecord: HistoryMessage`（初始 `{ role: 'user', content: '' }`）。
- 新增 `userPersisted: Promise<boolean>`（默认 `Promise.resolve(true)`，便于复用路径）。

### 5.4 `src/domain/run-consume.ts`

- 抽出 `buildStoredUserMessage(opts: StartRunOptions): HistoryMessage`（现 `run-consume.ts:53-61` 的规则：content / 附件 / 技能 / 展示原文 / `client_message_id`），导出供 `startRun` 复用。
- `consumeTurn` 不再自建 `storedUserMessage`，改用 `run.userRecord`；`finalizer.done/error` 传 `run.userRecord`。

### 5.5 `src/domain/run-manager.ts`

- `RunManagerDeps` 增 `onRunStarted?: (userId, agentName, threadId) => boolean`。
- `StartRunOptions` 增 `reuseUserMessage?: HistoryMessage`（幂等复用路径）。
- `startRun` 顺序（同步段）：

```text
1. 构建/复用 run.userRecord（reuseUserMessage 优先，否则 buildStoredUserMessage）
2. onRunStarted(...)            // 写 first_turn_at + updated_at；失败记 thread.first_turn.persist_failed
3. reuseUserMessage ? userPersisted = true
                    : userPersisted = history.append(run.userRecord).then(()=>true).catch(log=>false)
4. active.set(...) / 清理 reserving / cancelRequested
5. consume(...)
```

> 第 3 步的 `history.append` 在调用时即入串行链，assistant 的后续写入必然排队在其后。

### 5.6 `src/domain/run-finalize.ts`

- `done` / `error`：`const ok = await run.userPersisted`；`ok === false` 时补写 user 行（保持既有「落盘失败仍留痕」）；随后只写 assistant + flush toolEvents。
- `user_message_id` / `user_message_ts` 取 `run.userRecord.id` / `.ts`（开始时定稿，收尾不再生成）。
- `aborted` 保持不变（不写任何历史）。

### 5.7 `src/routes/chat-runs.ts` + `src/routes/chat.ts`

- `chat-runs.ts` 增 `findReusableUserRow(ctx, { userId, agentName, threadId, clientId, content })`：命中 `findByClientMessageId` 且 `assistant === undefined` 且 `content` 一致 → 返回该 user 行；否则 `null`。
- `chat.ts` 在 `maybeReplayHit` 之后、`acquireQuota` 之前取该行，传入 `startRun({ reuseUserMessage })`；命中的情况记 `chat.user_message.reused`（info，字段含 `thread_id` / `client_message_id`）。
- `maybeReplayHit` 内的 `hasActive` 早退保留（轮次进行中不回放）；相关注释按新事实改写（「user 行已落盘」不再等价于「中断」）。

### 5.8 `src/routes/threads.ts`

- `GET /api/threads`：`list(userId, agentName, { isActive: (id) => ctx.runManager.hasActive(id) })`；映射时补 `running: ctx.runManager.hasActive(m.threadId)`。
- `GET /api/threads/:id`：不改字段；确认 `running` 与列表同源（已是）。

### 5.9 `src/server.ts`

- `new RunManager({ ..., onRunStarted: (u, a, t) => threadStore.markTurnStarted(u, a, t) })`；`false` 时 `logger.warn({ event: 'thread.first_turn.persist_failed', ... })`。

## 6. 前端设计（文件级）

### 6.1 `src/api/types.ts`

- `Conversation` 增 `running?: boolean`。

### 6.2 新增 `src/composables/useRunningThreadWatch.ts`（≤ 200 行）

```ts
interface RunningThreadWatchDeps {
  activeThreadId: Ref<string | null>
  running: Readonly<Ref<boolean>>
  messages: Readonly<Ref<Message[]>>
  /** 纯取数：只发请求，不写 store、不碰 error */
  detail(threadId: string, opts?: { limit?: number }): Promise<ThreadDetail>
  /** 由 useThreads 注入：静默写入详情（不写 error）；merge 时按 id 合并并保留已加载条数 */
  applySnapshot(detail: ThreadDetail, opts?: { merge?: boolean }): void
  pageSize: number
  loadList(): Promise<void>
  stopRun(threadId: string): Promise<void>
  toast?: ToastStore
  intervalMs?: number   // 缺省 3000
  maxMs?: number        // 缺省 10 分钟
  now?: () => number
}
```

- **自动启停**：内部 `watch([activeThreadId, running])` —— `running && activeThreadId` 时 `start()`；`running === false` 或切换会话时 `stop()`。视图层不再手动调用 `start()`（否则「切走再切回」不会恢复轮询）。
- `start()`：`setTimeout` 链（单飞），不并发请求。
- 每次 tick：`detail(activeId, { limit: max(pageSize, messages.length) })` → `applySnapshot(detail, { merge: true })`（静默、按 `id` 合并，避免把用户 `loadMore` 展开的历史折叠回尾部一页）；若 `running === false` 则再 `loadList()` 并 `stop()`。
- 失败处理：单次 tick 失败静默重试 1 次；仍失败则 `stop()` 并 `toast`（MUST NOT 写入 `threads.error`，否则会每 3s 闪一次错误）。
- 落点：静默读取与按 `id` 合并由 `useThreads.applySnapshot(detail, { merge })` 承担（不写 `error`、不整体替换已加载历史）；`useRunningThreadWatch` 只负责节奏与调度，不直接改 `messages`。
- **页面可见性**：`document.visibilityState === 'hidden'` 时暂停计时；变回 `visible` 立即 tick 一次（浏览器对隐藏标签的定时器会节流到约 1 分钟）。
- `stop()`：清定时器、`watching = false`；组件卸载时由调用方兜底。
- `stopRun()`：调 `stopRun(activeThreadId)`，保持观察直至 `running` 收敛；失败提示「远端状态未知」。
- `timedOut: Ref<boolean>`：达上限后停止请求，界面显示静态提示。
- `unfinished: ComputedRef<Message | null>`：`!running && messages.at(-1)?.role === 'user'` 时返回该消息。

### 6.3 `src/views/WorkbenchView.vue`

- `restoreThread`：

```text
target = initialThreadId
await threads.select(target)
if error.code === 'THREAD_NOT_FOUND' → clearActive + rememberActiveThread(null)
else if !error && threads.total === 0 && !threads.running → 同上（空壳）
else 保留（watch 由 composable 内部按 activeId + running 自动启停，此处不手动 start）
```

- `busy` 拆分为：`streaming`（`phase === STREAMING`，用于禁用切换）与 `threadRunning`（服务端在跑，用于标记与发送禁用）。
- 删除确认文案按「本端在收流 / 服务端在跑」分支。
- 传入 `HistorySidebar` 的 `disabled` 改为 `streaming`，`running` 改由列表项自带。

### 6.4 `src/composables/useChatPanel.ts`

- `onSend` 首行补守卫：`if (threads.running.value && chat.phase.value !== RUN_PHASE.STREAMING) { toast.push('info', '本轮仍在生成，请等待完成或先停止'); return false }`。
- 重试入口复用既有 `reuseClientMessageId` 机制；未完成轮次的重试**不传**旧键（生成本轮内容的是历史消息，非「同一次意图」的重发）。

### 6.5 组件

- 新增 `components/chat/TurnRecoveryNotice.vue`：`mode: 'running' | 'unfinished'`，`emits: stop | retry`；文本 + `role="status"`；按钮原生 `<button>`。
- `components/chat/ChatPanel.vue`：渲染通知；`running && !streaming` 时发送禁用并展示原因（通过 `RunRecoveryNotice` 的 running 态承载）。
- `components/layout/HistorySidebar.vue`：`:disabled="streaming"`；`:running="thread.running === true || (streaming && thread.thread_id === activeId)"`。
- `components/layout/HistoryItem.vue`：`running` 文案改为可读的「生成中」+ `aria-label`。

### 6.6 `src/composables/useAppSession.ts`

- 装配 `runningWatch`（依赖 `threads` 的 `refresh/loadList/running/messages` 与 `threadsApi.stop`）。
- `onTurnFinished` 保持不变（正常收尾路径）。

## 7. 项目结构（本特性的真实落点）

```text
specs/034-inflight-run-recovery/
├── spec.md
├── plan.md                 # 本文件
├── research.md             # Phase 0
├── data-model.md           # Phase 1
├── contracts/
│   └── threads-api-delta.md
└── quickstart.md

agent-backend/
├── src/domain/thread-store.ts        # 改：first_turn_at / markTurnStarted / list 判据 / 原子写
├── src/domain/history.ts             # 改：hasAny
├── src/domain/run-impl.ts            # 改：userRecord / userPersisted
├── src/domain/run-consume.ts         # 改：buildStoredUserMessage 复用 run.userRecord
├── src/domain/run-manager.ts         # 改：onRunStarted / reuseUserMessage / 写入先行
├── src/domain/run-finalize.ts        # 改：只写 assistant
├── src/routes/chat.ts                # 改：复用判定接线
├── src/routes/chat-runs.ts           # 改：findReusableUserRow + 日志
├── src/routes/threads.ts             # 改：list 活跃判据 + running 字段
├── src/server.ts                     # 改：装配 onRunStarted
└── tests/{unit,integration}/         # 改/新：见 §8

frontend/
├── src/api/types.ts                  # 改：Conversation.running
├── src/composables/useRunningThreadWatch.ts   # 新
├── src/composables/useThreads.ts              # 改：新增 applySnapshot（静默 + 按 id 合并）
├── src/composables/useChatPanel.ts            # 改：发送守卫
├── src/composables/useAppSession.ts           # 改：装配
├── src/views/WorkbenchView.vue                # 改：恢复判据 / 切换可用性 / 删除文案
├── src/components/chat/TurnRecoveryNotice.vue # 新
├── src/components/chat/ChatPanel.vue          # 改：渲染通知与禁用原因
└── src/components/layout/{HistorySidebar,HistoryItem}.vue  # 改：running 标记与禁用条件
```

**Structure Decision**：沿用既有「前后端两子项目」结构，不新增包、不新增构建入口；所有新文件落在既有目录约定内（`domain/`、`composables/`、`components/chat/`）。

## 8. 测试落点与门禁

### 8.1 后端单测

| 文件 | 用例要点 |
|---|---|
| `tests/unit/thread-store.spec.ts` | `first_turn_at` 只写一次；新会话不可见 → 开跑后可见；存量兼容判据；崩溃窗口（有 `first_turn_at` 无消息）不返回；`hasAny` 为真时返回；`isActive` 为真时返回；原子写失败降级 |
| `tests/unit/run-manager.spec.ts` | `startRun` 先写 `first_turn_at` 再入队 user 行；`reuseUserMessage` 不新增 user 行；`onRunStarted` 失败不影响开跑 |
| `tests/unit/run-finalize.spec.ts` | `done`/`error` 只写 assistant；`user_message_id`/`ts` 取 userRecord；`userPersisted=false` 时补写 user；`aborted` 不写 |
| `tests/unit/history.spec.ts` | `hasAny` 空文件/无文件/有行三态 |

### 8.2 后端集成

| 文件 | 用例要点 |
|---|---|
| `tests/integration/threads.spec.ts` | 等 MCP 期间列表含该会话且 `running: true`；未发消息的会话不返回；详情 200 且 `total ≥ 1`；空壳详情返回 200 且 `running: false` |
| `tests/integration/chat.spec.ts` | 工具等待期历史已有 user 行；收尾后恰好两条；停止后仅 user 行；同 `client_message_id` 重试不重复 user 行；`replay` 行为不变 |

### 8.3 前端测试

| 文件 | 用例要点 |
|---|---|
| `src/composables/useRunningThreadWatch.spec.ts` | 进入/退出观察；结束后拉一次并 `loadList` 停止；切会话即停；达上限停止；单次失败重试一次后降级；tick 不写 `error`；已 `loadMore` 的历史不被折叠；`unfinished` 判定（仅 user 行 → 命中；有 assistant → 不命中） |
| `src/composables/useThreads.spec.ts` | 新增 `applySnapshot`：`merge` 按 `id` 合并、保留已加载条数；不写 `error`；`running` / `total` / `pending_*` 同步 |
| `src/components/chat/TurnRecoveryNotice.spec.ts` | 两态文案、stop/retry 事件、`role="status"`、`prefers-reduced-motion` |
| `src/views/WorkbenchView.spec.ts` | 详情 200 但列表缺失 → 保持选中；404 → 清指针；空壳 → 回空态；`running && !streaming` 可切换；删除文案两态 |
| `src/components/layout/HistorySidebar.spec.ts` | 条目 `disabled` 只由 `streaming` 决定；`running` 标记与无障碍文本 |
| `src/composables/useChatPanel.*.spec.ts` | `running && !streaming` 时 `onSend` 被拒且不清草稿 |

### 8.4 门禁与性能口径

```powershell
cd d:/公司项目/智能体/optagent/agent-backend; npm run gate
cd d:/公司项目/智能体/optagent/frontend; npm run lint; npm run typecheck; npm run test:coverage; npm run build
```

- **P95 口径**：本机直连后端（不经 gateway），`GET /api/threads`；预热 5 次、样本 ≥ 20；目标 ≤ 500ms；测量脚本复用 `agent-backend/scripts/perf.ts` 或同口径临时脚本，结果写入本文件 §12。
- **行数门禁**：`useChatStream.ts` 行数不得增长；新增 `useRunningThreadWatch.ts` ≤ 200 行；`thread-store.ts` / `run-manager.ts` 改动后仍 ≤ 500 行。
- **覆盖率门禁**：本次新增/改动的 `frontend/src/api`、`src/composables`、`src/utils` 语句覆盖率 ≥ 80%；`agent-backend` 的 `domain/` 语句覆盖率 ≥ 80%；全局地板 53 / 59 / 42 / 52 只上不下，任一项低于地板即判失败（宪章原则三与文首第 2 条）。

**门禁实测（2026-12-03）**

| 项 | 结果 |
|---|---|
| 后端 `typecheck` / `lint` | 0 错误 / 0 告警 |
| 后端全量测试 | 173 files / 2214 用例全绿（`--maxWorkers=4`）。**注意**：默认并发（20+ workers）下曾在 `produced` / `intent-focus-store` / `run-manager-tool-events` 等**与本特性无关**的文件上出现间歇失败（单独复跑全绿），属既有测试的临时目录竞争，登记为存量问题、不在本特性内修 |
| 前端 `typecheck` / `lint` | 0 错误（lint 5 个 warning 均为 `z-gantt-table` / `datapage` 存量） |
| 前端全量测试 | 148 files / 1662 用例全绿 |
| 行数门禁 | `useRunningThreadWatch.ts` 196 行（≤200）；`thread-store.ts` 372 行、`run-manager.ts` 460 行（≤500）；`useChatStream.ts` 未增长 |
| 覆盖率（`--coverage`） | 后端 All files **88.88 / 82.30 / 90.25 / 90.50**（语句/分支/函数/行）。本次改动文件（语句）：`thread-store` 96.55、`run-manager` 89.39、`run-consume` 88.69、`run-finalize` 100、`run-impl` 100、`history` 88.38 |
| 前端覆盖率 | All files **85.69 / 81.37 / 82.41 / 87.14**（148 files 全绿，无阈值失败） |
| 构建 | 后端 `tsc` 通过；前端 `vue-tsc --build --force` + `vite build` 通过（仅既有 chunk 体积警告） |
| P95 | 16.70 ms（口径见 §12） |

## 9. 实施顺序（建议批次）

| 批次 | 内容 | 可独立验证 |
|---|---|---|
| 1 | 后端可见性：`first_turn_at`、`markTurnStarted`、`list` 判据、列表 `running`、`hasAny`、原子写 | 等 MCP 时 `GET /api/threads` 已含该会话 |
| 2 | 后端写入先行：`userRecord` / `userPersisted` / `startRun` 顺序 / finalize 只写 assistant / 幂等复用 | 等待期历史已有 user 行；停止后仍保留 |
| 3 | 前端恢复：`restoreThread` 判据、`useRunningThreadWatch`、通知组件、发送守卫、停止入口 | 刷新后自动恢复并可停止 |
| 4 | 前端可用性：切换条件、`running` 标记、删除文案 | 刷新后不被困住 |
| 5 | 上游回写 + 全量门禁 + P95 记录 | §8.4 全绿 |

> 批次 1/2 是后端一致性改造，必须先于批次 3/4 合入（否则前端判据拿不到 `running` 与 user 行）。

## 10. 风险与缓解

| 风险 | 缓解 |
|---|---|
| R1 同毫秒时间戳 | 不依赖时间戳相等，使用 `first_turn_at` |
| R2 两次写之间崩溃 | FR-005 定向校验（`updatedAt === firstTurnAt && !hasAny` 才跳过） |
| R3 与 033 幂等冲突 | 复用 `findByClientMessageId` + `reuseUserMessage`；同批回写 033 TR-5；集成用例锁定「一条 user + 一条 assistant」 |
| R4 轮询与停止竞争 | 以详情 `running` 收敛；失败一次即降级；`stopRun` 不清空界面 |
| R5 删除进行中会话 | 现网已具备：`DELETE /api/threads/:id` 先 `stop()` → `awaitIdle(5s)` → `dispose` → `delete`（`routes/threads.ts:193-216`）。需验证两点：① 5s 超时后本轮收尾落盘 MUST NOT 重建已删目录；② 删除后前端不残留「生成中」（由 T059 覆盖） |
| R6 行数门禁 | 新逻辑落 `useRunningThreadWatch.ts` 与 `TurnRecoveryNotice.vue` |
| R7 双状态源 | `STREAMING` 时以本端为准；否则以 `running` 为准；矛盾时不做破坏性动作 |
| R8 轮询与收尾刷新并发 | 复用 032 的「迟到响应不覆盖当前会话」校验 + 按消息 `id` 去重 |

## 11. Complexity Tracking

**宪章违规**：无。

**平台差异（本地 Windows / 交付 Linux）**

| 项 | 风险 | 处置 |
|---|---|---|
| `renameSync` 覆盖目标 | Windows 可能被杀毒/索引短暂占用（EPERM） | 捕获后降级直写 + `thread.meta.write_failed` 告警；单测覆盖失败分支 |
| 中文路径 | 既有 `fs-safe` 口径 | 新增写入全部经 `threadDir`/`dirs.ts`，不自行拼路径 |
| 行尾 | JSONL 仅写入 LF | 复用既有 `appendFile`；不引入 CRLF 敏感解析 |

**范围裁剪（非违规）**：不做事件续流（033 P3）、不做跨进程续跑、不做多标签同步，均已在 `spec.md §3` 声明。

## 12. 修订记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 初稿：Technical Context、宪章九条核对与存量补测结论、D1~D12 决策（详见 `research.md`）、后端/前端文件级设计、5 批实施顺序、测试落点与 P95 口径、平台差异登记 |
| 2026-12-02 | v1.1（analyze 修订）：轮询改为静默详情 + 按 `id` 合并并保留已加载条数（避免折叠 `loadMore` 结果、避免错误每 3s 闪现）；补覆盖率门禁阈值（≥80% + 地板 53/59/42/52）；存量补测清单按宪章修正为 7/13；`firstTurnAt` 判空统一 `!= null`；R5 依据既有 `DELETE` 实现改写；新增分析补充任务 T059/T060 |
| 2026-12-02 | v1.2（第二轮 analyze 修订）：轮询依赖接口去掉 `refresh()`，改为「`detail` 纯取数 + `applySnapshot` 静默落库」，与正文一致；补 `useThreads.spec.ts` 用例落点并同步 watch 的测试要点；T019 改为注入式依赖、恢复 `[P]`，消除 T019↔T023 的顺序矛盾；Phase 8 补「P1 但属横切回归」的理由 |
| 2026-12-03 | v2.0（实现完成）：批次 1~5 全部落地。补充实现层差异：① `hasAny` 用 `readFileSync + trim()`（空白半写文件不算有内容），而非 `statSync size>0`；② `onRunStarted` 落在 `RunManager.startRun`（手动/定时/重试的唯一汇聚点），`server.ts` 装配并在失败时记 `thread.first_turn.persist_failed`；③ 发送守卫的判据抽为纯函数 `frontend/src/utils/can-start-turn.ts`（`blockedByRunningTurn`），以便独立单测；④ 删除确认文案的判据改为"目标条目自身的 `running`"（`FR-022`）。6 条上游回写已完成（009 spec/plan/data-model、002 TR-68、033 TR-5、`history.ts` 失效注释、`WorkbenchView` 的 FR-036 引用）。 |
| 2026-12-03 | v2.1（门禁收口）：coverage 与 build 全部通过（数字见 §8.4）；`useThreads.select` 的返回值由 `void` 改为 `boolean`（`refresh` 失败或响应迟到都算"未恢复"），`restoreThread` 据此决定是否回空态——原实现若沿用 `error` 判空，会在轮询静默写库后误判。前端 `vue-tsc --build --force` 复查 0 错误（`--noEmit` 不会走 project references，勿混用）。 |
| 2026-12-03 | **P95 实测（§8.4 口径）**：`GET /api/threads`，100 条已收尾会话 + 1 条活跃轮次（等模型返回期间），同进程 `app.inject` 全链路（含 JSON 序列化），预热 20 次后取 200 个样本 → **P50 = 12.51 ms，P95 = 16.70 ms，max = 42.97 ms**（Windows 11 / Node 20 本机，单进程，未计入网络）。目标 ≤ 500 ms，**通过**。 |
