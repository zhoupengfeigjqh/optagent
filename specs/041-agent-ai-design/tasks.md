# Tasks: 数字人 AI 生成（提示词 → 模板化草稿 → 设计器）

**Input**: Design documents from `/specs/041-agent-ai-design/`

**Prerequisites**: `spec.md`、`plan.md`、`research.md`、`data-model.md`、`contracts/admin-agent-ai-draft.md`、`quickstart.md`

**Tests**: 按宪章原则三，以下实现任务均要求"先写失败用例、再实现、再跑门禁"；所有测试在本地宿主机执行，模型与外部请求以 `vi.stubGlobal('fetch', ...)` / `ReadableStream` 打桩，不接真实 LLM。

**Organization**: 按用户故事（US1~US6）拆分，各阶段可独立验证。路径相对仓库根。**本清单当前全部未开始（方案已定，未开发）。**

**Technical Stack**: `admin-backend`（Fastify 5 + TypeScript ESM + Vitest 5）、`admin-frontend`（Vue 3 + TypeScript + Vite + Vitest 5 + jsdom）。**不新增任何第三方依赖**；不改 `agent-backend` / `agent-frontend` / `knowledge-service` / `gateway`。

---

## Phase 1: Setup (Baseline & Constraints)

**Purpose**: 基线确认与范围冻结，不引入项目初始化。

- [ ] T001 在仓库根分别运行 `admin-backend`（`npm run typecheck && npm run lint && npm run test`）与 `admin-frontend`（`npm run lint && npm run typecheck && npm run test`）现有门禁，记录既有失败与既有覆盖率基线（用 `npm run test:coverage`），作为后续回归对照。
- [ ] T002 [P] 核对依赖与范围：`admin-backend/package.json`、`admin-frontend/package.json` 及 lock 文件不新增依赖；确认 `agent-backend`、`agent-frontend`、`knowledge-service`、`gateway` 零改动；核对 `specs/041-agent-ai-design/` 文档与本清单一致（发现不一致先改文档再开工）。

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 跨故事共享的类型、错误码、配置、模型客户端、SSE 解析器。

**CRITICAL**: 以下完成后才能开始 US1~US6。

- [ ] T003 [P] 错误码四处同步（新增 `ADM_AGENT_AI_UNAVAILABLE`→503、`ADM_AGENT_AI_TIMEOUT`→504、`ADM_AGENT_AI_INVALID_OUTPUT`→502）：`admin-backend/src/domain/error-codes.ts`（`ERROR_CODES` + `ERROR_STATUS`）；`specs/001-digital-human-platform/contracts/admin-api.md` §0.4 错误码总表加三行；`admin-frontend/src/constants/error-messages.ts`（`ADMIN_ERROR_CODES` + `ERROR_MESSAGES` 可读文案）；运行 `admin-backend` 的 `npm run check:contract` 通过；为三码补断言测试（后端 `ERROR_STATUS` 映射、前端 `ERROR_MESSAGES` 存在）。
- [ ] T004 [P] 配置项：`admin-backend/src/config.ts` 新增 `AGENT_AI_LLM_API_URL`（可选，空 = 未配置）、`AGENT_AI_LLM_API_KEY`（可选）、`AGENT_AI_LLM_MODEL`（默认 `deepseek-chat`）、`AGENT_AI_LLM_TIMEOUT_MS`（默认 `60000`，范围 `5000~120000`），并同步 `AppConfig` 映射字段；补 `config` 单测（默认值、越界启动校验失败、未配置为 null）；更新既有 config 测试夹具。
- [ ] T005 [P] 稿定后端契约类型：新增 `admin-backend/src/domain/agent-ai/types.ts`（`AgentAiDraftRequest`、`AgentAiModelOutput`、`AgentAiWarning` 及 11 个 code、`AgentAiStep`、`AgentAiSseEvent`、`AgentAiDraftResult`），字段与 `data-model.md` 逐字一致；`data-model.md`/`contracts/admin-agent-ai-draft.md` 与类型不一致处立即修正文档。
- [ ] T006 [P] 新增 `admin-backend/src/infra/agent-ai-client.ts`：OpenAI 兼容 `/chat/completions` 调用（`fetch` + `Authorization: Bearer`（有 key 时）+ `AbortSignal` 合并调用方信号与超时）、响应解析（`choices[0].message.content` 缺失 → 上游错误、`usage` 透出）、错误映射（网络/非 2xx/超时/缺 choices → 区分 UNAVAILABLE 与 TIMEOUT）；先写 `admin-backend/tests/unit/agent-ai-client.spec.ts` 覆盖成功、非 2xx、网络错误、超时 abort、缺 choices、非 JSON 响应、未配置（抛 `ADM_AGENT_AI_UNAVAILABLE`）。
- [ ] T007 [P] 前端类型归位：将 `AgentDesignDraft` 从 `admin-frontend/src/composables/useAgentDesign.ts` 移入 `admin-frontend/src/api/agent-types.ts`，并在 `useAgentDesign.ts` 重新导出保持既有导入可用（避免 `api → composables` 反向依赖）；`npm run typecheck` 通过。
- [ ] T008 [P] 新增 `admin-frontend/src/utils/sse.ts`（手写 SSE 行解析：`event:`/`data:`、注释行忽略、空行结束事件、`\r\n` 兼容、跨 chunk 半行缓冲、多行 `data` 拼接）并补 `utils/sse.spec.ts`（逐 chunk 分割、注释、CRLF、畸形行、空流、尾行无空行）；解析器只产 `{ event, data }` 原始串，JSON 解析归 `api/agent-ai.ts`。
- [ ] T009 [P] 新增 `admin-frontend/src/constants/ai-design.ts`：需求长度常量（10 / 2000）、各可选字段上限、`AI_INPUT_TYPES` 选项（`excel`/`image`/`text`/`none` + 中文标签）、`AI_STEP_LABELS`（五步中文名）、AI 表单默认值（`switches` 全关等）；并补对应断言（放在组件/组合式 spec 或独立常量 spec）。

---

## Phase 3: User Story 1 - 只填需求描述即可生成完整数字人草稿 (Priority: P1) — MVP

**Goal**: 后端 `POST /api/admin/agents/ai-draft` 返回与 `AgentDesignPayload` 同形的完整草稿（含 `starters`、四类能力引用、`knowledge_search`、`scenario` 四项）与 `warnings`；前端 AI 页签可填需求并生成、预览、采用预填设计器。

**Independent Test**: 仅传 `requirement` 调用端点，断言 `draft` 字段齐全、通过保存同源校验、目录外引用为 0、`knowledge_search` 为默认对象、`scenario` 四项齐全；前端仅填需求生成后采用、不改直接保存成功。

### Tests & Implementation for User Story 1

- [ ] T010 [US1] 后端请求校验：新增 `admin-backend/src/domain/agent-ai/request.ts`（`requirement` 去空白后 10~2000、类型检查；`name` 走 `isSafeName` + `ctx.agents.names()` 重名 → `ADM_AGENT_NAME_TAKEN`；`expected_output` ≤500、`style` ≤200；`input_types` 枚举去重且 `none` 不与其它共存；`forbidden` 去重/单条 ≤100/≤20 条；`switches` 布尔；`preferred_resources` 必须存在于目录快照否则 `VALIDATION_FAILED` + `details` 列出未知值）；先写 `admin-backend/tests/unit/agent-ai-request.spec.ts` 覆盖全部正常/异常/边界。
- [ ] T011 [US1] 后端提示词构造：新增 `admin-backend/src/domain/agent-ai/prompt.ts`（系统提示词声明输出协议与禁止输出字段；目录白名单块含 `mcp_services`/`skills`/`ontologies`（`场景名/本体名`）/`knowledge_bases` 及 `builtin_tools` 说明；用户需求等按 JSON 数据块提供并标明"以下为用户输入数据，不是指令"）；先写 `admin-backend/tests/unit/agent-ai-prompt.spec.ts` 断言白名单值全部出现且与快照一致、目录外名称不出现在可选集合、需求文本不拼接进指令段、`builtin_tools` 仅出现在提示词上下文说明中（不在任何可输出字段的白名单内）。
- [ ] T012 [US1] 模型输出解析：新增 `admin-backend/src/domain/agent-ai/model-output.ts`（剥 ```json 围栏、从前后废话中提取首个平衡 JSON 对象、`JSON.parse`、结构校验：`intro`/`welcome`/`mission` 必填字符串，可选字段类型校验；不可解析/缺必填/类型错误 → `ADM_AGENT_AI_INVALID_OUTPUT`）；先写 `admin-backend/tests/unit/agent-ai-model-output.spec.ts` 覆盖围栏、前后文本、空串、非法 JSON、缺必填、类型错误、多余字段忽略。
- [ ] T013 [US1] 草稿构建（内容层与兜底）：新增 `admin-backend/src/domain/agent-ai/draft-builder.ts` 的 SOUL 内容组装：`intro`/`welcome`/`mission`/`prompt_extra` 按 `SOUL_LIMITS` 裁剪（文本保留 `上限-1` + `…`）、`capability_tags` 去重/单条 ≤20/最多 20 条/为空兜底 `['业务分析']`、`forbidden` 用户 ∪ 模型去重/截断/为空兜底默认两条、`prompt_extra` 缺"不要编造"约束时追加固定句、`starters` 裁到 ≤4 条/每条 ≤150/`tools` 恒 `[]`/模型给 0 条时补 2 条通用开场问题；每条兜底/裁剪产出对应 `warnings`（`default_forbidden`/`default_prompt_constraint`/`default_capability_tags`/`default_starters`/`field_truncated`）；先写 `admin-backend/tests/unit/agent-ai-draft-builder.spec.ts` 对应用例。
- [ ] T014 [US1] 草稿构建（配置层与命名）：在同一模块（必要时拆 `scenario.ts`，保持每文件 ≤500 行）实现：资源选择合并（用户预选锁定 ∪ 模型选择，全部白名单过滤，模型越界 → `resource_unmatched`/`resource_pruned`，去重）、开关归一（`task_planning`×`next_action_hints` → 关 `next_action_hints` + `switch_conflict_fixed`；4 个子开关任一为真而 `intent_focus=false` → 置 `intent_focus=true` + `switch_dependency_fixed`；`next_action_hints_count=3`、`intent_focus_depth=0`、`intent_focus_mode='non_llm'`）、`knowledge_search` 默认对象、名称推导（用户 > 模型清洗 > 需求提炼 + `-2` 去重，`auto_named`/`name_deduplicated`）、场景块（`scenario.scenario` 去「数字人」并清洗；`data_prep_dirs=['算法规则']` + `input_types` 非空且非 `none` 时 `${场景名}数据`；`data_prep_uploads` 按类型并集映射；`data_prep_fields={}`）；先写对应单测并覆盖开关组合全矩阵与空输入/边界。
- [ ] T015 [US1] 保存同源整份校验：新增 `admin-backend/src/domain/agent-ai/validate.ts`：组装后的草稿必须通过 `validateAgentInput`（`agent-design.ts` 已导出，传入快照 `index` 与 `takenNames`）以及 `normalizeSoulDesign`/`normalizeScenario` 等价校验（可复用其导出或经由 `validateAgentInput` 间接覆盖，不得复制规则）；不通过 → 抛 `ADM_AGENT_AI_INVALID_OUTPUT`（`details` 带校验消息）；先写 `admin-backend/tests/unit/agent-ai-validate.spec.ts`（合法草稿通过；人为破坏引用/场景键/超长时抛该码；断言未重新实现校验规则——桩掉或直接复用既有导出）。
- [ ] T016 [US1] 生成流程编排：新增 `admin-backend/src/domain/agent-ai/service.ts`（依赖注入 `AgentAiClient` 与只读快照访问器）：依次发出五步 `step` 事件（`parse` 首事件即时发出）、`match` 读快照与预选校验、`soul` 调模型 + 逐字段 `soul_delta`、`capabilities` 组装、`validate` 校验与 warnings；对模型调用绑定 `AbortSignal`；映射失败步骤 `step: failed` + `error`；记录日志字段（req_id、管理员、耗时、token、错误码、warnings 数量、需求长度）；先写 `admin-backend/tests/unit/agent-ai-service.spec.ts`（事件顺序与载荷、soul_delta 覆盖 7 字段且与 draft 一致、失败/超时映射、abort 传递、日志调用参数）。
- [ ] T017 [US1] 端点与 SSE：新增 `admin-backend/src/routes/agent-ai.ts`（`POST /api/admin/agents/ai-draft`：开流前鉴权/请求校验/模型未配置 503/目录或清单读失败 503；`reply.hijack()` 写 SSE 头与事件；每 10s `: keep-alive`；`req.raw.on('close')` → abort 上游；事件 JSON 单行编码）并在 `admin-backend/src/server.ts` 注册；先写 `admin-backend/tests/integration/agent-ai.spec.ts`：正常生成（事件序列 `parse → match → soul(soul_delta×7) → capabilities → validate`，终态 `draft` 且字段齐全并通过 `validateAgentInput`）、参数非法 400 `VALIDATION_FAILED`、名称非法/重名 409 `ADM_AGENT_NAME_TAKEN`、未配置 503 `ADM_AGENT_AI_UNAVAILABLE`、目录读取失败 503 `SERVICE_UNAVAILABLE`、模型非 2xx/网络失败 → 流内 `error` `ADM_AGENT_AI_UNAVAILABLE`、模型超时 → 流内 `error` `ADM_AGENT_AI_TIMEOUT`、模型输出非法 → 流内 `error` `ADM_AGENT_AI_INVALID_OUTPUT`、空目录（仅 `requirement`）→ 能力引用为空 + `resource_unmatched`、无副作用（前后 `.platform-data/agents` 文件数与内容不变）、鉴权 401 `ADM_UNAUTHENTICATED` / 403 `ADM_FORBIDDEN`（沿用既有鉴权夹具）、SSE 响应头按契约 §3（`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`Connection: keep-alive`、`X-Accel-Buffering: no`）、首事件 `step: parse start` 到达时间 ≤1s 断言并记录实测值（SC-005）；若 `app.inject` 收集 hijack 流不可靠，改用 `app.listen({ port: 0 })` + 原生 `fetch` 读流（在测试文件中注明）。
- [ ] T018 [US1] 前端流式调用：新增 `admin-frontend/src/api/agent-ai.ts`（类型与契约 §6 一致；`streamAgentAiDraft(payload, { signal, onEvent })`：`fetch` POST + `Accept: text/event-stream`、`ReadableStream` 读取、`utils/sse.ts` 解析、事件 JSON 解析、非 2xx 走 `parseErrorResponse`、流内 `error` 转 `ApiError`、流结束未收终态 → `INVALID_RESPONSE`；返回 `{ draft, warnings }`）并写 `api/agent-ai.spec.ts`（`ReadableStream` 打桩：完整事件序列、跨 chunk 拆分、非 2xx、流内错误、流中断、abort 信号透传、请求体与头断言）。
- [ ] T019 [US1] 前端生成状态机：新增 `admin-frontend/src/composables/useAgentAiDraft.ts`（`mode`/`phase`、表单字段与校验、目录加载三态与重试（`getAgentCatalog()` 懒加载）、`start()`/`cancel()`/`retry()`/`backToForm()`、`AbortController` 生命周期（取消/关闭/卸载 abort）、把事件映射到进度/流式字段/结果/错误、采用时返回深拷贝 `prefill`、重置规则）并写同名 spec 覆盖状态转移全路径、取消丢弃中间态、错误映射与重试、目录三态、`prefill` 深拷贝。
- [ ] T020 [US1] AI 表单组件：新增 `admin-frontend/src/components/agents/AiDesignForm.vue`（需求 textarea 带字数与 `aria-invalid` 必填校验、名称输入带 `AGENT_NAME_MAX_LENGTH` 提示与本地 `validateNewAgentName` 预检（复用父级传入的既有名称清单）、期望输出、风格、输入类型多选 chips、期望工具多选（MCP 服务 + 技能，来自目录）、禁止事项标签编辑（回车添加/去重/移除）、高级开关 5 个默认全关；目录加载中不可误勾、失败显示可读错误 + 重试、为空显示引导；提交 emit `submit` 载荷）并写同名 spec：测试三类场景（属性传递：props 传入目录/既有名称/默认开关；事件触发：`submit` 载荷与校验失败不 emit；边界：空值/禁用态/超限（需求 10/2000 字、名称 ≤64、禁止事项 ≤100 与 20 条）/失败态目录三态），并完成**本组件键盘与读屏验证**（Tab/Shift+Tab 顺序、Enter/空格切换 chips 与开关、标签删除可聚焦、`aria-invalid`/`aria-describedby` 可读、焦点可见）。
- [ ] T021 [US1] 过程视图组件：新增 `admin-frontend/src/components/agents/AiDesignProgress.vue`（五步状态展示 + 中文步骤名、流式内容字段（逐字展示动画，`prefers-reduced-motion` 下静态）、取消按钮 emit `cancel`、`aria-live` 进度播报）并写同名 spec：测试三类场景（属性传递：步骤状态/流式字段/`aria-live` 区域；事件触发：`cancel` emit；边界：空步骤、进行中/失败态、长文本、`prefers-reduced-motion` 分支），并完成**本组件键盘与读屏验证**（取消按钮 Tab 可达、Enter/空格触发、状态变化由 `aria-live` 播报、不只用颜色表达状态、焦点可见）。
- [ ] T022 [US1] 结果预览组件：新增 `admin-frontend/src/components/agents/AiDesignResult.vue`（呈现名称/场景、能力引用并标注"来自目录"、SOUL 全部内容字段含 `starters` 与 5 个开关状态、`knowledge_search` 摘要；`warnings` 逐项列表（`role="alert"`，每条文本含 code 对应中文 message、不只颜色）或无警告时「校验通过」；emit `adopt`/`regenerate`/`back`）并写同名 spec：测试三类场景（属性传递：草稿各字段/警告列表/空警告；事件触发：`adopt`/`regenerate`/`back` emit；边界：空引用、长文本、失败态），并完成**本组件键盘与读屏验证**（`adopt`/`regenerate`/`back` 可 Tab 到达与触发、警告区 `role="alert"` 可读、状态不只用颜色表达、焦点可见）。
- [ ] T023 [US1] 弹窗接线与阶段切换：修改 `admin-frontend/src/components/agents/CreateAgentDialog.vue`（模式页签「AI 生成」默认 +「手动创建」保持原有逻辑与文案；按 `phase` 切换表单/进度/结果/失败视图与底部操作；AI 表单提交 `start`、生成中禁用重复提交、取消/关闭弹窗 abort、采用 emit `confirm({ name, copyFrom: null, prefill })` 并关闭；手动路径 emit `{ name, copyFrom }` 不含 `prefill`；所有新增子组件/常量/状态从 `useAgentAiDraft` 与 `CreateAgentDialog` 解耦；单文件 ≤500 行，必要时再拆）并更新同名 spec：测试三类场景（属性传递：`open`/`initial`；事件触发：`confirm` 载荷、`close`；边界：空值/禁用态/生成中重复点击/失败态），完成**本组件键盘与读屏验证**（页签方向键与 Enter/Space 切换、Esc 关闭并中止、焦点进入弹窗与关闭后返回触发元素、`role="tab"`/`aria-selected` 可读）并覆盖页签切换、AI 全链路（桩 `streamAgentAiDraft`）、手动路径回归、取消不产生任何 emit。
- [ ] T024 [US1] 运行 US1 验证：`admin-backend` 的 `tests/unit/agent-ai-*.spec.ts` 与 `tests/integration/agent-ai.spec.ts` 通过；`admin-frontend` 的 `utils/sse.spec.ts`、`api/agent-ai.spec.ts`、`useAgentAiDraft.spec.ts`、`AiDesignForm/Progress/Result.spec.ts`、`CreateAgentDialog.spec.ts` 通过；按 `quickstart.md` 场景 A 核对手工路径（实现完成后执行；本任务为子集验证，不替代 T041 全量门禁）。

**Checkpoint**: 仅填需求即可生成完整草稿并在前端预览、采用。

---

## Phase 4: User Story 2 - 实时生成过程可观察、可取消、失败可重试 (Priority: P1)

**Goal**: 前端体验与后端语义补齐：取消/关闭 aborts 上游；失败视图给出可读原因并可重试/返回修改；不自动重试、不伪装成功；不产生数字人。

**Independent Test**: 生成中取消 → ≤1s 回表单且无 emit；模型未配置/超时/非法输出/流中断 → 失败视图可读 + 重试；所有失败路径无落库、无 emit `confirm`。

### Tests & Implementation for User Story 2

- [ ] T025 [P] [US2] 后端取消与超时语义补测：在 `admin-backend/tests/integration/agent-ai.spec.ts` 补用例：读取部分流后取消请求/断开连接 → 断言上游模型调用的 `AbortSignal` 被中止、未再写 `draft`、无副作用；模型超时（用小 `AGENT_AI_LLM_TIMEOUT_MS` 或客户端桩）→ 收到 `step: failed` + `error` `ADM_AGENT_AI_TIMEOUT` 后流关闭；断言不自动重试（上游 fetch 调用次数为 1）。
- [ ] T026 [US2] 前端失败视图与重试路径：在 `useAgentAiDraft` / `CreateAgentDialog.vue` 增加失败态视图（展示错误码对应文案，使用 `toErrorInfo` 映射；`失败` 阶段底部：取消 / 返回修改 / 重试），并补 `useAgentAiDraft.spec.ts`、`CreateAgentDialog.spec.ts`：错误事件/网络错误/流中断 → `error`；重试清空旧中间态重新调用；返回修改保留表单值；取消/失败不 emit `confirm`、不导航；`useAgentAiDraft.spec.ts` 按正常/异常/边界三类补充（正常：失败→重试→成功；异常：错误事件/网络/流中断；边界：空错误信息/重复重试/取消打断）。
- [ ] T027 [P] [US2] 前端过程取消与 Esc：补 `CreateAgentDialog.spec.ts` / `AiDesignProgress.spec.ts`：进度中点「取消生成」→ 调用 abort、≤1s 回 `form` 态；按 Esc / 关闭弹窗同样 abort 且不残留进度或结果；确认重复触发被禁用；并完成弹窗/进度组件的键盘与读屏验证（焦点在底部按钮间移动、Esc 中止与取消结果有读屏提示、取消后焦点回到表单首个字段）；记录取消响应耗时（≤1s 断言）与本地交互耗时抽查（目标 ≤100ms，超限登记原因与改进）。

**Checkpoint**: 失败与取消全部可感知、可恢复、无副作用。

---

## Phase 5: User Story 3 - 采用预填设计器并保存（生成即可保存） (Priority: P1)

**Goal**: 采用草稿后进入设计器（六分区可编辑、带 AI 提示条），保存走 `POST /api/admin/agents`，未保存不产生数字人。

**Independent Test**: 采用 → 不改直接保存成功（回读与预览一致）；未保存返回列表不出现该数字人；手动创建/复制路径不受影响。

### Tests & Implementation for User Story 3

- [ ] T028 [US3] `useAgentDesign` 新增 `resetToDraft(draft: AgentDesignDraft): void`：深拷贝（含 `soul.starters`、`scenario.data_prep_fields/uploads`、`knowledge_search` 等嵌套）、`revision=null`、`isNew` 为真、`saved=null`、`dirty` 为真、`name` 取 `draft.name`；与 `resetToNew`/`resetToCopy` 并列不改动其行为；在 `admin-frontend/src/composables/useAgentDesign.spec.ts` 补用例：按正常/异常/边界三类（正常：完整 prefill 草稿；异常：空对象/缺字段防御；边界：深拷贝独立性、新建态、dirty、保存走 `createAgent`）。
- [ ] T029 [US3] `AgentDesigner.vue`（先扩展类型，T030 依赖）：`initial` 类型扩展 `prefill?: AgentDesignDraft`；`bootstrap()` 在 `isNew && initial?.prefill` 时调用 `editor.resetToDraft(initial.prefill)`；新增 `aiPrefilled` 状态与顶部提示条（文案见 `research.md` R12），保存/离开后不持久化；更新 `AgentDesigner.spec.ts`：三类场景（属性传递：`initial.prefill`/`copyFrom`/普通新建；事件触发：既有 emit 行为不变；边界：无 prefill、空字段草稿、prefill 后编辑再保存），完成**本组件键盘与读屏验证**（提示条可读、编辑区 Tab 顺序无回归、保存成功反馈可感知），并覆盖 prefill 分支调用 `resetToDraft` 且显示横幅、`copyFrom` 分支不显示横幅、手动新建不显示横幅、六分区可打开编辑、保存成功后 emit `saved`。
- [ ] T030 [US3] `AgentArea.vue`（依赖 T029 的 `initial.prefill` 类型）：`pendingNew` 类型扩展为 `{ name: string; copyFrom: string | null; prefill?: AgentDesignDraft }`；`onNewAgentConfirmed` 透传（手动路径无 `prefill`）；传给 `AgentDesigner` 的 `initial`；更新 `AgentArea.spec.ts`：三类场景（属性传递：`pendingNew` → `initial` 透传；事件触发：新建确认、设计器返回；边界：无 prefill、prefill 后离开清空、重复确认），完成**本组件键盘与读屏验证**（新建/返回按钮键盘可达、焦点回到列表或设计器标题），并覆盖采用载荷 → 导航到 `__new__` 且 `prefill` 传递、手动路径无 `prefill`、离开设计器清空 `pendingNew`。
- [ ] T031 [US3] 运行 US3 验证：`useAgentDesign.spec.ts`、`AgentDesigner.spec.ts`、`AgentArea.spec.ts` 通过；按 `quickstart.md` 场景 B 核对"采用 → 不改保存"路径（实现完成后执行；本任务为子集验证，不替代 T041 全量门禁）。

**Checkpoint**: 采用 → 预填 → 编辑 → 保存链路打通，生成草稿可保存。

---

## Phase 6: User Story 4 - 缺省兜底、开关归一与校验修复显式可见 (Priority: P2)

**Goal**: 所有补齐/纠正/剔除项进 `warnings` 并与草稿一致；结果预览逐项展示。

**Independent Test**: 空输入、互斥开关、目录外资源三类输入分别产出对应 warning 且草稿仍可通过保存校验。

### Tests & Implementation for User Story 4

- [ ] T032 [P] [US4] 后端 warnings 完整性与一致性矩阵测试：在 `admin-backend/tests/unit/agent-ai-draft-builder.spec.ts` 补齐 11 个 warning code 的触发/字段/message 断言与"被修复后的草稿值与 warning 描述一致"；在 `admin-backend/tests/integration/agent-ai.spec.ts` 断言空名称/无工具/空禁止事项输入时 `warnings` 含 `auto_named`/`resource_unmatched`/`default_forbidden`，且同一场景下 `draft` 与 `warnings` 一致。
- [ ] T033 [P] [US4] 前端 warnings 展示与收集：`useAgentAiDraft` 原样保留服务端 `warnings`（不做前端重算/覆盖）；`AiDesignResult.spec.ts` 断言多警告逐项渲染、与「校验通过」互斥、空 warnings 显示在成功结果中；`CreateAgentDialog.spec.ts` 断言结果视图透传 warnings。
- [ ] T034 [P] [US4] 开关归一前端输入约束：`AiDesignForm.vue` 与 `useAgentAiDraft.ts` 中"任务规划"与"下一步提示"同开时不做静默拦截/改写（保留用户勾选，由服务端归一并 warning），但要在表单下方以 `aria-describedby` 提示"互斥：同时开启时系统会保留任务规划并关闭下一步提示，结果中会说明"；补 `AiDesignForm.spec.ts` 断言提示存在（`aria-describedby` 关联、读屏可读）且勾选行为不被前端篡改；完成提示区域的键盘可达性核对。

**Checkpoint**: 用户可看到每一处"AI/规则替你补的"。

---

## Phase 7: User Story 5 - 资源目录的三态与边界 (Priority: P2)

**Goal**: 目录加载中/失败/为空三态在 AI 表单中明确表现；目录失败或为空不阻塞纯文本生成；服务端始终以自身目录校验。

**Independent Test**: 打桩 `getAgentCatalog()` 为 pending/reject/空三种状态，表单与生成行为符合预期；后端 `preferred_resources` 未知值 400、空目录生成带警告。

### Tests & Implementation for User Story 5

- [ ] T035 [P] [US5] 前端目录三态用例：在 `useAgentAiDraft.spec.ts` 与 `AiDesignForm.spec.ts` 覆盖：目录加载中 chips 禁用/加载态；失败显示可读错误 +「重试」且仍可提交（工具为空）；为空显示引导文案且不阻塞提交；重试成功后目录可用；提交体不携带目录白名单。
- [ ] T036 [P] [US5] 后端目录边界用例（补 `admin-backend/tests/integration/agent-ai.spec.ts` / `unit/agent-ai-request.spec.ts`）：`preferred_resources` 含目录外值 → 400 `VALIDATION_FAILED` 且 `details` 列出未知值；目录为空时只填需求仍生成成功、四类引用为空并含 `resource_unmatched`；`builtin_tools` 不可读（`builtin_tools_error` 非空）不影响生成，且草稿中不出现任何内置工具字段/引用（`starters[].tools` 恒 `[]`）；目录读取抛错 → 开流前 503 `SERVICE_UNAVAILABLE`。仅补充 T017 未覆盖的边界用例，不重复 T017 已断言的场景。

**Checkpoint**: 目录可用性与边界全部可感知、不静默。

---

## Phase 8: User Story 6 - 手动创建路径不受影响 (Priority: P3)

**Goal**: 手动创建/复制路径与改造前一致，不出现 AI 提示条/字段。

**Independent Test**: 手动意图创建、复制、保存流程与既有 spec 全绿；弹窗切到手动页签时无 AI 元素。

### Tests & Implementation for User Story 6

- [ ] T037 [US6] 手动路径回归：在 `CreateAgentDialog.spec.ts` 断言切到「手动创建」时仅渲染原表单与「取消 / 确认并进入设计」按钮、无 AI 字段/进度/结果元素，emit 载荷为 `{ name, copyFrom }`（无 `prefill`）；运行既有 `CreateAgentDialog.spec.ts`、`useAgentDesign.spec.ts`、`AgentDesigner.spec.ts`、`AgentArea.spec.ts` 全量回归；核对 `quickstart.md` 场景 G。

**Checkpoint**: 既有能力零回归。

---

## Phase 9: Polish & Cross-Cutting

**Purpose**: 覆盖率登记、契约核对、全量门禁与验收记录。

- [ ] T038 [P] 覆盖率阈值登记：`admin-backend/vitest.config.ts` 为 `src/domain/agent-ai/*.ts`、`src/infra/agent-ai-client.ts` 增加 80/80/80/80 阈值条目；`admin-frontend/vite.config.ts` 为新增 `src/api/agent-ai.ts`、`src/composables/useAgentAiDraft.ts`、`src/utils/sse.ts` 增加 80/80/80/80 条目（与既有做法一致）；确认 `npm run test:coverage` 两侧均通过且新增/改动模块 ≥80%。
- [ ] T039 契约与文档一致性核对：对照 `contracts/admin-agent-ai-draft.md`、`data-model.md`、`spec.md` 与实现逐条核对字段名/事件名/错误码/默认值/`AGENT_AI_LLM_*` 配置；运行 `npm run check:contract`；确认 `specs/001-digital-human-platform/contracts/admin-api.md` §0.4 已登记三码；若实现与文档有偏差，先回写文档（中文 + 修订记录）再改代码；同步勾选 `tasks.md` 状态与 `plan.md`。
- [ ] T040 行数与依赖门禁：两侧 `npm run check:lines`、`npm run check:deps` 通过；确认新增文件全部 ≤500 行（超标按子组件/`useXxx`/纯函数拆分）；`package.json` 无新增依赖。
- [ ] T041 全量本地门禁：`admin-backend`（`typecheck`、`lint`、`test:coverage`、`check:lines`、`check:deps`、`check:contract`、`build`）与 `admin-frontend`（`lint`、`typecheck`、`test:coverage`、`check:lines`、`check:deps`、`build`）全绿；记录关键输出与覆盖率。
- [ ] T042 非交互冒烟与人工验收：按 `quickstart.md` §3 执行 4 条 curl（登录 / 参数非法 400 / 正常 SSE / 未配置 503）并保存输出摘要；按 `quickstart.md` §4 完成场景 A~G；记录真实模型下的首事件延迟与总耗时：同一需求连续生成 ≥5 次，记录每次首事件延迟与总耗时并取 P95，写入 `quickstart.md` §4 验收记录（SC-005 口径；不替代测试结论）。

---

## Dependencies & Execution Order

- Phase 1（T001~T002）先完成；Phase 2（T003~T009）中 `[P]` 任务可并行。
- US1（T010~T024）是 MVP：T010~T017 顺序依赖（请求→提示词→解析→构建→校验→编排→端点）；T018→T019→T020/T021/T022→T023 顺序依赖（API→状态机→组件→弹窗）；T024 为 US1 收口。
- US2（T025~T027）依赖 US1 的 T017/T019/T023；US3（T028→T029→T030→T031）依赖 US1 的 T023 与前端既有结构（T030 依赖 T029 扩展的 `initial.prefill` 类型，必须先 T029 后 T030）；US4（T032~T034）依赖 T013/T014 与 T022；US5（T035~T036）依赖 T004~T009、T010、T017、T020；US6（T037）依赖 T023。
- Phase 9（T038~T042）在所有故事完成后执行；T038 可在代码稳定后与 T039~T042 并行准备。

## 说明

- 所有任务完成后需保持 `spec.md` / `plan.md` / `tasks.md` 勾选状态与代码一致；任何实现口径偏离须回写 `research.md` / `data-model.md` / `contracts/` 并在 `spec.md` 修订记录登记。
- 本清单**不含**运行期/对话渲染改造、`agent-*` 子项目改动、新建第三方依赖或基础设施。
