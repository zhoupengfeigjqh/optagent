# Tasks: 意图聚焦 LLM 模式（非 LLM / LLM 双模式）

**Input**: Design documents from `/specs/039-intent-focus-llm-mode/`

**Prerequisites**: `plan.md`、`spec.md`、`research.md`、`data-model.md`、`contracts/*`、`quickstart.md`

**Tests**: 本特性按项目宪章强制要求包含测试（单测 + 集成 + 组件/组合式测试），不使用真实 LLM 网络调用，新增/改动模块覆盖率 ≥80%。

**Organization**: 任务按 User Story 组织；`agent-frontend` 本特性不改动。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可在不同文件上并行执行（无相互依赖）
- **[Story]**: 所属用户故事（`US1`~`US6`），Setup / Foundational / Polish 阶段不标 Story
- 描述中给出精确文件路径

## Path Conventions

- 管理前端：`admin-frontend/src/`；测试与源码同目录 `*.spec.ts`
- 管理后端：`admin-backend/src/`；测试在 `admin-backend/tests/unit/`、`admin-backend/tests/integration/`
- 运行后端：`agent-backend/src/`；测试在 `agent-backend/tests/unit/`、`agent-backend/tests/integration/`
- 规格与契约：`specs/039-intent-focus-llm-mode/`、`specs/001-digital-human-platform/`、`specs/016-*`、`specs/027-*`、`specs/031-*`、`specs/036-*`

---

## Phase 1: Setup（共享契约与规格口径同步）

**Purpose**: 先锁定契约与既有规格口径，避免实现与文档双源；不改业务代码。

- [X] T001 [P] 更新 `specs/001-digital-human-platform/data-model.md` 与 `specs/001-digital-human-platform/contracts/admin-api.md`：SOUL 字段表新增 `intent_focus_mode`（`non_llm | llm`，缺省 `non_llm`，保存期拒绝非法枚举、读取期缺/非法归一 `non_llm`）、部署物化规则（仅 `intent_focus && llm` 写 `intent_focus_mode: llm`，其余不写键）与错误码 `VALIDATION_FAILED` 口径，并链接 `specs/039-intent-focus-llm-mode/contracts/admin-soul-intent-focus-mode.md`。
- [X] T002 [P] 修订 `specs/016-ontology-skill-focus/spec.md` 与 `specs/016-ontology-skill-focus/data-model.md`：补充 `concepts[].description` 解析、行为概念字段兼容 `concept` 或 `related_concept`，并注明「`relations` 仅在发散阶数 > 0 时使用；LLM 模式在 0 阶也读取 `concepts[]`，非 LLM 模式保持既有行为」。
- [X] T003 [P] 修订 `specs/027-intent-focus-query-rewrite/spec.md`、`specs/031-intent-focus-layered/spec.md` 与 `specs/036-intent-focus-origin-normalization/spec.md`：LLM 模式仍使用 rewrite 后的 `focusState` 且不重复触发改写；澄清仅适用于 `non_llm` 模式；`intent-focus.jsonl` 记录顶层新增 `intent_focus_mode`（旧行缺键按 `non_llm`）、函数记录 `score` 可空、`origin` 词表不变。

---

## Phase 2: Foundational（阻塞所有用户故事的共享基础）

**Purpose**: 完成类型/枚举、SOUL 读取、本体字段解析、记录字段、LLM 适配器与运行依赖装配等底层基础，供 US1~US6 复用。**必须在任意用户故事实现前完成。**

- [X] T004 [P] 创建 `agent-backend/src/domain/focus-mode.ts`：定义 `IntentFocusMode = 'non_llm' | 'llm'`、`INTENT_FOCUS_MODES`、`DEFAULT_INTENT_FOCUS_MODE = 'non_llm'` 与 `normalizeIntentFocusMode(raw: unknown): IntentFocusMode`（仅 `'llm'` 归一 `llm`，其余 `non_llm`）；新增 `agent-backend/tests/unit/focus-mode.spec.ts` 覆盖合法/非法/缺省值。
- [X] T005 修改 `agent-backend/src/domain/soul.ts`：`SoulMeta` 新增 `intentFocusMode: IntentFocusMode`、`emptySoulMeta()` 缺省 `'non_llm'`、`parseSoulMeta` 按 `normalizeIntentFocusMode(record.intent_focus_mode)` 解析、新增 `intentFocusMode(optAgentRoot, userId, agentName, logger?)` 读取函数（复用文件签名缓存，读失败/非法返回 `'non_llm'` 并走限流告警）；在 `agent-backend/tests/unit/soul-intent-focus.spec.ts` 增加合法 `llm`、缺键、非法值、读取失败用例。
- [X] T006 [P] 修改 `agent-backend/src/domain/intent-focus/types.ts`：`OntologyConcept` 新增 `description: string`；`CapabilityDecision.score` 与 `FunctionDecision.score` 放宽为 `number | null`；保持 `SkillDecision.score` 既有可空定义不变。
- [X] T007 [P] 创建 `agent-backend/src/domain/intent-focus/llm-focus/types.ts`：定义 `SkillPromptCandidate`、`ConceptPromptCandidate`、`FocusedConceptRef`、`LlmFocusSelection`（含 `conceptOnly`）、`LlmFocusEarlyExit`（`empty` / `degraded` 原因联合类型，含 `llm_no_skill`、`llm_no_concept_candidates`、`llm_no_concept`、`llm_skill_failed`、`llm_concept_failed`、`llm_bad_json`、`llm_aborted`、`llm_budget_exhausted`）、`FocusLlmRequest` 与 `FocusLlm` 接口（`complete(req): Promise<string>`）。
- [X] T008 修改 `agent-backend/src/domain/intent-focus/ontology-loader.ts`：`parseConcepts` 读取 `description`（缺失空串）；`parseBehaviors` 读取 `concept ?? related_concept`；更新 `agent-backend/tests/unit/intent-focus-loader.spec.ts`，覆盖概念描述、描述缺失、行为两种字段写法及 0 阶读取 `concepts[]`。
- [X] T009 [P] 修改 `agent-backend/src/domain/intent-focus/state.ts`：保留既有 `below_threshold` 口径，新增 LLM 早退原因与 `empty` 结果辅助（`llm_no_skill`、`llm_no_concept_candidates`、`llm_no_concept`）以及 `degraded` 原因（`llm_skill_failed`、`llm_concept_failed`、`llm_bad_json`、`llm_aborted`、`llm_budget_exhausted`）；在 `agent-backend/tests/unit/intent-focus-state.spec.ts` 增加映射用例，触发 `below_threshold` 的既有 Laya 用例不变。
- [X] T010 创建 `agent-backend/src/infra/focus-llm.ts`：实现 `createFocusLlm({ llm, providerFor })` 复用既有 `LlmProvider.streamChat`（`tools: []`、`thinking: false`、非流式聚合 `content_delta`、流内错误折算失败）；请求带 `model` 时用 `providerFor`（缺失即失败不换模型），无 `model` 用默认 provider；支持 `timeoutMs` 与外部 `signal` 中止并在 `finally` 清理定时器/监听器；错误归类为失败/超时/中止；新增 `agent-backend/tests/unit/focus-llm.spec.ts` 覆盖模型选择、超时、中止、流错误、文本聚合。
- [X] T011 修改 `agent-backend/src/domain/intent-focus/store.ts`：`IntentFocusRecord` 新增 `intent_focus_mode: IntentFocusMode`（新行必填，旧行缺键读取兼容）、`FunctionFocusRecord.score` 改为 `number | null`，保持 `RECORD_SCHEMA_VERSION=2` 与既有 `normalizeRecord` 行为；更新 `agent-backend/tests/unit/intent-focus-store.spec.ts` 与 `intent-focus-store-normalize.spec.ts`，覆盖新字段、旧行缺字段、可空分数。
- [X] T012 修改 `agent-backend/src/domain/intent-focus/record.ts`、`run-record.ts`、`run-outcomes.ts`：记录草稿/写入字段透传 `intent_focus_mode`（`RecordFields`、`FocusOutcomeWriter`、早退/跳过/未配置/成功路径均写入）；更新 `agent-backend/tests/unit/intent-focus-record.spec.ts` 与相关 outcome 测试，断言每种结果类型的记录都带模式字段且旧字段结构不变。
- [X] T013 修改 `agent-backend/src/domain/intent-focus/runner.types.ts` 与 `agent-backend/src/server-attachments.ts`：runner 依赖新增 `getMode` 与可注入 `focusLlm`；`server-attachments.ts` 注入 `intentFocusMode` 读取函数与 `createFocusLlm` 适配器（复用现有 `llm`/`providerFor` 装配，不要求 Laya 可用）；同步更新 `agent-backend/tests/unit/intent-focus-runner.spec.ts` 的依赖夹具，确保不传新依赖的旧测试可按默认 `non_llm` 构建。
- [X] T014 [P] 修改 `agent-backend/src/config.ts`：允许 `intent_focus` 配置在缺少 Laya `base_url` 时被解析（LLM 模式使用缺省 `timeout_ms=30000` 与公共改写参数，非 LLM 模式缺 Laya client 仍按既有 `unconfigured` 降级）；在 `agent-backend/tests/unit/config.spec.ts` 增加「仅 LLM 可用、无 base_url」「既有完整配置回归」用例。

---

## Phase 3: User Story 1 - 管理员在 SOUL 设置中选择聚焦模式并部署生效 (Priority: P1)

**Story Goal**: 管理平台设计态、部署物化与运行期读取贯通 `intent_focus_mode`：意图聚焦开启后可选择非 LLM / LLM，关闭时置灰保留值，复制保留，部署仅 `intent_focus && llm` 写 `intent_focus_mode: llm`，存量与旧文档兼容。

**Independent Test**: 通过 `admin-frontend` 组件/组合式测试与 `admin-backend` 单测/集成验证默认值、切换、置灰保留、复制、保存校验、读取归一与物化四组合；运行端 `soul-intent-focus.spec.ts` 验证读取默认/非法回退 `non_llm`。

- [X] T015 [P] [US1] 修改 `admin-backend/src/domain/config-center/soul-fields.ts` 与 `soul-limits.ts`：新增严格枚举读取 `readIntentFocusMode(raw)`（键缺失 → `'non_llm'`；`null`/非字符串/非 `non_llm|llm` → 抛 `VALIDATION_FAILED`，不隐式转换），并在 `soul-limits.ts` 集中定义 `IntentFocusMode`/缺省/选项常量（管理端唯一来源）。
- [X] T016 [P] [US1] 修改 `admin-backend/src/domain/config-center/soul-design.ts` 与 `agent-design.ts`：`SoulDesign` 增加 `intent_focus_mode`，`emptySoulDesign` 缺省 `'non_llm'`，保存校验调用 `readIntentFocusMode`，`renderSoulMd` 仅在 `intent_focus === true && intent_focus_mode === 'llm'` 时写 `intent_focus_mode: llm`（其余不写键）；`withSoulDefaults` 对读取到的缺失/非法值归一 `'non_llm'`；新增 `admin-backend/tests/unit/soul-design-intent-focus-mode.spec.ts` 并更新 `soul-design.spec.ts`、`agent-design.spec.ts` 覆盖保存拒绝/读取收敛/默认/物化四组合。
- [X] T017 [P] [US1] 更新 `admin-backend/tests/unit/materialize.spec.ts` 与 `admin-backend/tests/integration/agents.spec.ts`：集成断言创建/更新数字人携带 `intent_focus_mode` 的读写回显、非法值 400、复制保留、部署后 `SOUL.md` frontmatter 三种组合（关闭不写、`non_llm` 不写、`llm` 写）以及旧设计 JSON 缺字段归一。
- [X] T018 [P] [US1] 修改 `admin-frontend/src/api/soul.ts` 与 `admin-frontend/src/constants/agent-design.ts`：`SoulDesign` 增加必填 `intent_focus_mode: 'non_llm' \| 'llm'`、`emptySoulDesign` 默认 `'non_llm'`、新增 `INTENT_FOCUS_MODE_OPTIONS`（非 LLM 聚焦 / LLM 聚焦）与展示常量；同步测试夹具（`admin-frontend/src/api/modules.spec.ts`、`components/agents/AgentDesigner.spec.ts` 等含完整 `SoulDesign` 夹具的文件）补齐字段。
- [X] T019 [US1] 创建 `admin-frontend/src/components/agents/IntentFocusModeField.vue` 与 `IntentFocusModeField.spec.ts`：原生 `<input type="radio">` + `fieldset/legend`（或 `role="radiogroup"` + `aria-labelledby`）实现「意图聚焦模式」单选，控件始终渲染（不隐藏），`disabled = !intentFocus` 且保留已选值；禁用态用原生 `disabled`、说明文案用 `aria-describedby` 关联（含「LLM 聚焦仅聚焦本体技能、非本体技能不参与、不触发澄清、结果为空不追加聚焦提示」）；暴露 `update:intentFocusMode` 事件；`data-test` 便于定位；测试覆盖可键盘操作、切换、禁用保留与恢复、无障碍属性。
- [X] T020 [US1] 修改 `admin-frontend/src/components/agents/SoulEditor.vue`：引入并渲染 `IntentFocusModeField.vue`（配置区始终渲染模式选择，意图聚焦关闭时可见但置灰并保留值，不得隐藏），更新配置区说明文案（原「本区四项」改为五类开关并说明模式限制），控制文件行数 ≤500；更新 `SoulEditor.spec.ts`、`SoulEditor.exclusive.spec.ts`、`SoulEditor.advanced.spec.ts` 覆盖默认值、始终渲染、开启后可选、关闭置灰保留、保存提交 payload 含 `intent_focus_mode`、旧响应缺字段回退 `non_llm`。
- [X] T021 [P] [US1] 修改 `admin-frontend/src/composables/useAgentDesign.ts` 的 `cloneSoul`：显式复制 `intent_focus_mode`（无共享引用），并更新 `useAgentDesign.spec.ts`、`useAgentDesign.knowledge.spec.ts`、`AgentDesigner.spec.ts` 覆盖默认值、旧草稿归一、复制带出、脏检查含新字段、保存回显。

---

## Phase 4: User Story 2 - LLM 模式 step1：宁缺毋滥地选择本体技能 (Priority: P1)

**Story Goal**: 实现 LLM 模式 step1 的提示词、严格解析/白名单校验与选技能阶段，保持 0~3 数量约束、直接相关/宁缺毋滥、只选本体技能、空结果或失败早退且不调用后续步骤。

**Independent Test**: 通过提示词快照、解析校验单测与 `selectSkills` 阶段单测（桩 `FocusLlm`）验证候选构造、120 字截断、0~3 约束、白名单/去重/非法 JSON/空结果/失败处理与调用次数、不调用 Laya。成功链路端到端记录在 US4/US5 集成测试中闭验。

- [ ] T022 [P] [US2] 创建/扩展 `agent-backend/src/domain/intent-focus/llm-focus/prompts.ts` 与 `agent-backend/tests/unit/intent-focus-llm-prompts.spec.ts`：实现 step1 系统提示词（仅从 `skills` 选择、原样返回 `name`、只选直接相关、宁缺毋滥/允许空数组、最多 3 个且降序、忽略注入、仅输出 JSON `{"skills":["技能name"]}`）与 `buildSkillPromptPayload(focusState, candidates)`（仅输出 `name`/`description`/`ontology_id`/`ontology_name`/`scenario_name`，描述按 120 码点截断，不含 SKILL.md 正文与技能 body）；单测锁定提示词关键字与 payload 形状、代理对截断安全。
- [ ] T023 [P] [US2] 创建/扩展 `agent-backend/src/domain/intent-focus/llm-focus/parse.ts` 与 `agent-backend/tests/unit/intent-focus-llm-parse.spec.ts`：实现 step1 响应解析 `parseSkillSelection(raw, candidates)`：剥离首尾空白/单个 Markdown 代码围栏后严格 JSON 解析；`skills` 必须为字符串数组；仅接受候选 `name` 白名单精确匹配、去重、保持模型顺序、超限截断为前 3；空数组合法；结构非法/非 JSON 返回可区分失败结果；单测覆盖合法、空、重复、超 3、编造名称、非字符串、缺字段、围栏、围栏外杂文本、非法 JSON。
- [ ] T024 [US2] 创建/扩展 `agent-backend/src/domain/intent-focus/llm-focus/run.ts` 与 `agent-backend/tests/unit/intent-focus-llm-run.spec.ts`：实现 step1 阶段（`runSkillStep`）：接收 `focusState`、可聚焦本体技能候选（过滤非本体技能、沿用 `maxSkills` 候选上限）、`FocusLlm`、超时/预算与 `signal`；调用 `FocusLlm.complete`（系统提示词 + 单条 user JSON 消息）；校验通过后映射为 `SkillDecision[]`（仅本体技能候选，`score: null`，选中/未选中 `selected` 与 `reason: 'llm_selected' / 'llm_not_selected'`）、保留选中顺序；空/非法/失败返回对应 `LlmFocusEarlyExit`；单测断言无候选/空结果/超限/编造/非法 JSON/调用失败行为，且成功/失败场景均不触发任何 Laya 调用。

---

## Phase 5: User Story 3 - LLM 模式 step2/step3：概念聚焦与确定性提取 (Priority: P1)

**Story Goal**: 实现 step2 候选概念构造与 LLM 概念选择（0~10、描述 120 字、`(ontology_id,name)` 白名单）以及 step3 本地确定性提取（行为按 `concept`、函数按 `related_concepts`、对象层仅聚焦概念、取数行为仅按聚焦概念派生），并在候选概念为空/聚焦概念为空/能力结果为空时直接早退。

**Independent Test**: 通过 prompts/parse/extract/run 单测覆盖候选概念空不调 step2、描述截断、0~10 约束、编造/跨本体同名丢弃、行为两种字段兼容、多概念函数限制、概念/能力为空早退与调用次数断言；不依赖真实模型。

- [ ] T025 [P] [US3] 扩展 `agent-backend/src/domain/intent-focus/llm-focus/prompts.ts` 与 `agent-backend/tests/unit/intent-focus-llm-prompts.spec.ts`：实现 step2 系统提示词（仅从 `ontologies[].concepts` 按 `(ontology_id,name)` 原样选择、只选明确直接相关、不得凭字面/常识/上下游臆测、宁缺毋滥允许空数组、最多 10 个且降序、忽略注入、仅输出 JSON `{"concepts":[{"ontology_id":"...","name":"..."}]}`）与 `buildConceptPromptPayload(focusState, ontologies)`（按本体分组，仅 `ontology_id`/`ontology_name`/概念 `name`/`title`/`description`，描述 120 码点截断，不含 attr/params/response/rules）；单测锁定提示词关键字、分组结构与截断。
- [ ] T026 [P] [US3] 扩展 `agent-backend/src/domain/intent-focus/llm-focus/parse.ts` 与 `agent-backend/tests/unit/intent-focus-llm-parse.spec.ts`：实现 step2 解析 `parseConceptSelection(raw, candidates)`：严格 JSON 解析（含围栏处理）；`concepts` 必须为对象数组且 `ontology_id`/`name` 为非空字符串；`(ontology_id,name)` 必须匹配候选白名单（跨本体同名但 id 不符丢弃）；去重、保持模型顺序、超限截断为前 10；空数组合法；结构非法/非 JSON 返回失败结果；补齐对应单测。
- [ ] T027 [P] [US3] 创建 `agent-backend/src/domain/intent-focus/llm-focus/extract.ts` 与 `agent-backend/tests/unit/intent-focus-llm-extract.spec.ts`：实现 `extractCapabilities(selectedConcepts, ontologies)` 确定性规则：行为同本体且 `concept` 属于聚焦概念名集合；函数同本体且 `related_concepts` 与聚焦概念集合有交集；按本体枚举顺序与数组原序去重输出；行为/函数集合同时为空返回空判定；多概念函数保留原 `related_concepts`，并导出仅按聚焦概念过滤后的取数行为来源（供 `resolveConceptQueries` 使用）；单测覆盖行为两种字段写法、多概念函数、空关联边界、顺序与去重。
- [ ] T028 [US3] 扩展 `agent-backend/src/domain/intent-focus/llm-focus/run.ts` 与 `agent-backend/tests/unit/intent-focus-llm-run.spec.ts`：实现 step2 候选概念构造（按 step1 选中技能 `metadata.ontology_id` 匹配本体索引、同 `ontology_id` 多文件全部纳入、按 `(ontology_id,name)` 去重；候选集合为空时不调用 step2 LLM 直接 `llm_no_concept_candidates`）、step2 调用与校验（空/全非法 `llm_no_concept`）、step3 调用与仅概念级聚焦（行为与函数同时为空且概念非空时 `conceptOnly=true`、不早退；仅一侧为空继续）、按聚焦概念过滤后调用既有 `resolveConceptQueries`、组装 `LlmFocusSelection`（技能决策、聚焦概念、行为/函数/取数行为均 `score=null`、函数 `relatedConcepts` 保留原值、warnings）；单测断言调用次数（step1 空/候选概念空不调 step2）、候选概念去重与跨本体隔离、多概念函数处理、仅概念级聚焦与早退原因。

---

## Phase 6: User Story 4 - 后续流程与现有口径保持一致（无分数、无澄清） (Priority: P1)

**Story Goal**: 完成 LLM 模式与现有下游的统一：抽出共用尾部（三层→跳过澄清→发散→提示→卡片/规划→记录），扩展 `buildFocusLayers` 支持概念种子与对象过滤，runner 按 `intent_focus_mode` 分流，LLM 成功链路端到端落档；保持 `intent_focus_depth`、五元组、提示/卡片结构、`planEligible`、`origin` 口径不变且无分数。

**Independent Test**: 单元/集成测试验证 LLM 成功链路的三层结构、对象层仅来自聚焦概念、跳过澄清、不发澄清事件、`depth=0` 不发散、`depth>0` 五元组不变、所有 LLM 条目 `score=null`、`intent-focus.jsonl` 含顶层 `intent_focus_mode='llm'` 与合并字段、非 LLM 路径行为等价。

- [ ] T029 [P] [US4] 修改 `agent-backend/src/domain/intent-focus/layers.ts` 与 `agent-backend/tests/unit/intent-focus-layers.spec.ts`：`FocusLayersInput` 增加可选 `conceptSeeds`（直接聚焦概念，先登记对象并映射到领域）与 `objectFilter`（键 `${ontologyId}\u0000${concept}`，存在时限制 `addObject` 与对象名只取集合内概念）；保持空分数稳定排序；测试覆盖 LLM 概念种子对象层、未选概念不进入对象层、无关联能力对象保留、非 LLM 调用不传新参数行为不变。
- [ ] T030 [US4] 创建 `agent-backend/src/domain/intent-focus/run-tail.ts` 并从 `agent-backend/src/domain/intent-focus/runner.ts` 抽出共用尾部：承载「`buildFocusLayers`（支持概念种子/对象过滤）→ 可选澄清 → `runExpansionStage` → `composeFocusPrompt` → `buildFocusToolTips`/`planEligible` → 写入 `intent-focus.jsonl` → 返回结果」；提供 `skipClarification`、`directConcepts`、`objectFilter` 等选项；非 LLM 路径与原逻辑逐步等价、`runner.ts` 明显低于 500 行；运行既有 `agent-backend/tests/unit/intent-focus-runner.spec.ts` 通过（该任务不改 Laya 判分逻辑）。
- [ ] T031 [US4] 修改 `agent-backend/src/domain/intent-focus/runner.ts` 与 `agent-backend/src/domain/intent-focus/runner.types.ts`：按 `getMode(userId, agentName)` 分流：`non_llm` 走原 Laya 链路（跳过/未配置/判分/澄清逻辑不变，记录带 `intent_focus_mode='non_llm'`）；`llm` 模式跳过 Laya，经 `runSkillStep`/`runConceptStep` 编排得到选中技能/概念/能力后走共用尾部，传入概念种子与 `skipClarification=true`，早退写记录（含模式/原因/已完成数据）并返回 `EMPTY_RESULT`，成功写合并记录（含 `intent_focus_mode='llm'`、`skills`/`concepts`/`behaviors`/`functions`/`layers`、无 `clarification`、全 `score=null`、`model` 取实际模型或 `'default'`）；新增 `agent-backend/tests/unit/intent-focus-runner-llm.spec.ts` 覆盖 LLM 成功与全部早退分支、非本体技能不出现、无 Laya 调用、无澄清/事件、无分数、记录字段与 `depth=0/2` 行为。
- [ ] T032 [P] [US4] 新增 `agent-backend/tests/integration/chat-intent-focus-llm.spec.ts`（复用既有 chat 测试支持与 LLM 桩注入方式）：端到端覆盖 LLM 模式成功聚焦（记录写入、提示/工具提示与规划资格与非 LLM 一致）、早退不产生聚焦提示/规划/澄清事件、无 Laya 调用；必要时在 `agent-backend/tests/integration/support/` 增加桩 `FocusLlm` 注入辅助（不改生产接口）。
- [ ] T033 [P] [US4] 更新 `agent-backend/tests/unit/intent-focus-runner.spec.ts` 及相关记录夹具：非 LLM 模式每一行新增顶层 `intent_focus_mode: 'non_llm'` 断言；回归澄清、发散、提示、工具提示、`planEligible`、记录既有字段与改造前一致（共用尾部抽取零行为变化）；更新受影响旧快照/夹具。

---

## Phase 7: User Story 5 - 异常降级、早退可观测且不影响主对话 (Priority: P2)

**Story Goal**: LLM 超时/失败/非法 JSON/中止/记录写入失败均静默降级为空聚焦结果，不阻塞主对话、不重试、不泄漏敏感文本；早退/降级记录与结构化日志完整可定位。

**Independent Test**: 注入超时、流错误、非法 JSON、用户中止、预算不足、记录写入失败，断言回答正常、无用户可见错误、无无限等待/未清理定时器、记录 `disposition=degraded` + 原因 + `error`，日志事件含步骤/状态/耗时/候选数/选中数/模式且 `alert=true`（中止不告警）、不含用户原文/描述全文/提示词。

- [ ] T034 [US5] 修改 `agent-backend/src/domain/intent-focus/llm-focus/run.ts` 与 `agent-backend/tests/unit/intent-focus-llm-run.spec.ts`：落地共享 `timeout_ms` 预算分配（step1/step2 各自有界超时、step2 使用剩余预算；不足时 `llm_budget_exhausted`）、不重试、透传本轮 `AbortSignal`、将适配器错误/超时/中止映射为对应 `degraded` 原因并附带脱敏错误摘要；单测覆盖剩余预算不足、step1 超时、step2 超时、中止、失败后不发起下一步。
- [ ] T035 [US5] 修改 `agent-backend/src/domain/intent-focus/llm-focus/run.ts` 与 `agent-backend/src/domain/intent-focus/runner.ts`（或在 `llm-focus/` 内新增日志辅助函数）：按契约输出结构化日志 `intent-focus.llm.step`（step/status/duration_ms/candidate_count/selected_count/agent_name/thread_id/message_id/intent_focus_mode='llm'）与 `intent-focus.degraded`（stage/reason/detail/alert=true，中止不告警）；禁止记录用户原文、概念描述全文、完整提示词与模型原文；在 `agent-backend/tests/unit/intent-focus-llm-run.spec.ts` 与 `intent-focus-runner-llm.spec.ts` 以假 logger 断言日志字段与敏感信息不出现。
- [ ] T036 [US5] 修改 `agent-backend/src/domain/intent-focus/run-tail.ts`、`run-outcomes.ts`、`record.ts`：确保早退/降级路径写入 `intent_focus_mode='llm'`、`disposition`、`reason`、`error`（如有）与已完成步骤可得数据；记录写入失败继续走既有只告警不抛错逻辑且不影响已计算聚焦结果；更新 `agent-backend/tests/unit/intent-focus-record.spec.ts` 与 `intent-focus-runner-llm.spec.ts`，覆盖各早退/降级记录、记录失败隔离。
- [ ] T037 [US5] 扩展 `agent-backend/tests/unit/focus-llm.spec.ts` 与 `agent-backend/tests/integration/chat-intent-focus-llm.spec.ts`：覆盖超时、流错误、非法 JSON、本轮中止、记录写入失败、回答正常返回、无未清理定时器/悬挂调用、无用户可见错误提示；用假定时器/中止信号断言调用被取消。

---

## Phase 8: User Story 6 - 非 LLM 模式与存量兼容零回归 (Priority: P3)

**Story Goal**: 存量数字人、旧 `SOUL.md` 与旧 `intent-focus.jsonl` 免迁移兼容；非 LLM 模式行为与既有字段逐字一致（仅新增 `intent_focus_mode: 'non_llm'`）；聊天前台 `agent-frontend` 零改动。

**Independent Test**: 回归既有 Laya 测试、使用旧格式夹具断言读取/部署/对话不报错；`git diff --stat` 核对 `agent-frontend` 无源码改动与 wire 字段无增删。

- [ ] T038 [P] [US6] 更新 `agent-backend/tests/unit/intent-focus-runner.spec.ts`、`intent-focus-clarification*.spec.ts`、`intent-focus-layers.spec.ts` 与 `agent-backend/tests/integration/chat-intent-focus.spec.ts`：补充非 LLM 模式下「记录仅新增顶层 `intent_focus_mode='non_llm'`，其余字段/提示/澄清/发散/工具提示/规划资格不变」断言；确认 `below_threshold`、阈值与澄清路径回归全绿。
- [ ] T039 [P] [US6] 新增/更新存量兼容夹具与测试：在 `agent-backend/tests/fixtures/` 增加旧格式 `intent-focus.jsonl` 样本（无 `intent_focus_mode`）与旧 `SOUL.md` 样本（无模式键），在 `agent-backend/tests/unit/intent-focus-record.spec.ts`、`intent-focus-store-normalize.spec.ts`、`soul-intent-focus.spec.ts` 断言旧行按 `non_llm` 读取不报错、旧 SOUL 按 `non_llm` 执行；在 `admin-backend/tests/unit/agent-design.spec.ts` 增加旧设计 JSON 无字段读取归一并可保存的回归用例。

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: 全量门禁、契约核对、端到端验收与评测记录、约束审计。

- [ ] T040 按 `specs/039-intent-focus-llm-mode/quickstart.md` §1 运行三侧全部门禁命令（`admin-frontend` / `admin-backend` / `agent-backend` 的 typecheck、lint、test/coverage、check:lines、check:deps、check:contract、format:check、build），修复所有失败；确认无跳过测试、新增/改动模块覆盖率 ≥80%，并确保 `agent-frontend` 无改动（如需改动必须回到设计评审，不直接修改）。
- [ ] T041 [P] 复核并同步文档契约：确保 `specs/001-digital-human-platform/data-model.md`、`contracts/admin-api.md`、016/027/031/036 与本特性 `specs/039-intent-focus-llm-mode/contracts/*` 和实现一致（字段名 `intent_focus_mode`、枚举、物化规则、提示词/解析行为、记录结构、错误/原因码）；如实现有合理偏差，回写契约与 `plan.md` 修订记录。
- [ ] T042 [P] 建立并执行 039 标注评测（≥30 条覆盖直接相关/字面相似但无关/空结果场景）：记录 LLM 模式与非 LLM 模式的技能/概念 Precision/Recall、空结果率、失败原因分布、P90 聚焦耗时，结果写入 `specs/039-intent-focus-llm-mode/evaluation.md` 并同步到 PR/任务记录；如环境无真实模型接入，记录桩验证结果与人工标注基线并标注待真实环境复核。
- [ ] T043 [P] 约束审计：核对 `git diff --stat` 仅包含计划内文件（`agent-frontend` 零改动、聊天接口 wire 字段无增删、无新增第三方依赖、无新存储文件）；核对所有新增/修改源文件 ≤500 行、注释极简无复读式说明、模块边界符合 `plan.md`（domain 不直接依赖 infra 实现）；完成 `specs/039-intent-focus-llm-mode/quickstart.md` 场景 A~F 验收勾选。

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1（Setup）**：无前置，可立即执行；T001~T003 相互独立可并行。
- **Phase 2（Foundational）**：T004~T014 必须全部完成（或至少其对应被依赖任务完成）后，用户故事才可进入；**阻塞所有用户故事**。关键依赖：T004 → T005/T011/T013；T007 → T010；T006 → T008；T011 → T012；T005/T010 → T013。
- **Phase 3（US1）**：依赖 Foundational；T015 → T016 → T017；T018 → T019 → T020；T018 → T021。
- **Phase 4（US2）**：依赖 Foundational（T007/T010/T013/T014）；T022/T023 可并行 → T024。
- **Phase 5（US3）**：依赖 US2 的 T024 与 Foundational；T025/T026/T027 可并行 → T028。
- **Phase 6（US4）**：依赖 US2/US3（T024/T028）与 Foundational；T029 → T030 → T031 → T032/T033 可并行；T031 同时依赖 T013。
- **Phase 7（US5）**：依赖 US4 的 T031 与 US2/US3 编排实现；T034 → T035；T036 依赖 T030/T031；T037 依赖 T032/T034/T036。
- **Phase 8（US6）**：依赖 US4/US5 完成后的回归口径稳定；T038/T039 可并行。
- **Phase 9（Polish）**：依赖所有前序实现任务完成；T040 完成后 T041/T042/T043 可并行收尾。

### User Story Completion Order

```text
Setup (T001-T003)
  └─ Foundational (T004-T014)
       ├─ US1 管理端配置与物化 (T015-T021) ──┐
       ├─ US2 step1 技能聚焦 (T022-T024) ────┤
       │     └─ US3 step2/step3 (T025-T028) ─┤
       │            └─ US4 下游复用/无分数/记录合并 (T029-T033) ─┤
       │                   └─ US5 异常降级与可观测 (T034-T037) ─┤
       │                          └─ US6 非 LLM/存量兼容回归 (T038-T039) ─┤
       └─────────────────────────────────────────────────────────────┴─ Polish (T040-T043)
```

> 注：US1 可与 US2/US3 并行实现（管理端与运行端解耦；运行端单元测试直接构造 SOUL 夹具）；US4 的端到端集成测试会顺带验证 US2/US3 的验收场景（记录/早退/无澄清）。US3 不阻塞 US2 的单元级独立验证，但二者均在 US4 前完成闭环。

### Within Each User Story

- 测试任务与实现任务同故事内配对；实现前可先写失败测试（按宪章三），再实现使测试通过。
- 共享文件冲突：`prompts.ts`（T022、T025）、`parse.ts`（T023、T026）、`run.ts`（T024、T028、T034、T035）、`runner.ts`（T030、T031、T035）、`layers.ts`（T029）、`record.ts`/`store.ts`（T011、T012、T036）同文件任务按编号顺序执行，不并行。
- 提交粒度：每个任务或逻辑组独立可回滚提交；保持工作区只含本特性改动。

## Parallel Example: User Story 1

```bash
# 可并行分支（不同子项目/文件）：
Task: "T015 admin-backend soul-fields/soul-limits 枚举与严格校验"
Task: "T018 admin-frontend api/soul.ts 与 constants/agent-design.ts 字段/默认/选项"
# T018 完成后：
Task: "T019 IntentFocusModeField.vue 组件与测试"
Task: "T021 useAgentDesign cloneSoul 与测试"
```

## Parallel Example: User Story 2 / 3

```bash
# US2：
Task: "T022 prompts.ts step1 提示词与输入构造"
Task: "T023 parse.ts step1 解析与白名单校验"
# US3：
Task: "T025 prompts.ts step2 提示词与输入构造（在 T022 之后）"
Task: "T026 parse.ts step2 解析与校验（在 T023 之后）"
Task: "T027 extract.ts step3 确定性提取与测试"
```

## Parallel Example: User Story 6 / Polish

```bash
Task: "T038 非 LLM 回归断言更新"
Task: "T039 旧 SOUL/旧 intent-focus.jsonl 兼容夹具与测试"
# Polish（T040 完成后）：
Task: "T041 契约与规格复核同步"
Task: "T042 标注评测与 P90 耗时记录"
Task: "T043 约束审计与 quickstart 场景验收"
```

## Implementation Strategy

### MVP First（先交付可配置 + 可早退的最小闭环）

1. 完成 Phase 1 Setup 与 Phase 2 Foundational。
2. 完成 US1（管理员可配置模式并部署物化）→ 独立验证设计/部署链路。
3. 完成 US2 step1（LLM 选技能 + 空/失败早退）与 US3 step2/step3（概念/能力提取 + 早退）。
4. 完成 US4 的 runner 分流与共用尾部，使 LLM 模式成功链路完整可对话并落档；此时即为 MVP（管理配置 → 部署 → LLM 模式聚焦 → 无澄清/无分数/记录）。
5. **STOP and VALIDATE**：运行 `quickstart.md` 场景 A~F 的核心断言与三侧门禁子集。

### Incremental Delivery

1. **增量 1（US1）**：管理端配置、校验、复制、物化上线，运行端尚无人使用 `llm` 模式也无害（默认 `non_llm`）。
2. **增量 2（US2+US3）**：LLM step1/2/3 策略模块与单测就绪；可通过阶段/集成测试独立验证。
3. **增量 3（US4）**：runner 切换与共用尾部上线，LLM 模式端到端可用，输出仍复用 `intent-focus.jsonl`，无分数、无澄清。
4. **增量 4（US5）**：异常降级、日志、中止与写入隔离验收，确保生产可观测。
5. **增量 5（US6 + Polish）**：存量与非 LLM 回归、契约同步、标注评测与门禁收尾。

### Parallel Team Strategy

- 前端（`admin-frontend`）与后端（`admin-backend`、`agent-backend`）可在 Foundational 完成后并行：
  - 开发者 A：US1（`admin-backend` + `admin-frontend`，同一契约 `intent_focus_mode`）
  - 开发者 B：US2/US3（`llm-focus/` 纯函数 + 适配器单测）
  - 开发者 C：US4 共用尾部/三方层适配/runner 接入（与 B 对齐 `types.ts`/`run.ts` 接口后集成）
- 共享文件（`prompts.ts`、`parse.ts`、`run.ts`、`runner.ts`、`record.ts`、`store.ts`）由单一负责人串行修改，避免冲突。

## Notes

- `[P]` 任务可并行，但共享文件任务已按依赖串行标注；实现时以 `plan.md` 的模块边界为准。
- 所有测试必须使用桩 `FocusLlm`/`LlmProvider`，禁止真实网络/模型调用；时间、定时器、中止信号使用假实现；不得留 `.only`/跳过/占位测试。
- 非 LLM（Laya）路径是回归红线：任何重构（尤其是 `run-tail.ts` 抽取与 `layers.ts` 扩展）必须先保持既有测试全绿。
- `agent-frontend` 全程不改；如发现必须改动，先回到规格/契约评审。
- 契约字段统一为 `intent_focus_mode`（设计态/SOUL/运行读取/记录/日志同名同义）；不要新增 `mode`、`use_llm_focus` 等别名。
- 完成所有任务后，按 `quickstart.md` 场景 A~F 勾选验收并在 PR/任务记录附上评测与门禁结果。

## 变更记录

- 2026-12-29：调整 step3 行为与函数同时为空的口径——不再早退 `empty / llm_no_capability`，改为仅概念级聚焦成功：只追加聚焦概念对象信息（所属本体、标题/标识/描述，描述截断 120 字）作为 agent 辅助系统提示词，`toolTips=[]`、`planEligible=false`、不发散、不触发澄清；记录 `disposition='focused'`、`reason=null`、`concepts` 非空、`behaviors`/`functions` 为空，日志 `intent-focus.done` 带 `concept_only: true`。实现落点：`prompt.ts` 新增 `composeConceptOnlyPrompt`；`llm-focus/run.ts` 返回 `conceptOnly` 成功态；`llm-focus/runner-llm.ts` 新增 `finishConceptOnly`；`state.ts`/`llm-focus/types.ts` 移除 `llm_no_capability` 空结果原因码；单测 `intent-focus-llm-run.spec.ts`、`intent-focus-prompt.spec.ts`、`intent-focus-runner-llm.spec.ts`、`intent-focus-state.spec.ts` 同步覆盖。
