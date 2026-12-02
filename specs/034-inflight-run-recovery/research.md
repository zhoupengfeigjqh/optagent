# 034 研究记录（Phase 0）

> 目标：把 `spec.md` 中「进行中轮次的可见性与刷新恢复」拆成可落地的技术决策，逐条给出理由与被否决方案。全部结论基于当前代码事实，不引入新依赖。

## D1 可见性判据放在元数据，不读历史文件

- **决策**：`meta.json` 新增可选字段 `first_turn_at`；`ThreadStore.list` 判据＝`first_turn_at` 非空 **或** 存量兼容判据 `updated_at !== created_at` **或** 该会话有活跃轮次。
- **理由**：009 FR-016 明确要求「判定基于元数据、不为每条会话读历史文件（避免 N+1）」。`first_turn_at` 把「已开始一轮」从「有消息」中解耦，且写入一次即成为不可变事实，不依赖时间戳是否恰好不同。
- **被否决**：① 继续用 `created_at === updated_at`（`create` 与 `startRun` 可能同毫秒，判据会失效）；② 逐个读 `history.jsonl` 判消息数（N+1，且违背 FR-016）；③ 新增独立状态文件（多一份真相，且要处理与 meta 的原子性）。

## D2 活跃判据由路由注入 `list`，不让 `ThreadStore` 持有 `RunManager`

- **决策**：`list(userId, agentName, opts?: { isActive?: (threadId: string) => boolean })`；`routes/threads.ts` 传 `(id) => ctx.runManager.hasActive(id)`。
- **理由**：`hasActive` 已覆盖 `active` 与 `reserving`（`run-manager.ts:182-184`），而 `reserving` 在 `acquireQuota` 时写入、**早于** `mcpReady` 的 10s 等待（`chat.ts:271`），因此「等 MCP 建连」与「等工具返回」两段窗口都被覆盖。domain 层不反向依赖运行态，符合分层。
- **被否决**：① 构造函数注入 `RunManager`（装配顺序耦合、domain 依赖运行态）；② 在路由层过滤（会绕过 `list` 的单点判据，出现「详情说在跑、列表说没有」）。

## D3 写入先行落在 `RunManager.startRun`，用既有串行链保证顺序

- **决策**：`startRun` 内构建本轮 user 记录（`id` / `ts` / `content` / 附件 / 技能 / `client_message_id`），先同步写 `first_turn_at`，再 `history.append(...)` 入队，然后才启动 `consume`。`consumeTurn` 与 `run-finalize` 复用 `run.userRecord`。
- **理由**：`startRun` 是所有轮次的唯一入口（手动、定时任务、重试），在此落一处即可覆盖全部路径。`HistoryStore.enqueue` 在调用时同步把写任务挂到「按会话串行链」上（`history.ts:65-79`），因此「user 先入队、assistant 后入队」即时序保证，不需要额外加锁或 await。
- **被否决**：① 放在 `routes/chat.ts`（定时任务路径漏掉，且写两处违反唯一职责）；② 放在 `consumeTurn` 开头（`startRun` 与 `consume` 之间仍有一个 await 窗口，且 `consumeTurn` 不负责持久化编排）；③ 把 `startRun` 改成 async（影响面大，且并发额度判定与注册的时序会变）。

## D4 收尾只追加 assistant；重试复用已落盘的 user 行

- **决策**：`run-finalize.done/error` 先 `await run.userPersisted`；成功则只写 assistant，失败则补写 user（保持既有「落盘失败仍留痕」口径）。`done`/`error` 事件里的 `user_message_id`/`user_message_ts` 取 `run.userRecord` 的值。`client_message_id` 命中「有 user 无 assistant」时，`startRun` 复用该行、不新增。
- **理由**：写入先行后，「只有 user 行」是**正常中间态**（进行中或已中断），不能再被当成「上一轮失败」而重新落一条 user 行——否则同一 `client_message_id` 会出现两条 user 行，033 TR-4 的配对判定随之失准。
- **被否决**：① 保持收尾同时写两条并允许重复（幂等键语义被破坏）；② 给 user 行加 `status` 再靠改写文件纠正（JSONL append-only，改写成本高且并发不安全）。

## D5 刷新恢复以详情接口为准，只有 404 才算删除

- **决策**：`WorkbenchView.restoreThread` 直接 `threads.select(target)`（内部走详情）；仅 `THREAD_NOT_FOUND` 或「详情成功但 `total === 0 && !running`」才清指针，其它错误保留指针。
- **理由**：列表是「可见集合」，不是「存在集合」——进行中、刚创建未开跑、历史异常时都可能不在列表里，用列表做存在性判据必然误判（这正是当前 P3 缺口）。详情接口本来就返回 `running` 与 `pending_*`，是唯一权威来源。
- **被否决**：① 保留列表判据并给列表打补丁（补不齐「创建未开跑」等状态）；② 用 `HEAD` 或新端点探活（新增端点无收益）。

## D6 本期用有界轮询，不做事件续流

- **决策**：`running === true` 时每 3s 调一次 `GET /api/threads/:id`，`setTimeout` 链、单飞、切走即停、最长 10 分钟。
- **理由**：刷新后旧 SSE 连接已断，续流需要「事件序号 + 服务端事件缓冲 + 续传端点」，那是 033 P3 的完整设计（TR-12~18），本期重复实现会造成两套回放机制。轮询只依赖「当前状态」，与 033 P3 正交，未来可平滑替换为续传。
- **被否决**：① 一并实施 033 P3（范围翻倍，且其前置数据支撑仍缺）；② 用 `setInterval`（请求会叠加）；③ 长轮询（服务端要新增挂起机制，收益不抵复杂度）。

## D7 未完成轮次由已落盘数据派生，不写占位消息

- **决策**：判据＝「最后一条消息为 user 且无活跃轮次」；前端据此渲染「本轮未生成回复 + 重试」。
- **理由**：进程被 `kill -9` 时没有任何收尾钩子，落占位消息只能覆盖「优雅停止」，覆盖不了崩溃；而派生判据两者都覆盖，且不新增历史状态、不影响导出与摘要。
- **被否决**：① `aborted` 时补一条 `status: 'interrupted'` 的 assistant 行（只覆盖优雅路径，且改变历史形状）；② 前端用 `message_id === null`（只在收到 `done(stop)` 时有值，刷新后拿不到）。

## D8 停止入口放新 composable，不改 `chat.stop` 的守卫

- **决策**：`useRunningThreadWatch` 暴露 `stop()`：对当前会话调既有 `POST /api/threads/:id/stop`，随后继续轮询直至 `running === false`。
- **理由**：`chat.stop()` 首行是 `if (phase !== STREAMING) return`（`useChatStream.ts:420-422`），刷新后 `phase` 已是 `IDLE`，复用它会静默不生效；改守卫会让「无流时点 Esc」也发请求，改变既有语义。新模块持有 `stopRun` 依赖即可，不碰 `useChatStream`。
- **被否决**：① 放宽 `chat.stop` 守卫（影响 Esc、停止按钮与既有用例）；② 由视图层直接调 API（状态与轮询收敛逻辑被拆散）。

## D9 列表项下发 `running`，不做逐项详情请求

- **决策**：`GET /api/threads` 每项 +`running`（可选，缺省 `false`），来源同 `GET /api/threads/:id` 的 `running`（同一 `runManager.hasActive`）。
- **理由**：左栏需要在任意条目上显示「生成中」（刷新后可能同时有多条在跑）；逐项拉详情会引入 N 次请求，且与 P95 目标冲突。服务端计算成本为一次内存判定。
- **被否决**：① 只给当前会话显示（用户切走后看不到其它会话在看跑，状态误导）；② 前端用 `updated_at` 近时性推测（错误率高，且与「开始过轮次」语义混淆）。

## D10 `meta.json` 写入改为临时文件 + 原子改名

- **决策**：`ThreadStore.writeMeta` 先写 `meta.json.tmp` 再 `renameSync` 替换；失败时降级为直接写并记 `thread.meta.write_failed` 告警。
- **理由**：本特性把 `touch` 频率从「每轮一次」提高到「每轮两次」（开始 + 收尾），半写窗口随之翻倍。meta 损坏会让会话直接从列表消失（`list` 的 catch 跳过），代价高。原子改名是宪章原则五允许的「等价原子替换」，`fs.renameSync` 在 Windows 与 Linux 上都覆盖目标（Node 使用 replace-existing 语义）。
- **被否决**：① 保持直接 `writeFileSync`（半写风险随频率上升）；② 引入文件锁库（违零依赖原则）。

## D11 零新增依赖

- **决策**：不引入任何第三方依赖。轮询用 `setTimeout` + 既有 `fetch` 封装，时间为 `Date.now()`，原子写用 `node:fs`。
- **理由**：宪章原则六要求「能用平台/框架原生能力实现的不引库」。本特性新增的全是编排逻辑，没有需要库的场景。

## D12 测试与平台差异

- **决策**：前端新模块 `useRunningThreadWatch.ts` 配同名 `spec.ts`；后端在 `tests/unit/thread-store.spec.ts`、`tests/unit/run-finalize.spec.ts`、`tests/integration/threads.spec.ts`、`tests/integration/chat.spec.ts` 增用例。
- **理由**：宪章原则三要求新增模块与端点均有测试；核心业务（`ThreadStore`、`RunFinalizer`）必须有单测。
- **平台差异**：`renameSync` 覆盖目标在 Windows（NTFS）与 Linux 行为一致，但可能被杀毒/索引短暂占用（EPERM）→ 降级路径必须存在并被测试；历史文件为 JSONL（LF 写入），不受 CRLF 影响；中文路径行为沿用 `fs-safe` 既有口径。

## 未决澄清项

无。`spec.md` 的 `Clarifications` 已收敛全部口径。
