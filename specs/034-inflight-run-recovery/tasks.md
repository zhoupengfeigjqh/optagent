# Tasks: 034 进行中轮次的可见性与刷新恢复

**Input**: `specs/034-inflight-run-recovery/`（`spec.md` / `plan.md` / `research.md` / `data-model.md` / `contracts/threads-api-delta.md` / `quickstart.md`）

**Prerequisites**: `plan.md`（技术栈与文件级落点）、`spec.md`（6 个用户故事 / 29 条 FR / 6 条 SC）

**Tests**: 本项目宪章原则三为 **NON-NEGOTIABLE**，测试不是可选项——新增模块必须同名 spec，后端核心业务必须有单测，两个端点必须有集成用例。

**范围口径（方案 A）**：本期只做「会话与上下文不丢 + 状态可查 + 有界轮询」。**不做** 033 P3（事件序号 / 服务端事件缓冲 / 续传端点 / 前端续流），刷新后看不到已生成的流式正文与工具进度；该能力另立一期（需补 `active_run_id` + `after=0` 回放）。

**Format**: `[ID] [P?] [Story] 描述 + 文件路径`；`[P]` 仅用于「不同文件且无未完成依赖」的任务。

## 路径约定

- 后端：`agent-backend/src/...`、`agent-backend/tests/{unit,integration}/...`
- 前端：`frontend/src/...`
- 文档：`specs/034-inflight-run-recovery/...`

---

## Phase 1: Setup

**Purpose**：动工前的基线与门禁确认。

- [x] T001 跑通两侧全量测试并记录基线（`agent-backend`：`npm run test` + `npm run test:integration`；`frontend`：`npm run test`），结果写入 `specs/034-inflight-run-recovery/plan.md` §8.4 / §12；若失败，按 `specs/033-chat-turn-reliability/plan.md` §1 的环境漂移口径处理
- [x] T002 [P] 核对门禁可用：`agent-backend/package.json` 的 `gate` 脚本与 `frontend/package.json` 的 `lint/typecheck/test:coverage/build`，实际命令与结论已补到 `specs/034-inflight-run-recovery/plan.md` §8.4

**Checkpoint**：基线为绿，门禁命令确认可用。

---

## Phase 2: Foundational（阻塞所有故事）

**Purpose**：后端可见性与写入先行的底盘，以及前端类型。**必须全部完成后再进入故事阶段。**

- [x] T003 [P] 在 `agent-backend/src/domain/thread-store.ts` 为 `ThreadMeta` / `MetaFile` 增加 `firstTurnAt` / `first_turn_at`（可选），`get()` 完成映射；`writeMeta` 改为「写 `meta.json.tmp` → `renameSync`」，失败降级直写并返回失败标记
- [x] T004 在 `agent-backend/src/domain/thread-store.ts` 新增 `markTurnStarted(userId, agentName, threadId): boolean`：`updatedAt = now`、`firstTurnAt ??= now`，写入一次后不再改写
- [x] T005 [P] 在 `agent-backend/src/domain/history.ts` 新增 `hasAny(userId, agentName, threadId): boolean`（`statSync` 存在且 `size > 0`，异常返回 `false`）
- [x] T006 在 `agent-backend/src/domain/thread-store.ts` 重写 `list(userId, agentName, opts?: { isActive })` 判据：`isActive || firstTurnAt 非空 || updatedAt !== createdAt`；对「已开始但本轮尚未收尾（`updatedAt === firstTurnAt`）且非活跃」的条目做一次 `hasAny` 定向校验，无消息则跳过
- [x] T007 [P] 在 `agent-backend/src/domain/run-impl.ts` 增加 `userRecord: HistoryMessage` 与 `userPersisted: Promise<boolean>`
- [x] T008 在 `agent-backend/src/domain/run-consume.ts` 导出 `buildStoredUserMessage(opts)`，`consumeTurn` 改用 `run.userRecord`，`finalizer.done/error` 传 `run.userRecord`
- [x] T009 在 `agent-backend/src/domain/run-manager.ts` 增加 `RunManagerDeps.onRunStarted` 与 `StartRunOptions.reuseUserMessage`，`startRun` 顺序固定为：构建/复用 `userRecord` → `onRunStarted`（写 `first_turn_at`）→ `history.append` 入队（或复用则跳过）→ 注册 `active` → `consume`
- [x] T010 在 `agent-backend/src/domain/run-finalize.ts` 让 `done`/`error` 先 `await run.userPersisted`，成功只写 assistant，失败补写 user；`user_message_id` / `user_message_ts` 取 `run.userRecord`；`aborted` 保持不写
- [x] T011 在 `agent-backend/src/routes/threads.ts` 让 `GET /api/threads` 传入 `isActive: (id) => ctx.runManager.hasActive(id)`，响应每项补 `running`
- [x] T012 在 `agent-backend/src/server.ts` 装配 `onRunStarted: (u, a, t) => threadStore.markTurnStarted(u, a, t)`，返回 `false` 时记 `thread.first_turn.persist_failed`
- [x] T013 [P] 在 `frontend/src/api/types.ts` 为 `Conversation` 增加 `running?: boolean`（与 `contracts/threads-api-delta.md` §1 对齐）
- [x] T014 在 `agent-backend/tests/unit/thread-store.spec.ts` 覆盖：`first_turn_at` 只写一次；新会话不可见 → 开跑后可见；存量兼容判据；崩溃窗口（`firstTurnAt` 有值但无消息）不返回；`isActive` 为真时返回；原子写失败降级
- [x] T015 在 `agent-backend/tests/unit/history-incremental.spec.ts` 覆盖 `hasAny`：无文件 / 空文件 / 有行三态
- [x] T016 在 `agent-backend/tests/unit/run-manager-onstarted.spec.ts` 覆盖：`startRun` 先 `onRunStarted` 后入队 user 行；`reuseUserMessage` 不新增 user 行；`onRunStarted` 失败不影响开跑
- [x] T017 在 `agent-backend/tests/unit/run-finalize.spec.ts` 覆盖：`done`/`error` 只写 assistant；`user_message_id`/`ts` 与已落盘值一致；`userPersisted=false` 时补写 user；`aborted` 不写
- [x] T018 在 `agent-backend/tests/integration/threads.spec.ts` 覆盖：等 MCP 期间列表含该会话且 `running: true`；从未开跑的会话不返回；收尾后 `running: false`

**Checkpoint**：后端可见性与写入先行可用，前端类型就绪，全部用户故事可开工。

---

## Phase 3: User Story 1 - 等 MCP 时刷新，会话仍在且显示生成中（P1，MVP）

**Goal**：刷新后会话不消失、自动恢复、显示「仍在生成」，结束后自动补齐结果。

**Independent Test**：在工具等待期刷新 → 左栏仍有该会话（`running: true`）、中栏自动恢复并显示本轮 user 消息与「本轮仍在生成」，本轮结束后 ≤3s 出现回答。

- [x] T019 [P] [US1] 新建 `frontend/src/composables/useRunningThreadWatch.ts`：依赖以**注入**方式提供（`detail` 纯取数、`applySnapshot` 落库，不直接 import `useThreads`，故不阻塞于 T023）；`watch([activeThreadId, running])` 自动启停；3s `setTimeout` 单飞；10 分钟上限；`hidden` 暂停、`visible` 立即 tick；每次 tick 取 `limit = max(pageSize, messages.length)` 后调 `applySnapshot(detail, { merge: true })`（静默：不写 `error`、按 `id` 合并、不整体替换已加载历史）；失败静默重试 1 次后降级并 `toast`；暴露 `watching` / `timedOut`
- [x] T020 [US1] 新建 `frontend/src/composables/useRunningThreadWatch.spec.ts`：进入/退出观察、结束后拉一次并 `loadList` 停止、切会话即停、达上限停止、失败降级、可见性切换；**已 `loadMore` 展开的历史不被 tick 折叠**（按 `id` 合并）；**tick 失败不写 `threads.error`**
- [x] T021 [P] [US1] 新建 `frontend/src/components/chat/TurnRecoveryNotice.vue`：`mode: 'running' | 'unfinished'`，先实现 running 态（文本 + `role="status"` + 原生按钮）
- [x] T022 [US1] 新建 `frontend/src/components/chat/TurnRecoveryNotice.spec.ts`：running 态文案、属性与无障碍断言
- [x] T023 [US1] 在 `frontend/src/composables/useThreads.ts` 增加 `applySnapshot(detail, { merge })`（静默写 `messages` / `total` / `running` / `pending_*`，不碰 `error`；`merge` 时按 `id` 合并并保留已加载条数），再在 `frontend/src/composables/useAppSession.ts` 装配 `useRunningThreadWatch`（依赖 `threads.detail` / `threads.applySnapshot` / `loadList` / `running` / `messages` / `pageSize` 与 `threadsApi.stop`）并对外暴露；同时在 `frontend/src/composables/useThreads.spec.ts` 增加 `applySnapshot` 用例（`merge` 按 `id` 合并并保留已加载条数、不写 `error`）
- [x] T024 [US1] 在 `frontend/src/views/WorkbenchView.vue` 重写 `restoreThread`：直接 `threads.select(target)`；仅 `THREAD_NOT_FOUND` 才清指针；恢复在途呈现加载态
- [x] T025 [US1] 在 `frontend/src/components/chat/ChatPanel.vue` 渲染 `TurnRecoveryNotice` 的 running 态（`running && phase !== STREAMING`）
- [x] T026 [US1] 在 `frontend/src/views/WorkbenchView.spec.ts` 覆盖：列表缺失但详情 200 → 保持选中且不清 `sessionStorage`/URL；404 → 清指针
- [x] T027 [US1] 在 `agent-backend/tests/integration/threads.spec.ts` 增加用例：工具等待期 `GET /api/threads/:id` 的 `total ≥ 1` 且末条为 `role: 'user'`，`running: true`
- [ ] T028 [US1] 执行 `specs/034-inflight-run-recovery/quickstart.md` 场景 A 手工验证并记录结果（含 3 次加载的恢复耗时）

**Checkpoint**：US1 独立成立——会话不再消失，状态可查，结果自动补齐。

---

## Phase 4: User Story 2 - 发送后立刻刷新，上下文不丢（P1）

**Goal**：本轮提问在等待期间已落盘；重试同 `client_message_id` 不产生重复 user 行。

**Independent Test**：工具等待期读历史已有本轮 user 行；收尾后恰两条且行序稳定；未完成轮次重试后仍只有一条 user 行。

- [x] T029 [P] [US2] 在 `agent-backend/src/routes/chat-runs.ts` 新增 `findReusableUserRow()`：命中 `findByClientMessageId` 且无 assistant 且 `content` 一致时返回该 user 行；命中记 `chat.user_message.reused`
- [x] T030 [US2] 在 `agent-backend/src/routes/chat.ts` 接线：`maybeReplayHit` 之后取复用行并传入 `startRun({ reuseUserMessage })`；更新该文件内「user 行收尾才落盘」相关注释
- [x] T031 [US2] 在 `agent-backend/tests/integration/chat-idempotency.spec.ts` 与 `threads.spec.ts` 覆盖：同 `client_message_id` 重试不新增 user 行；正常完成恰两条且 user 在前；停止后仅 user 行保留
- [x] T032 [US2] 在 `agent-backend/tests/unit/run-manager-onstarted.spec.ts` 覆盖：user 落盘失败记 `chat.user_message.persist_failed` 且本轮继续；`done` 事件字段取自已落盘记录

**Checkpoint**：US2 独立成立——刷新后能看到「我刚说的话」。

---

## Phase 5: User Story 3 - 服务重启后不出现「点开是空」的会话（P1）

**Goal**：崩溃/重启后不产生可见空壳；有 user 行的会话可见并标注未完成。

**Independent Test**：构造三种态（崩溃窗口 / 优雅重启 / `aborted` 首轮），列表与详情均不呈现空壳；目录保留。

- [x] T033 [US3] 在 `agent-backend/tests/integration/threads.spec.ts` 覆盖：仅 `meta.json` 无消息的会话不出现在列表、详情仍 200 且 `total: 0`、目录未被删除
- [x] T034 [US3] 在 `frontend/src/views/WorkbenchView.vue` 增加空壳回退：详情成功但 `total === 0 && !running` → 回空态并清指针（不清除服务端数据）
- [x] T035 [US3] 在 `frontend/src/views/WorkbenchView.spec.ts` 覆盖：空壳 → 空态 + 清痕迹；恢复在途不渲染「空对话」
- [ ] T036 [US3] 执行 `quickstart.md` 场景 C（等待期杀进程 + 重启）并记录三种子情况的观察结果

**Checkpoint**：US3 独立成立——不出现空壳，也不误删目录。

---

## Phase 6: User Story 4 - 停止/断网后的未完成轮次可见可重试（P2）

**Goal**：未产生回复的轮次在刷新后可见，标记中性文案，重试以新一轮执行。

**Independent Test**：仅 user 行的历史 → 出现「本轮未生成回复」+ 重试；重试后新增一对消息，无重复 user 行。

- [x] T037 [P] [US4] 在 `frontend/src/composables/useRunningThreadWatch.ts` 增加 `unfinished` 派生（`!running && messages.at(-1)?.role === 'user'`），不新增持久化字段
- [x] T038 [US4] 在 `frontend/src/components/chat/TurnRecoveryNotice.vue` 实现 unfinished 态与 `stop` / `retry` 事件
- [x] T039 [US4] 在 `frontend/src/components/chat/ChatPanel.vue` 渲染 unfinished 通知并接线重试：**复用 `useChatPanel.onRetryTurn`**（`useChatPanel.ts:240-247`），以历史消息的 `content` + `attachments` 重发；刷新后 `chat.lastRetryableTurn` 为 `null`，故自然生成新的 `client_message_id`，不另写分支
- [x] T040 [US4] 在 `frontend/src/composables/useRunningThreadWatch.spec.ts` 与 `frontend/src/components/chat/TurnRecoveryNotice.spec.ts` 覆盖：仅 user 行命中、有 assistant 不命中、两种中断来源同一文案、事件触发
- [ ] T041 [US4] 执行 `quickstart.md` 场景 B（等待期点停止 → 刷新 → 重试）并记录结果

**Checkpoint**：US4 独立成立——中断不再「什么都没有」。

---

## Phase 7: User Story 5 - 刷新后不被「服务端在跑」困住（P2）

**Goal**：仅「本端在收流」时禁止切换；可发送守卫、可停止、删除有正确提示。

**Independent Test**：`running && !streaming` 时列表可点、发送禁用且有原因、停止可用；`streaming` 时列表禁用。

- [x] T042 [P] [US5] 在 `frontend/src/components/layout/HistorySidebar.vue` 把 `:disabled` 改为 `streaming`，`:running` 改由列表项自带（`thread.running === true || (streaming && thread.thread_id === activeId)`）
- [x] T043 [P] [US5] 在 `frontend/src/components/layout/HistoryItem.vue` 完善「生成中」标记：可读文本 + `aria-label`/`title`，不只靠颜色/动效；进行中条目的删除入口禁用
- [x] T044 [US5] 在 `frontend/src/views/WorkbenchView.vue` 把 `busy` 拆为 `streaming` 与 `threadRunning`，删除确认文案按两态分支（「本端正在收流」/「服务端仍在生成」）
- [x] T045 [P] [US5] 在 `frontend/src/composables/useChatPanel.ts` 的 `onSend` 首行加守卫：`running && phase !== STREAMING` → 提示并返回 `false`，不清草稿（判据抽为 `utils/can-start-turn.ts` 纯函数并单测）
- [x] T046 [US5] 在 `frontend/src/composables/useRunningThreadWatch.ts` 增加 `stopRun()`：调 `POST /api/threads/:id/stop`，保持观察直至 `running` 收敛；失败提示「远端状态未知」
- [x] T047 [US5] 在 `frontend/src/components/chat/ChatPanel.vue` 接线停止按钮（`running && !streaming` 时可见，调用 `runningWatch.stopRun()`）
- [x] T048 [US5] 组件测试：`HistorySidebar.spec.ts` / `HistoryItem.spec.ts` / `WorkbenchView.spec.ts` / `useChatPanel.*.spec.ts` 覆盖切换可用性、标记无障碍、删除文案、发送守卫

**Checkpoint**：US5 独立成立——刷新后仍可自由操作。

---

## Phase 8: User Story 6 - 旧客户端与旧数据零影响（P1）

**Goal**：无 `first_turn_at` 的旧 meta、旧历史、旧客户端行为不变。

**Independent Test**：旧 meta 会话仍可见；旧历史可读；旧客户端忽略 `running` 不报错；两侧全量测试不改断言通过。

**为什么排在故事之后**：US6 标 P1 指的是「阻塞发布」，不是执行顺序——它是横切回归，必须等 US1~US5 的新写入路径全部落地后才有意义，故置于最后。

- [x] T049 [US6] 在 `agent-backend/tests/integration/threads.spec.ts` 覆盖：无 `first_turn_at` 但有消息的旧 meta 仍出现在列表；旧 `history.jsonl` 可正常分页读取
- [x] T050 [US6] 在前端确认 `Conversation.running` 全部读取点都有缺省（列表渲染、侧栏、删除文案），并在 `frontend/src/views/WorkbenchView.spec.ts` / `HistorySidebar.spec.ts` / `HistoryItem.spec.ts` 增加 `running` 缺失的用例
- [x] T051 [US6] 跑两侧全量测试并记录到 `plan.md` §8.4 / §12：前端 148 files / 1662 用例、后端 173 files / 2214 用例（`--maxWorkers=4`）

**Checkpoint**：兼容零回归。

---

## Phase 9: Polish & 跨故事事项

- [x] T052 回写 6 条上游条文（`specs/034-inflight-run-recovery/plan.md` §11）：`009/spec.md` FR-016、`009/plan.md` D14、`009/data-model.md` §3、`002/spec.md` TR-68、`033/spec.md` TR-5（含 `routes/chat-runs.ts` 与 `domain/history.ts` 的失效注释）、`frontend/src/views/WorkbenchView.vue` 的 FR-036 引用漂移
- [x] T053 [P] 注释清理：按原则二逐个复核改动文件，删除复述代码/流水账注释，只留「为什么」
- [x] T054 [P] 行数门禁核查：`frontend/src/composables/useChatStream.ts` 行数不增长；`useRunningThreadWatch.ts` 196 行（≤200）；`thread-store.ts` 372 行 / `run-manager.ts` 460 行（≤500）
- [x] T055 P95 实测：`GET /api/threads`（100 会话 + 1 活跃、200 样本）→ P95 = 16.70 ms，口径与结果已填 `plan.md` §8.4 / §12
- [x] T056 全门禁：`agent-backend` 的 `typecheck` / `lint` / `test:coverage` / `build`；`frontend` 的 `lint` / `typecheck` / `test:coverage` / `build`（结论见 `plan.md` §8.4）
- [ ] T057 复跑 `quickstart.md` 场景 A~D，补齐 `plan.md` §12 的验收记录
- [x] T058 一致性核查：对照 `spec.md` 的 29 条 FR 与本文映射表逐条确认，检查 `contracts/threads-api-delta.md` 与实际响应一致

---

## Phase 10: 分析补充任务（可插入对应故事阶段执行）

- [x] T059 [US3] 在 `agent-backend/tests/integration/threads.spec.ts` 增加：删除进行中会话 → 本轮被 `stop` 且在 `awaitIdle(5s)` 内收尾、`DELETE` 返回 204、目录删除后不因收尾落盘而重建；前端不残留「生成中」（对应 `plan.md §10 R5`）
- [x] T060 [US2] 在 `agent-backend/tests/unit/run-manager-onstarted.spec.ts` 增加：015 定时任务路径（直接调 `startRun`）同样写 `first_turn_at`，列表可见（对应 `spec.md` 边界情况「定时任务会话」）

---

## Dependencies & Execution Order

### 阶段依赖

- **Phase 1**：无依赖，立即开始。
- **Phase 2**：依赖 Phase 1；**阻塞所有用户故事**（前端故事需要 `running` 与已落盘的 user 行）。
- **Phase 3~8**：依赖 Phase 2。US1 → US2 建议串行（US1 的「看到提问」依赖 Phase 2 的写入先行，US2 补齐幂等边界）；US3 依赖 US1 的恢复逻辑；US4 依赖 US2 的「仅 user 行」形态；US5 依赖 US1 的本地观察状态；US6 可在 US1 之后任意时刻做。
- **Phase 9**：依赖所需故事完成（至少 US1+US2+US3）。
- **Phase 10**：T059 属 US3、T060 属 US2，可在对应故事完成后立即执行；编号置后仅为保持既有编号稳定，不代表执行顺序。

### 故事依赖

| 故事 | 依赖 | 说明 |
|---|---|---|
| US1 | Phase 2 | 无其它故事依赖；MVP |
| US2 | Phase 2（可与 US1 并行开发，但合并顺序在 US1 之后） | 只动后端幂等与收尾 |
| US3 | US1 | 复用恢复判据与空态回退 |
| US4 | US2 | 依赖「历史仅 user 行」为常态 |
| US5 | US1 | 依赖 `running` 与本端 `phase` 的拆分 |
| US6 | US1、US2 | 兼容用例基于新写入路径 |

### 可并行示例

```text
开发者 A：T003 → T004 → T006（thread-store 一条线）
开发者 B：T005 → T015，随后 T007 → T008 → T010（history 与 run 链路）
开发者 C：T013 → T019 → T021 → T022（前端类型与轮询/通知骨架）
完成 Phase 2 后：A 做 US2（T029~T032），B 做 US3（T033~T036），C 做 US5（T042~T048）
```

---

## Implementation Strategy

### MVP First（US1）

1. Phase 1 基线 → Phase 2 底盘；
2. Phase 3（US1）交付：**会话不再消失、能看到提问、显示生成中、结束时自动出结果**；
3. 在 `quickstart.md` 场景 A 独立验收后即可演示。

### 增量交付

- US1（可见性 + 恢复）→ 演示；
- US2（上下文 + 幂等）→ 演示「刷新后看到我刚说的话」；
- US3（重启不空壳）→ 演示杀进程；
- US4 / US5（未完成轮次 / 交互）→ 收尾体验；
- US6 + Phase 9（兼容、回写、性能、门禁）。

### 本期明确不做

- 033 P3：事件序号、服务端事件缓冲、续传端点、前端续流（方案 B）；
- 跨进程续跑、多标签同步、工具事件实时可见（折中方案 C 亦不做）。

---

## 需求覆盖映射

| 需求 | 任务 |
|---|---|
| FR-001、FR-002 | T006、T011、T018 |
| FR-003 | T003、T004、T014 |
| FR-004 | T004、T009、T014 |
| FR-005 | T006、T014、T033 |
| FR-006 | T011、T013、T018 |
| FR-007~FR-009 | T007~T010、T016、T017、T027、T031 |
| FR-010 | T010、T017、T031 |
| FR-011 | T016、T029、T030、T031 |
| FR-012 | T009、T016、T032 |
| FR-013~FR-015 | T024、T026 |
| FR-016 | T024、T034、T035 |
| FR-017 | T019、T020、T023、T024、T025 |
| FR-018~FR-020 | T037~T040、T041 |
| FR-021~FR-023 | T042、T043、T044、T048 |
| FR-024、FR-025 | T045、T046、T047、T048 |
| FR-026 | T049、T050、T051 |
| FR-027 | T006、T054 |
| FR-028 | T055 |
| FR-029 | T054、T056 |
| 边界：删除进行中会话（plan §10 R5） | T059 |
| 边界：定时任务会话可见（015） | T060 |

---

## Notes

- 测试与实现同批提交；核心业务（`ThreadStore` / `RunFinalizer`）改动必须先有单测。
- 每批结束跑一次对应门禁，不攒到最后。
- 涉及同一文件的任务（`thread-store.ts`、`run-manager.ts`、`WorkbenchView.vue`、`ChatPanel.vue`、`useRunningThreadWatch.ts`）不得并行修改。
- 提交信息沿用仓库既有格式；本规格的实现与 6 条上游回写放在同一分支。

---

## 实施记录

### 2026-12-03 —— 可见性底盘（T003~T006、T012、T014、T015 完成）

**已完成**

- `thread-store.ts`：`ThreadMeta.firstTurnAt` / `MetaFile.first_turn_at` 与 `get()` 映射；`writeMeta` 改为 `meta.json.tmp` + `renameSync` 原子替换，异常降级直写并返回 `false`；新增 `markTurnStarted`（`firstTurnAt ??= now`，写一次不可变）；`list` 改为三态判据并接受 `{ isActive }`。
- `history.ts`：`hasAny` 落地。**与计划的差异**：用 `readFileSync + trim().length > 0` 而非 `statSync size > 0`——只有空白内容的半写文件不应被当作「有历史」。
- `run-manager.ts` + `server.ts`：`RunManagerDeps.onRunStarted` 在 `startRun` 内调用（此刻配额/实例/MCP 均已就绪），装配处写 `markTurnStarted` 并在 `false` 时记 `thread.first_turn.persist_failed`。**选择此落点而非路由**：手动对话与定时任务都经 `startRun` 汇聚，避免每个入口各写一遍。
- `routes/threads.ts`：`GET /api/threads` 注入 `isActive: (id) => runManager.hasActive(id)`。
- 测试：`thread-store.spec.ts`（8 条新增，含崩溃窗口、存量兼容、原子写降级）、`history-incremental.spec.ts`（`hasAny` 三态）、`run-manager-onstarted.spec.ts`（回调参数、异常不阻断、被拒开跑不回调）。

### 2026-12-03 —— 全批次落地（T007~T060）

**后端**

- 写入先行：`RunImpl.userRecord` / `userPersisted`；`buildStoredUserMessage` 在 `startRun` 定稿 `id`/`ts`；`history.append` 先于 `active` 注册；`finalize.done/error` 只写 assistant，`userPersisted === false` 时才在其前补写 user；`aborted` 不写。
- 幂等：`chat-runs.findReusableUserRow()`（同 `client_message_id` + 无 assistant + `content` 一致）；`chat.ts` 在 `maybeReplayHit` 之后取复用行传入 `reuseUserMessage`，命中记 `chat.user_message.reused`。
- 列表：`GET /api/threads` 每项补 `running`（`runManager.hasActive`）。
- 测试：`run-manager-onstarted.spec.ts`（7 条：回调参数、异常不阻断、被拒开跑不回调、写入顺序、复用不新增 user 行、落盘失败告警与补写、定时任务路径）+ `run-finalize.spec.ts`（改造既有 9 条 + 新增 5 条"只写 assistant / 失败补写 / aborted 不写"）+ `threads.spec.ts`（6 条：进行中可见与 `running`、空壳不列出但详情 200、停止后仅 user 行、删除进行中会话不重建目录、存量兼容旧 meta）。

**前端**

- `api/types.ts`：`Conversation.running?`；`useThreads.applySnapshot(detail, { merge })`（静默、按 `id` 合并、保留已加载条数、迟到快照不覆盖已切走会话）。
- `useRunningThreadWatch.ts`（196 行）：注入式依赖、`watch([activeThreadId, running])` 自动启停、3s 单飞、10 分钟上限、`hidden` 暂停 / `visible` 立即补、失败重试 1 次后降级、`unfinished` 派生、`stopRun()` 失败提示「远端状态未知」。
- `TurnRecoveryNotice.vue`：`running` / `unfinished` 两态（`role="status"` + 原生按钮）。
- `WorkbenchView.vue`：`restoreThread` 改用 `select` 返回值判成败；`busy` 注释与判据对齐 `threads.running`；删除文案按**目标条目**的 `running` 分支。
- `ChatPanel.vue` + `useChatPanel.ts`：两态提示接线（`runningWithoutStream` / `unfinishedTurn` / `onStopRecovery` / `onRetryUnfinished`），`Composer` 在 `runningWithoutStream` 时禁用。
- `HistorySidebar.vue` / `HistoryItem.vue`：`:running="thread.running === true"`（缺省 false）；进行中条目显示「进行中」并**只禁删除**，切换不受影响。
- 发送守卫：判据抽为纯函数 `utils/can-start-turn.ts`（`blockedByRunningTurn`），`onSend` 首行拦截并提示、保留草稿。

**门禁与记录**

- 后端 173 files / 2214 用例全绿（`--maxWorkers=4`）；前端 148 files / 1662 用例全绿；两侧 `typecheck` / `lint` / `build` / `coverage` 全通过（后端 All files 88.88%，前端 85.69%）。
- P95 实测 16.70 ms（口径见 `plan.md` §8.4）。
- 上游回写 6 条已完成。

**未执行（需人工在浏览器中走查，未做）**

- T028 / T036 / T041 / T057：`quickstart.md` 场景 A~D 的人工验证。对应行为已由自动化用例覆盖（等待期列表/详情、停止后仅 user 行、刷新后恢复并停止、空壳回退、删除进行中会话），但"杀进程后重启浏览器"这类端到端观察必须在真实环境中完成，本次未做。

### 2026-12-03 —— v1.4 未完成轮次的锁输入与取消收口（T061~T068）

**动因（实测两个缺陷）**：①未完成态输入口仍可发送，发送后旧提问留在历史里被下一轮重新读进上下文（用户视角＝"发新问题，答的像旧问题"）；②点「重试」后提示条一直挂到新一轮收尾（本地发起的轮次不置 `threads.running`、新 user 行要等 `done` 才回前端）。

**后端**

- **新增** `domain/turn-abandon.ts`：`buildCancelledTurn()`（尾为 user 才产出收口行；`status=failed` + `error.code=CANCELLED_BY_USER`）。
- **新增** `POST /api/threads/:id/cancel-turn`（放 `routes/threads.ts`——`chat.ts` 已 530 行，超存量上限，不得借机增长）：活跃轮次 409 `THREAD_RUN_ACTIVE`；未收口尾部不存在时幂等返回 `cancelled=false`，不写任何记录。
- 测试：`tests/unit/turn-abandon.spec.ts`（4 条）+ `tests/integration/threads.spec.ts` 新增 4 条（正常收口 / 幂等 / 空会话 / 活跃轮次 409）。

**前端**

- `useRunningThreadWatch`：注入 `busy?: () => boolean`，`unfinished` 增「本端在跑」维度；`useAppSession` 以 `chat.phase ∈ {PREPARING, STREAMING}` 接线。这一条同时修掉现象②与"发送后提示条原地存活"。
- `useChatPanel.onSend`：新增未完成态统一守卫（`allowUnfinished` 仅重试路径豁免），保证 `useTermNormalize` 等旁路也过同一判据。
- 入口同源拦截：`Composer`（Enter / 按钮）、`toolbarCanSend`、首屏问题卡片、下一步建议卡片（`useNextStepPrompt` 新增 `blocked` 依赖）。
- `TurnRecoveryNotice`：`unfinished` 态改为「重试」「取消」两个出口，取消在途禁用并显示「取消中…」。
- `useThreads.cancelUnfinishedTurn()`：先打端点，成功后 `refresh()` 以**权威历史**收敛（本地不猜收口行）；失败只提示、不改界面。
- `MessageBubble`：`CANCELLED_BY_USER` 不走 `ErrorNotice`（用户自己取消不该变成红字告警）。
- 测试：`useRunningThreadWatch`（busy 维度）、`useNextStepPrompt`（blocked）、`useChatPanel.retry`（守卫 / 重试豁免 / 取消成功与失败）、`ChatPanel`（未完成态锁输入 + 双动作 + 取消中）、`TurnRecoveryNotice`（双动作 / 在途态）、`MessageList`（已取消轮中性渲染）、`useThreads`（取消成功 / 失败 / 无选中）。另修 `ChatPanel.starters`、`useChatPanel.{preparing,nextSteps,attachmentOnly,retry}` 五个夹具缺桩导致的连带失败。

**门禁与记录**

- 后端 177 files / 2245 用例全绿；前端 148 files / 1675 用例全绿；两侧 `tsc` / `lint` 通过。
- 覆盖率：后端 88.94 / 82.35 / 90.25 / 90.58（stmts/branch/funcs/lines）；前端 85.79 / 81.50 / 82.51 / 87.23。均过 80% 门槛。
- 规格：`spec.md` v1.4（FR-018/FR-020 修订、新增 FR-030~FR-033、Q6~Q8、影响面与契约、修订记录）。

**仍未执行（需人工在浏览器走查）**

- 原 T028 / T036 / T041 / T057 不变；v1.4 另需人工确认三件事：未完成态输入区确实打不出字、点重试后提示条即时消失、点取消后刷新仍不再出现。

## Phase 11: v1.4 未完成轮次的锁输入与取消收口（2026-12-03）

**Goal**：实测反馈的两个缺陷——①未完成态输入口仍可发送，发送后旧提问被再次喂给模型；②点「重试」后提示条一直挂到新一轮收尾。规格见 `spec.md` v1.4（FR-018 / FR-020 修订，新增 FR-030~FR-033）。

**Independent Test**：仅一条 user 行的历史 → 提示条出现且输入不可发；点重试 → 提示条即时消失；点取消 → 历史追加 `CANCELLED_BY_USER` 行、刷新后不再出现、输入解锁。

- [x] T061 [P] `agent-backend/src/domain/turn-abandon.ts`：取消收口记录的构造（纯函数：仅当尾为 user 才产出记录）+ 单测
- [x] T062 `agent-backend/src/routes/chat.ts`：`POST /api/threads/:id/cancel-turn`（活跃轮次 409、无未完成轮幂等 false）+ 集成测试
- [x] T063 `useRunningThreadWatch`：`unfinished` 增加「本端在跑」维度（注入 `busy`），`useAppSession` 以 `chat.phase` 接线 + 单测
- [x] T064 锁输入：`onSend` 统一守卫（重试路径豁免）+ `Composer` / `toolbarCanSend` / 首屏卡片 / 下一步卡片同源拦截 + 单测
- [x] T065 `TurnRecoveryNotice`：`unfinished` 态「重试」「取消」双动作（取消中禁用），`ChatPanel` 接线 + 组件测试
- [x] T066 `useThreads.cancelTurn()` + `useChatPanel.onCancelUnfinished()`：成功后以权威历史收敛，失败提示且不假装已取消 + 单测
- [x] T067 已取消轮的中性渲染：`CANCELLED_BY_USER` 不走错误提示、保留「重试本轮」入口 + 组件测试
- [x] T068 两侧全量测试与覆盖率门禁（≥80%）通过并记录结果
