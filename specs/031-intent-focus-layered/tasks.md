# 任务清单：意图聚焦分层组织与意图澄清（031）

**输入**：`specs/031-intent-focus-layered/` 下的设计文档
（`spec.md` v0.9 / `plan.md` / `research.md` / `data-model.md` / `contracts/` / `quickstart.md`）

**格式**：`- [ ] [TaskID] [P?] [Story?] 描述（含文件路径）`
- `[P]`：可与同阶段其他 `[P]` 任务并行（不同文件、无未完成依赖）
- `[USn]`：归属的用户故事（对应 `spec.md` 的 6 个故事）
- Phase 1 / Phase 2 / 收尾阶段**不带**故事标签

**路径约定**：后端单测平铺在 `agent-backend/tests/unit/` 与 `agent-backend/tests/integration/`
（既有约定 `intent-focus-*.spec.ts`）；前端 spec 与被测文件同目录（既有约定）。

**测试**：本特性**包含**测试任务——`spec.md` 的每个用户故事都写明了「独立测试」，
`quickstart.md` §2~§5 列出了可跑验证场景，宪章原则三要求覆盖率 ≥ 80%。

**本次修订（`/speckit.analyze` 复核后）**：
① 修正任务顺序矛盾——`prompt.ts` 签名变更（原 T009）从 Foundational 迁至 US1 阶段，
   确保**每个 Phase 结束时后端可编译**；
② 新增 `runner.ts` 拆分任务（宪章 L60：实测 731 行 → MUST ≤ 500 行）；
③ 新增 5 个后端新域模块登记 80/80/80/80 单列覆盖率阈值任务（宪章 L88-89）；
④ 新增澄清事件结构化日志埋点任务（KFR-005）；
⑤ 新增输入改写口径回归任务（FR-044）与判定模型调用轮次断言（KFR-002）；
⑥ 澄清类型独立成文件，避免继续加长已超限的 `frontend/src/api/types.ts`（502 行）；
⑦ 两个前端超限文件给出**可执行**的收敛手段（`types.ts` 迁出既有 interaction 四件套；
   `ChatPanel.vue` 样式外置为 `chat-panel.css` + Esc 瀑布抽为 `useChatEscape.ts`）；
⑧ 新增「需求覆盖映射」表（FR / KFR / SC → 任务），使覆盖声明可逐条反查；
⑨ 任务数由 64 调整为 76（**第一次**调整，T001~T076），阶段数仍为 9（后续调整见 ⑫）；
⑩ 吸收用户 2026-12-01 追加的三条弹窗界面口径（spec v0.7）：**候选不展示得分**
   （T023 / T054 / T055 增断言）、**标题固定「请问你想聚焦哪方面信息（可多选）」**（T025 / T054 / T055）、
   **倒计时可见且逐秒更新**（T054 / T055）；SC 由 11 条增至 12 条（新增 SC-012）；
⑪ 吸收用户 2026-12-01 追加的「候选只留中文标题」（spec v0.8）：FR-018 收窄为
   **候选行只渲染 `label`**，MUST NOT 渲染英文标识名 / 类别 / 读写 / 所属对象 / 所属本体 / 得分；
   数据层字段全部保留（供排序、留档与排障）；T023 / T024 / T041 / T054 / T055 已同步。
⑫ **第二次 `/speckit.analyze` 复核（16 项发现）落地**：新增 **T069 端点计时验证**
   （宪章 L127-128）与 **T070 跨侧边界核对**（FR-045），原 T069~T076 顺延为 T071~T078，
   任务数 **76 → 78**；同步修 FR-014 触发判据措辞（T024 / T037 / Phase 6 目标）、
   补 FR-039 只写不读断言（T075→T077 体系内）、登记纯类型文件的测试豁免（G2）。

---

## Phase 1：基线与准备（Setup）

**目的**：固定改造前的回归基线，确认澄清路径可达（无代码改动）。

**独立测试标准**：两端既有门禁全绿，且存在一个「本体非空 + 开启意图聚焦」的本体 skill 可供澄清路径验收。

- [X] T001 跑通 `agent-backend` 与 `frontend` 两端基线门禁（`npm run gate` / `npm run lint && npm run typecheck && npm run test:coverage && npm run build`），把结果与耗时记入本文件末尾「实施状态」段，作为回归对照基线 — 文件 `specs/031-intent-focus-layered/tasks.md`
- [X] T002 [P] 核对运行环境存在**本体非空**的本体 skill（`SKILL.md` 头部 `metadata` 含 `ontology_id` 与 `ontology_name`，其 `ontology.yaml` 含 `behaviors[]` 或 `functions[]`）且该数字人 `intent_focus: true`；把样例路径记入「实施状态」段 — 文件 `agent-backend/.opt-agent/users/*/user-data/*/skills/*/SKILL.md`
- [X] T003 [P] 记录 `intent-focus.jsonl` 改造前一条样本的 `behaviors[]` / `functions[]` / `concepts[]` / `tool_tip_behaviors[]` 字段值，以及 `runner.ts` 的**行数基线（实测 731 行）**，作为「既有留档字段一字不改」与「宪章 L60 拆分目标」的对照 — 文件 `specs/031-intent-focus-layered/tasks.md`

---

## Phase 2：三层结构与澄清负载（Foundational）

**目的**：建立「领域 → 对象 → 功能」三层语义的**唯一载体**与澄清通用负载。
本阶段只产出纯函数与类型，**不改动任何既有调用点**，因此结束时后端仍可编译。

**独立测试标准**：
- 给定非法选择集，`validateClarificationSelection` 返回结构化错误；给定合法选择集则通过
- `layers.ts` 的领域归集满足 data-model §1.5 的 5 条不变量
- **Phase 结束时 `npm run typecheck` 通过**（本阶段未触碰任何调用点）

- [X] T004 [P] 创建澄清通用负载模块：定义 `ClarificationOption`（`id` / `label` / `description?` / `group?` / `tags?` / `score?`）与 `ClarificationPayload`（`options` / `minSelect` / `allowSkip`），实现纯函数 `validateClarificationSelection`（选 0 项、含未知 id、长度不足均返回错误列表）；**MUST NOT 出现本体 / 行为 / 函数 / 概念等本体语义** — 文件 `agent-backend/src/domain/clarification.ts`
- [X] T005 补通用负载单测：覆盖合法选择集通过、选 0 项报错、含未知 id 报错、长度不足报错、重复 id 去重、`options` 为空数组时判定为「无可澄清」 — 文件 `agent-backend/tests/unit/clarification.spec.ts`
- [X] T006 [P] 在意图聚焦类型文件中新增三层结构类型：`FocusDomain` / `FocusObject` / `FocusCapability`（含 `kind` / `opType` / `objectNames` / `source`）/ `FocusLayers`，以及澄清结局 `ClarificationOutcome`；**既有 `CapabilitySelection` / `CapabilityDecision` / `FunctionDecision` / `FocusToolTip` 一字不改** — 文件 `agent-backend/src/domain/intent-focus/types.ts`
- [X] T007 新建三层结构构建模块：实现 `buildFocusLayers` 的**领域归集**部分（本体技能 → `domainKey = ontologyId`，非本体技能 → `domainKey = skillName`，按分数降序 + 判分原序稳定排序）；对象与功能归集先留空数组，由后续故事填充 — 文件 `agent-backend/src/domain/intent-focus/layers.ts`
- [X] T008 补三层结构单测（领域部分）：本体技能带 `ontologyId` / `ontologyName`、非本体技能 `ontologyId` 为 `null`、分数为 `null` 的领域排在末尾、同分保持判分原序、`domainKey` 取值符合 data-model §1.6 — 文件 `agent-backend/tests/unit/intent-focus-layers.spec.ts`

---

## Phase 3：用户故事 1（P1）— 领域聚焦

**目标**：把聚焦产出的第一层从「技能数组」升级为「领域集合」，非本体技能止步于领域层；
同时借本特性把已超宪章上限的 `runner.ts` 收敛回 ≤ 500 行。

**独立测试标准**（对应 `spec.md` 用户故事 1）：
- 领域集合只保留得分严格大于技能阈值的技能；本体标识无匹配的技能不参与判分
- 本体技能条目带 `ontologyId` 与 `ontologyName`；非本体技能条目**不产生**任何对象与功能
- 提示中的领域标题行与改造前一致（`技能 X` / `技能 X → 本体 Y（ontology_id=Z）`）
- **`runner.ts` 行数从基线 731 收敛到 ≤ 500**（宪章 L60）
- **判定模型调用轮次与改造前一致**（KFR-002：分层不得增加调用轮次）
- **Phase 结束时 `npm run typecheck` 与既有单测全绿**（渲染器签名变更与调用点改造 MUST 同阶段完成）

- [X] T009 [US1] 拆分 `runner.ts`：把「本体索引装配」（概念 / 行为 / 函数的本体侧索引构建与查询）抽为独立模块 `intent-focus/ontology-index.ts`，`runner.ts` 只保留编排调用；**拆分后 `runner.ts` MUST ≤ 500 行**（基线 731 行，记于 T003）；抽取 MUST 保持既有行为逐条不变 — 文件 `agent-backend/src/domain/intent-focus/runner.ts`、`agent-backend/src/domain/intent-focus/ontology-index.ts`
- [X] T010 [P] [US1] 补本体索引单测：断言索引产出的概念 / 行为 / 函数查询结果与拆分前逐条一致、跨本体同名按既有口径合并、无本体时返回空索引 — 文件 `agent-backend/tests/unit/intent-focus-ontology-index.spec.ts`
- [X] T011 [US1] 改造聚焦编排的阶段链为「领域 → 行为 → 功能」三段并产出 `FocusLayers`：领域段复用既有 `selectSkills`（**阈值口径与去重规则一律不改**），把入选技能映射为 `FocusDomain[]`；`CapabilitySelection` 的既有产出保持不变 — 文件 `agent-backend/src/domain/intent-focus/runner.ts`
- [X] T012 [US1] 把规划资格判定改由三层结果计算（本体领域 ≥ 1 且直接命中的功能条目 ≥ 1，与 FR-041 等价）；判定式本身不变，仅数据来源改为 `FocusLayers` — 文件 `agent-backend/src/domain/intent-focus/runner.ts`
- [X] T013 [US1] 扩展聚焦编排单测：断言领域集合只含过阈值技能、本体标识无匹配的技能不入选、非本体技能不产生对象与功能、既有早退分支（聚焦关闭 / 跳过 / 无配置 / 无技能 / 全批失败 / 低于阈值）的返回与落档逐条不变、**判定模型调用次数与改造前一致（KFR-002）** — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`
- [X] T014 [P] [US1] 扩展三层结构单测：断言领域归集满足 data-model §1.5 不变量 1、4、5（对象与功能此时为空） — 文件 `agent-backend/tests/unit/intent-focus-layers.spec.ts`
- [X] T015 [US1] 把提示词模块改造成**纯渲染器**：`composeFocusPrompt` 入参改为 `(layers, options)`，按「领域块 → 对象块 → 功能条目」三段渲染，删除旧的 `PromptItem` / `BehaviorLine` / `FunctionLine` / `ownerByOntology` 与函数行内嵌「→ 取数行为名」的引用；提示首行与长度上限分档不变；**MUST 与 T011 同阶段完成**（唯一运行期调用点 `runner.ts`），否则本阶段结束时后端不可编译 — 文件 `agent-backend/src/domain/intent-focus/prompt.ts`
- [X] T016 [P] [US1] 补提示词渲染单测：断言输出含「对象 {人读名}（{标识}）」「· 写行为：」「· 读行为：」「· 函数：」，**不含**「关键行为」「关键功能」；非本体技能渲染为 `技能 X（非本体技能）` 且无对象段与功能段；空对象 / 空功能时渲染不抛错；**断言渲染层不重算归属（同一 layers 恒定产出同一文本，且渲染入口不读取本体 —— KFR-001）** — 文件 `agent-backend/tests/unit/intent-focus-prompt.spec.ts`

---

## Phase 4：用户故事 2（P1）— 行为聚焦与对象层

**目标**：行为聚焦产出「涉及哪些行为对象」，并标注读写动作。

**独立测试标准**（对应 `spec.md` 用户故事 2）：
- 对象集合来自入选行为关联的本体概念；同一对象只出现一次
- 行为条目带读写类别（读 / 写）；本体未声明读写属性时按只读呈现
- 行为未关联对象时，该行为仍计入功能集合且直接挂在所属领域下，**不生成空对象**

- [X] T017 [US2] 在三层构建模块实现**行为 → 对象归集**：入选行为按其关联概念产出 `FocusObject[]`（对象人读名称取本体 `concepts[].title`，缺失时以概念名兜底），行为条目写入 `FocusCapability`（`kind='behavior'`、`opType` 取本体读写属性、`objectNames` 至多 1 个、`source='auto'`）；行为无关联概念时 `objectNames` 为空数组且**不生成对象条目** — 文件 `agent-backend/src/domain/intent-focus/layers.ts`
- [X] T018 [P] [US2] 扩展三层结构单测：断言两个行为各带一个对象时对象集合为 2、同一概念被两个行为命中时对象只出现一次而行为各自保留、行为无概念时不产生对象条目且功能条目仍存在、`opType` 为 `command` / `query` / 缺省只读三态 — 文件 `agent-backend/tests/unit/intent-focus-layers.spec.ts`
- [X] T019 [P] [US2] 扩展聚焦编排单测：断言行为聚焦结果贯通到对象集合与功能条目（对象集合非空时**不触发**澄清）、发散起点仍是直接命中行为所属对象 — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`

---

## Phase 5：用户故事 3（P1）— 功能聚焦与功能层

**目标**：功能聚焦产出「需要用什么函数做计算或判断」，并与行为同层归入对象之下。

**独立测试标准**（对应 `spec.md` 用户故事 3）：
- 函数条目按独立阈值入选（过函数阈值但未过行为阈值时仍入选）
- 一个函数关联多个对象时，在每个关联对象下各出现一次，同一领域内不重复登记
- 取数行为（由函数反查）计入功能集合且 `source='concept_query'`、`score=null`

- [X] T020 [US3] 在三层构建模块实现**功能层归集**：入选函数写入 `FocusCapability`（`kind='function'`、`opType=null`、`objectNames` 为其全部关联概念、`source='auto'`）；取数行为以 `kind='behavior'`、`source='concept_query'`、`score=null` 写入并按其概念归入对象；同一 `(ontologyId, name, kind)` 只保留一条 — 文件 `agent-backend/src/domain/intent-focus/layers.ts`
- [X] T021 [P] [US3] 扩展三层结构单测：断言函数过阈值而行为未过时函数仍入选、一函数多对象时在各对象下各出现一次且同领域不重复、取数行为 `score` 为 `null` 且 `source` 为 `concept_query`、非本体领域不含任何功能条目 — 文件 `agent-backend/tests/unit/intent-focus-layers.spec.ts`
- [X] T022 [P] [US3] 扩展聚焦编排单测：断言功能聚焦结果贯通到功能集合、行为与函数阈值各自独立判定、既有 `CapabilitySelection` 产出与既有留档 `behaviors[]` / `functions[]` 映射不变 — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`

---

## Phase 6：用户故事 4（P1）— 意图澄清（轮内挂起）

**目标**：领域命中本体技能但**行为与函数同时未命中**时，在**本轮内挂起**一次澄清，由用户点选本轮真正想要的聚焦点；
用户的选择**绕过阈值**并入直接命中；跳过 / 超时 / 中断一律按「只有领域层」继续，**不中断本轮**。

**独立测试标准**（对应 `spec.md` 用户故事 4）：
- 触发判据严格为「本体领域 ≥ 1 且对象集合为空且功能集合为空」；无候选 / 判分失败 / 聚焦关闭 / 走既有跳过路径时**零发起**
- 候选取自**已判分**条目：行为全局 top5 + 函数全局 top5，总数 ≤ 10，得分降序、同分保持判分原序
- 候选主展示文本为本体条目的中文标题，未写标题时以英文标识名兜底，**不出现空标题**
- 提交 / 跳过 / 超时 / 中断四结局齐备；重复提交幂等（返回首次结果，**不二次并入**）
- 挂起期间用户停留时长**不计入**聚焦预算（`deadline += pausedMs`）
- 澄清请求与用户选择不进历史、不上聊天区消息流
- 既有 `interaction_request` 事件、`POST /interaction` 端点、`pending_interaction` 字段**逐字节不变**

- [X] T023 [P] [US4] 创建意图聚焦侧澄清候选模块：实现 `buildClarificationOptions`（把已判分的行为 / 函数条目压平为通用 `ClarificationOption`：`id` 按 `b:` / `f:` + `ontologyId::name` 生成、`label` 取中文标题（未写标题时以英文标识名兜底）、`description` 取英文标识名、`group` 取所属本体名、`tags` 承载类别 / 读写 / 所属对象、`score` 取判分得分）与 `clarificationNeeded`（本体领域 ≥ 1 且行为集合与函数集合同时为空）；候选按得分降序、同分保持判分原序，行为取全局前 5、函数取全局前 5，总数 ≤ 10，得分缺失条目不进候选；**展示层只用 `label`**，`description` / `group` / `tags` / `score` 仅供排序、留档与排障，MUST NOT 进入界面（FR-018 / SC-010 / SC-012） — 文件 `agent-backend/src/domain/intent-focus/clarification.ts`
- [X] T024 [P] [US4] 补候选构造单测：8 个行为候选 + 9 个函数候选 → 恰好 10 条（行为 5 + 函数 5）且按得分降序；同分保持判分原序；得分缺失条目不进候选；`label` 为中文标题、本体未写标题时以英文标识名兜底且无空标题；`tags` 含类别（写行为 / 读行为 / 函数）与所属对象、`group` 为所属本体名、`description` 为英文标识名（**数据层字段仍齐备**，供留档与排障）；候选 `id` 前缀正确且一次澄清内唯一；`clarificationNeeded` 在「本体领域 ≥ 1 且**行为集合与函数集合同时为空**」时为真（FR-014 的等价表述）、仅非本体领域时为假、无候选时为假 — 文件 `agent-backend/tests/unit/intent-focus-clarification.spec.ts`
- [X] T025 [P] [US4] 在挂起闸门上挂澄清负载：`InteractionRequestInput` / `InteractionRequestPayload` 各增**一个可选** `clarification` 字段与可选 `title`（澄清弹窗标题由编排层传入固定文案「请问你想聚焦哪方面信息（可多选）」）；`snapshot()` 改为**只返回工具类**挂起，新增 `clarificationSnapshot()` 只返回澄清类挂起；`settle` / `expire` / `drain` / 并发上限语义不动；`clarification` 恒缺省时行为与现状**逐字节一致** — 文件 `agent-backend/src/domain/interaction-gate.ts`
- [X] T026 [P] [US4] 扩展挂起闸门单测：澄清挂起的创建 / 提交落定 / 拒绝（跳过）/ 超时 / drain 五条路径齐备；`snapshot()` 不再返回澄清挂起、`clarificationSnapshot()` 不返回工具挂起；澄清负载恒缺省时既有快照与落定结果**逐条不变** — 文件 `agent-backend/tests/unit/interaction-gate.spec.ts`
- [X] T027 [P] [US4] 新增第 5 条 SSE 事件类型 `intent_clarification_request`（负载为澄清专用 wire 形状：`clarification_id` / `title` / `options` / `min_select` / `allow_skip` / `timeout_seconds`）；既有事件类型不动 — 文件 `agent-backend/src/domain/run-events.ts`
- [X] T028 [US4] 在运行实现层按挂起负载分流事件：`gate.onCreated` 依 `payload.clarification` 是否存在分流为 `interaction_request` 或 `intent_clarification_request`，澄清负载逐字段映射为 snake_case wire 形状；工具确认事件的负载与字段**一字不变** — 文件 `agent-backend/src/domain/run-impl.ts`
- [X] T029 [US4] 在运行管理器新增澄清落定通道：`resolveClarification(threadId, clarificationId, action, selected)`（`submit` / `reject` 两态）与 `pendingClarificationOf(threadId)`；与 `resolveInteraction` **并列**、不复用其工具参数 schema 校验路径；澄清选择以 `{ selected }` 载荷落定，落定通道幂等（重复提交返回首次结果、不二次并入） — 文件 `agent-backend/src/domain/run-manager.ts`
- [X] T030 [P] [US4] 补运行管理器澄清单测：提交合法选择 → 落定成功；重复提交 → 幂等（返回首次结果，聚焦结果不二次并入）；跳过 → 按「无用户选择」落定；非法选择 → 返回校验错误且**挂起保持可重提**；挂起不存在 → 未找到；挂起已超时 → 已超时 — 文件 `agent-backend/tests/unit/run-manager-clarification.spec.ts`
- [X] T031 [US4] 新增澄清提交端点 `POST /api/threads/:id/clarification`：strict 请求体（`clarification_id` / `action` / `selected`，未知字段直接拒）、独立错误码（`CLARIFICATION_INVALID` / `CLARIFICATION_NOT_FOUND` / `CLARIFICATION_EXPIRED`）；既有 `/interaction` 端点与校验逻辑**零改动** — 文件 `agent-backend/src/routes/chat.ts`
- [X] T032 [P] [US4] 补澄清端点集成测试（8 场景）：提交合法选择 → `202 settled`；重复提交 → `202 already-resolved`；空选择 → `400 CLARIFICATION_INVALID` 且挂起保持；含未知候选 id → `400`；跳过 → `202` 且本轮按「只有领域层」继续；挂起已超时 → `409`；id 不存在 → `404`；请求体含未知字段 → `400 VALIDATION_FAILED` — 文件 `agent-backend/tests/integration/chat-clarification.spec.ts`
- [X] T033 [US4] 线程详情新增 `pending_clarification`（澄清挂起快照：`clarification_id` / `title` / `options` / `min_select` / `allow_skip` / `timeout_seconds` / `remaining_seconds`，无挂起时为 `null`）；既有 `pending_interaction` 的语义与字段**不变** — 文件 `agent-backend/src/routes/threads.ts`
- [X] T034 [P] [US4] 新建澄清阶段编排模块：实现「发起挂起 → 等待落定 → 选择并入 → 计时暂停」四步（`deadline += pausedMs`，用户停留时长不计入聚焦预算）；不依赖 `run-manager` 与 HTTP 层（挂起闸门以参数注入）；并入时用户选择**绕过阈值**、来源标记为 `clarified`；任一环节异常 → 降级为「不澄清、按只有领域层继续」，不中断本轮 — 文件 `agent-backend/src/domain/intent-focus/clarification-orchestrator.ts`
- [X] T035 [P] [US4] 补澄清编排单测：满足判据时发起一次挂起且候选非空；无候选时不发起；提交选择后条目并入三层结果且 `source='clarified'`、绕过阈值；跳过 / 超时 / drain 一律按「只有领域层」继续；挂起期间推进时钟超过聚焦预算 → 澄清仍正常落定、本轮**未**被判聚焦超时；挂起异常 → 降级不抛 — 文件 `agent-backend/tests/unit/intent-focus-clarification-orchestrator.spec.ts`
- [X] T036 [US4] 在聚焦编排中接入澄清阶段：阶段链改为「领域 → 行为 → 功能 → **澄清** → 三层构建 → 发散 → 铸提示 → 落档」；`deadline` 由 `const` 改 `let` 并在澄清前后按 `deadline += pausedMs` 暂停 / 恢复计时；澄清选中的条目并入三层结果并补全其关联对象；既有早退分支（聚焦关闭 / 跳过 / 无配置 / 无技能 / 全批失败 / 低于阈值）的返回与落档**逐条不变**；**本文件 MUST ≤ 500 行**（T009 已抽出本体索引装配）；阶段链与计时暂停以 `demo/clarification-flow.html` 的第 3 / 6 / 7 步为参考 — 文件 `agent-backend/src/domain/intent-focus/runner.ts`
- [X] T037 [P] [US4] 扩展聚焦编排单测：领域命中本体且**行为与函数同时未命中** → 恰好发起一次澄清；无候选 → 零发起；提交选择 → 该条目出现在三层结果且 `source='clarified'`、关联对象同步进入对象集合；跳过 / 超时 → 只有领域层且不中断；**判定模型调用次数与改造前一致（KFR-002）** — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`
- [X] T038 [US4] 留档扩展两个**可选顶层字段**：`layers`（三层快照：`domains` / `objects` / `capabilities`）与 `clarification`（`triggered` / `outcome` / `candidate_count` / `candidates` / `selected` / `wait_ms`）；既有 `behaviors[]` / `functions[]` / `concepts[]` / `tool_tip_behaviors[]` 的映射**一字不改**；新字段缺省即不写该键，旧 JSONL 行读回天然兼容 — 文件 `agent-backend/src/domain/intent-focus/record.ts`、`agent-backend/src/domain/intent-focus/store.ts`
- [X] T039 [P] [US4] 扩展留档单测：`layers` 三层快照与 `clarification` 六字段逐条落盘正确（跳过 / 超时 / 中断时 `selected` 为空数组、`outcome` 分别为 `skipped` / `expired` / `aborted`）；未触发澄清时 `triggered=false` 或该键缺席；既有字段与改造前同构；并断言新增的 `layers` / `clarification` 字段**不被提示词拼装链路读回**（留档只写不读，FR-039） — 文件 `agent-backend/tests/unit/intent-focus-record.spec.ts`、`agent-backend/tests/unit/intent-focus-store.spec.ts`
- [X] T040 [US4] 在既有日志通道输出澄清六态结构化事件 `intent_focus.clarification.*`（发起 / 选择 / 跳过 / 超时 / 中断 / 失败），每条携带 `req_id`、线程 id、数字人 id 与结局；失败**MUST NOT 静默吞掉**；MUST NOT 新增日志框架或新依赖；并在澄清路径单测中断言事件名与字段齐备（桩 logger） — 文件 `agent-backend/src/logging.ts`、`agent-backend/tests/unit/intent-focus-clarification-logging.spec.ts`
- [X] T041 [P] [US4] 新建澄清 wire 类型文件：定义 `ClarificationOption` / `IntentClarificationRequestData` / `IntentClarificationSnapshot` / `ClarificationSubmitRequest` / `ClarificationSubmitResponse`（**snake_case 逐字段手写**，仓库无自动转换器）；其中 `ClarificationOption` **只声明 `id` + `label`**（展示只用中文标题，其余候选元信息后端仍下发但不声明、不渲染）；澄清类型**MUST NOT** 定义在 `frontend/src/api/types.ts` — 文件 `frontend/src/api/clarification-types.ts`
- [X] T042 [P] [US4] 让 `frontend/src/api/types.ts` 回到 500 行以内：把其中既有 interaction 四件套（`InteractionRequestData` / `InteractionSnapshot` / `InteractionSubmitRequest` / `InteractionSubmitResponse`）迁至 `frontend/src/api/interaction-types.ts` 并以 `export type` 重导出（既有导入方**零改动**），同时给 `ThreadDetail` 增 `pending_clarification: IntentClarificationSnapshot | null`；本文件行数 MUST ≤ 500（当前 502），澄清类型**MUST NOT** 在其中定义 — 文件 `frontend/src/api/types.ts`、`frontend/src/api/interaction-types.ts`
- [X] T043 [P] [US4] 新建澄清提交客户端：`createClarificationApi(client).submitClarification(body)`；错误处置按契约：`CLARIFICATION_INVALID` → **保留弹窗**并回传 `message`（不得清空已选）、`CLARIFICATION_NOT_FOUND` / `CLARIFICATION_EXPIRED` / `VALIDATION_FAILED` → 清 pending 并提示；MUST NOT 复用 `api/threads.ts` 的既有方法 — 文件 `frontend/src/api/clarification.ts`
- [X] T044 [P] [US4] 补澄清提交客户端单测：提交成功（`settled`）→ 返回结果；重复提交（`already-resolved`）→ 幂等返回；`400 CLARIFICATION_INVALID` → 抛出可识别错误且**保留已选**；`404` / `409` → 抛出可识别错误并清 pending — 文件 `frontend/src/api/clarification.spec.ts`
- [X] T045 [P] [US4] 在流式事件解码器新增澄清事件分支：`decodeStreamEvent` 解析 `intent_clarification_request`；结构非法（缺 `clarification_id` / `options` 非数组等）→ **整条丢弃返回 `null`**，不产生半截弹窗；既有事件分支**一字不改** — 文件 `frontend/src/api/messages.ts`
- [X] T046 [P] [US4] 扩展流式事件解码单测：澄清事件解析出完整字段；缺字段 / 类型非法 → 返回 `null`；既有事件（`interaction_request` 等）解析结果**逐条不变** — 文件 `frontend/src/api/messages.spec.ts`
- [X] T047 [P] [US4] 新建澄清状态闸门：持有 `pendingClarification` ref，提供 `submitClarification(selected)` / `skipClarification()` / `restoreClarification(snapshot)` 与剩余秒数倒计时；「至少选一项」的**判定规则只有一份**（与后端 `validateClarificationSelection` 同源口径），前端只做按钮禁用与提示文案，不另立规则 — 文件 `frontend/src/composables/useClarificationGate.ts`
- [X] T048 [P] [US4] 补澄清状态闸门单测：挂起 → 提交 → 清 pending；跳过 → 清 pending；断连恢复回填快照；未选时提交按钮禁用且给出原因；倒计时归零 → 视为跳过；`400` 错误时**保留已选** — 文件 `frontend/src/composables/useClarificationGate.spec.ts`
- [X] T049 [P] [US4] 在流式会话中接入澄清：新增 `pendingClarification`（与 `pendingInteraction` **两个独立 ref**，两类弹窗互斥）；收到澄清事件即挂起；`reset` / 终局（`done` / `error`）/ 网络错误 / `stop` 均清空；心跳判定中**有澄清挂起时不判 stalled**；澄清分支 MUST 委托 `useClarificationGate`，本文件行数 MUST ≤ 500（当前 471） — 文件 `frontend/src/composables/useChatStream.ts`
- [X] T050 [P] [US4] 扩展流式会话单测：收到澄清事件 → 出现挂起；提交 / 跳过后挂起清除；`stop` / `reset` / 终局 → 挂起清除；挂起期间不判 stalled — 文件 `frontend/src/composables/useChatStream.clarification.spec.ts`
- [X] T051 [P] [US4] 在线程状态中回填澄清挂起：`refresh()` 时把线程详情的 `pending_clarification` 回填到澄清闸门（断连 / 刷新页面后仍能看到未决澄清）；既有 `pending_interaction` 回填**不动** — 文件 `frontend/src/composables/useThreads.ts`
- [X] T052 [P] [US4] 扩展线程状态单测：详情含 `pending_clarification` → 回填；为 `null` → 保持空；既有 `pending_interaction` 回填行为不变 — 文件 `frontend/src/composables/useThreads.spec.ts`
- [X] T053 [P] [US4] 在会话编排层注入澄清提交依赖：`useAppSession` 把 `submitClarification` 注入到聊天面板链路；既有注入项**不动** — 文件 `frontend/src/composables/useAppSession.ts`
- [X] T054 [P] [US4] 新建澄清弹窗组件：基于 `BaseDialog`（原生 `<dialog>`）+ 原生 `<input type="checkbox">` + 整行 `<label>`；**候选行只渲染中文标题一条文本**（复选框 + `label`），MUST NOT 渲染英文标识名、类别 / 读写标签、所属对象、所属本体与得分（FR-018 / SC-010 / SC-012）；标题使用固定文案「请问你想聚焦哪方面信息（可多选）」；展示**剩余时间倒计时**（逐秒更新，归零即按跳过收尾并关闭弹窗）；校验错误位 `role="alert"`；倒计时带 `aria-live="polite"`；`Esc` 触发**跳过**且**不丢弃已选**；「确认」在未选时禁用并给出原因，「跳过」始终可用；视觉与交互以 `specs/031-intent-focus-layered/demo/clarification-dialog.html` 为参考实现（弹窗形态），
链路时序以 `demo/clarification-flow.html` 为参考（挂起 → SSE → 提交 → 并入 → 留档） — 文件 `frontend/src/components/chat/IntentClarifyDialog.vue`
- [X] T055 [P] [US4] 补澄清弹窗单测：**断言候选行只含中文标题**（DOM 文本不含英文标识名、类别 / 读写标签、所属对象、所属本体与分数 / 百分比）；断言标题文案为「请问你想聚焦哪方面信息（可多选）」；断言倒计时数值逐秒递减、归零触发跳过；多选与取消；未选时确认按钮禁用且有原因提示；「跳过」可用且触发 `reject`；`Esc` 触发跳过且**已选不丢**；错误位带 `role="alert"`；倒计时带 `aria-live="polite"`；灰度（去色）后标题与勾选状态信息不丢失 — 文件 `frontend/src/components/chat/IntentClarifyDialog.spec.ts`
- [X] T056 [P] [US4] 把聊天区的 Esc 中断瀑布抽为独立 composable：既有优先级顺序（原生 `<dialog>` 让路 → `@` 面板 / 会话搜索 → 流式中断 → 不拦）**逐条不变** — 文件 `frontend/src/composables/useChatEscape.ts`
- [X] T057 [P] [US4] 补 Esc 中断 composable 单测：有打开的 `<dialog>` 时不中断；面板 / 搜索打开时不中断；流式中触发中断；空闲时不拦 — 文件 `frontend/src/composables/useChatEscape.spec.ts`
- [X] T058 [US4] 挂载澄清弹窗并把本文件收敛到 ≤ 500 行：① 挂载 `IntentClarifyDialog`（`v-if="pendingClarification"`）并注入提交 / 跳过回调（弹窗内部逻辑**MUST NOT** 写进本文件）；② 把 `<style scoped>` 外置为 `frontend/src/components/chat/chat-panel.css`（以 `<style scoped src="./chat-panel.css">` 引入，样式**逐条不变**）；③ 挂载后本文件行数 MUST ≤ 500（当前 568） — 文件 `frontend/src/components/chat/ChatPanel.vue`、`frontend/src/components/chat/chat-panel.css`

---

## Phase 7：用户故事 5（P2）— 三层表示落到系统提示词与任务规划提示词

**目标**：直接命中部分以「领域 → 对象 → 功能」三层结构呈现；系统提示词与任务规划提示词**取同一份**三层结果，层级顺序与条目逐一对应。

**独立测试标准**（对应 `spec.md` 用户故事 5）：
- 系统提示词的「直接命中」部分 100% 为三层结构，不再出现「关键行为 / 关键功能」两段并列形态
- 任务规划提示词的「直接命中」部分与系统提示词**层级顺序与条目逐一对应**
- 上下游发散结果仍以独立图路径段呈现，**不混入**对象层与功能层
- 提示超长时按既有裁剪优先级裁剪，`truncated` 正确，直接命中段不被整体丢弃

- [X] T059 [US5] 系统提示词的「直接命中」部分改用三层结构铸造：领域 → 对象 → 功能三段渲染，图路径段仍独立成段；既有 `domain/plan/prompt.ts` 的 `renderFocus(focusPrompt)` **零改动**（消费同一份字符串，两处不另铸） — 文件 `agent-backend/src/domain/intent-focus/prompt.ts`、`agent-backend/src/domain/intent-focus/runner.ts`
- [X] T060 [US5] 扩展任务规划提示词单测：断言规划提示词的「直接命中」段与 `composeFocusPrompt` 的三层文本**层级顺序与条目逐一对应**（同一份来源） — 文件 `agent-backend/tests/unit/plan-prompt.spec.ts`
- [X] T061 [P] [US5] 扩展三层结构单测：断言三层表示**只含直接命中**内容——上下游发散的概念 / 行为 / 图路径**不进入** `layers.objects` / `layers.capabilities`（FR-033） — 文件 `agent-backend/tests/unit/intent-focus-layers.spec.ts`
- [X] T062 [P] [US5] 扩展提示词渲染单测：断言提示超长时按「路径行 → 取数行为行 → 函数条目 → 直接命中行为行」顺序裁剪、`truncated` 标志正确，且**不整体丢弃**直接命中段（FR-035） — 文件 `agent-backend/tests/unit/intent-focus-prompt.spec.ts`

---

## Phase 8：用户故事 6（P3）— 既有能力不受影响 + 门禁与阈值登记

**目标**：分层与澄清都是「加法」；既有聚焦、发散、卡片、留档、规划、跳过判据与改写口径**逐条不变**，并完成覆盖率阈值登记与性能实测。

**独立测试标准**（对应 `spec.md` 用户故事 6）：
- 既有聚焦 / 发散 / 卡片 / 留档 / 规划相关测试**全绿**（SC-006）
- 卡片候选仍只来自「直接命中行为 + 下游发散行为」，函数与取数行为不进卡片（FR-040）
- 输入改写口径不变：改写文本仅作聚焦素材（FR-044）
- 规划资格为纯规则判定，澄清选中的聚焦点计入资格（FR-041）
- 意图聚焦关闭时零调用、零新增字段、零弹窗（FR-043 / SC-009）
- 新增后端域模块与新增前端 composable 的单列覆盖率阈值**已登记**且达标
- 系统侧聚焦耗时增量 ≤ 20%（SC-007），挂起时长不计入

- [X] T063 [US6] 既有能力回归（SC-006）：跑通聚焦 / 发散 / 卡片 / 留档 / 规划相关的既有测试并逐条记录全绿；任一红灯 MUST 先定位为本特性引入再改，不得直接改既有断言迁就实现 — 文件 `agent-backend/tests/unit/`、`agent-backend/tests/integration/`、`frontend/src/`
- [X] T064 [P] [US6] 下一步动作卡片回归：断言卡片候选仍只来自「直接命中行为 + 下游发散行为」，函数与取数行为**不进入**卡片（FR-040） — 文件 `agent-backend/tests/unit/next-actions.spec.ts`
- [X] T065 [P] [US6] 输入改写口径回归（FR-044）：断言改写文本仅作聚焦素材，不进历史 / 系统提示词用户可见段 / 流式事件 / 卡片 / 记忆（027 契约 C-1 ~ C-5） — 文件 `agent-backend/tests/unit/intent-focus-rewrite.spec.ts`、`agent-backend/tests/integration/chat-rewrite.spec.ts`
- [X] T066 [US6] 规划资格回归（FR-041）：断言规划资格为纯规则判定（本体领域 ≥ 1 且直接命中的功能条目 ≥ 1），澄清中用户选中的聚焦点计入资格；仅非本体领域时不可规划 — 文件 `agent-backend/tests/unit/plan-gate.spec.ts`
- [X] T067 [US6] 意图聚焦关闭时零调用回归（FR-043 / SC-009）：断言无判定模型调用、无新增留档字段、无澄清事件 — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`
- [X] T068 [US6] 覆盖率阈值登记（宪章 L88-89）：在 `agent-backend/vitest.config.ts` 为 5 个新增后端域模块（`domain/clarification.ts` / `intent-focus/layers.ts` / `intent-focus/clarification.ts` / `intent-focus/ontology-index.ts` / `intent-focus/clarification-orchestrator.ts`）登记 per-file `80/80/80/80`；在 `frontend/vite.config.ts` 为 `src/composables/useClarificationGate.ts` 登记 `80/80/80/80`；全局地板**只许上调不许下调** — 文件 `agent-backend/vitest.config.ts`、`frontend/vite.config.ts`
- [X] T069 [US6] **新增端点计时验证**（宪章原则五「新增或变更的端点 MUST 做计时验证」）：对 `POST /api/threads/:id/clarification` 测量 P95 响应时间（测量口径：同一线程连续提交 ≥ 30 次、取 P95、覆盖「提交成功 / 重复提交（幂等）/ 非法选择（400）」三条分支），MUST ≤ 500ms；口径与结果记入「实施状态」段 — 文件 `agent-backend/src/routes/chat.ts`
- [X] T070 [US6] **核对 FR-045 的跨侧边界**：确认本特性**未新增**任何数字人粒度开关（`intentFocusYamlSchema` 仍为 `.strict()` 且无新键），且 `admin-backend` / `admin-frontend` 两侧**零改动**（diff 为空）；结论记入「实施状态」段 — 文件 `specs/031-intent-focus-layered/tasks.md`
- [X] T071 [US6] 性能实测（SC-007）：同输入基线对比**系统侧**聚焦耗时增量 ≤ 20%（记录测量口径：采样次数、P95、是否含澄清挂起时长）；超时收尾后 1 秒内恢复执行；结果记入「实施状态」段 — 文件 `specs/031-intent-focus-layered/tasks.md`
- [X] T072 [US6] 两端门禁全绿：`agent-backend` 跑 `npm run gate`，`frontend` 跑 `npm run lint && npm run typecheck && npm run test:coverage && npm run build`；覆盖率不低于登记阈值；结果与耗时记入「实施状态」段 — 文件 `specs/031-intent-focus-layered/tasks.md`

---

## Phase 9：收尾（规格回写与一致性复核）

**目标**：实现口径回写规格与契约，逐条复核宪章约束，留下可追溯的实测数据。

**独立测试标准**：
- `spec.md` / `plan.md` / `data-model.md` / `contracts/` / `quickstart.md` 与实现**逐条一致**，无漂移
- 本特性实际改动到的前端模块**均有**对应 spec（宪章待办第 1 项）
- 改动过的文件只保留「为什么」注释；全部改动 / 新增文件 ≤ 500 行
- 「实施状态」段填满实测数据

- [X] T073 规格回写：实现口径与 `spec.md` 逐条对齐；若有口径变化 MUST 回写 `spec.md` 并在「修订记录」追加版本与日期（宪章原则一）；SC / FR / KFR 数量变化 MUST 明示 — 文件 `specs/031-intent-focus-layered/spec.md`
- [X] T074 契约与数据模型回写：SSE 事件 / 端点 / 线程详情字段 / 留档字段与 `contracts/`、`data-model.md` 逐条一致；发现漂移 MUST 在本阶段修平 — 文件 `specs/031-intent-focus-layered/contracts/`、`specs/031-intent-focus-layered/data-model.md`
- [X] T075 存量补测结论落地（宪章待办第 1 项）：核对本特性**实际改动到**的前端模块（`api/messages.ts` / `api/types.ts` / `api/clarification.ts` / `api/clarification-types.ts` / `api/interaction-types.ts` / `composables/useChatStream.ts` / `composables/useThreads.ts` / `composables/useAppSession.ts` / `composables/useClarificationGate.ts`）是否均有对应 spec，缺口 MUST 在本阶段补齐；MUST NOT 借本特性发起回溯性补齐专项 — 文件 `frontend/src/api/`、`frontend/src/composables/`
- [X] T076 注释极简复核（宪章 v2.3.0）：本次改动过的文件只保留「代码无法表达的为什么」注释，删除复述代码 / 流水账 / 设计宣讲的旧注释 — 文件 `agent-backend/src/`、`frontend/src/`
- [X] T077 行数与单一来源复核：本次改动 / 新增的全部文件 MUST ≤ 500 行（逐个实测记录）；三层归属映射只在 `layers.ts` 实现一次，渲染层不读本体、不重算归属（KFR-001） — 文件 `specs/031-intent-focus-layered/tasks.md`
- [X] T078 实施状态记录：把基线门禁结果、各阶段验收结论、覆盖率实测、性能实测、端点 P95、行数实测写入本文件末尾「实施状态」段 — 文件 `specs/031-intent-focus-layered/tasks.md`
- [X] T079 收尾复核补救：澄清选中的**函数**此前不触发取数行为补全（与 FR-022「等同直接命中」不一致）——修 `mergeClarified` 复用 `resolveConceptQueries` 补出其关联对象的读行为（`source='concept_query'`、`score=null`、对已在场行为去重），顺带把对象登记与取数行为映射抽成共用辅助消除重复实现；回写 `spec.md` FR-022 与 v1.1 修订记录；补后端单测 3 例 — 文件 `agent-backend/src/domain/intent-focus/layers.ts`、`agent-backend/src/domain/intent-focus/concept-queries.ts`、`specs/031-intent-focus-layered/spec.md`

---

## 需求覆盖映射（spec.md → 任务）

> 任务正文以**口径**描述为主（避免重复规格原文），本表给出「每条需求由哪些任务承载」的对照，
> 用于实施阶段的反向核验：**表中任一行不得为空**。

| 规格条目 | 承载任务 |
|---|---|
| FR-001 ~ FR-005（三层计算顺序 / 领域层 / 非本体边界） | T007、T008、T011、T012、T013、T014 |
| FR-006 ~ FR-013（行为 / 功能 / 对象层与阈值独立性） | T017、T018、T019、T020、T021、T022 |
| FR-014 ~ FR-016（澄清触发判据 / 轮内挂起 / 候选来源） | T023、T024、T034、T035、T036 |
| FR-017（候选排序与上限 ≤ 10） | T023、T024 |
| FR-018（候选条目只呈现中文标题） | T023、T024、T041、T054、T055 |
| FR-019 ~ FR-022（多选 / 跳过 / 绕过阈值并入） | T034、T035、T036、T037、T043、T047、T048 |
| FR-023 ~ FR-024（挂起时限 / 中断收尾） | T025、T026、T034、T035 |
| FR-025（澄清不进历史、不上聊天区） | T032、T063、T065 |
| FR-026 ~ FR-027（无候选不发起 / 跟随既有开关与跳过路径） | T023、T024、T035、T063、T067 |
| FR-028 ~ FR-036（三层表示与两处提示词、裁剪优先级） | T011、T015、T016、T059、T060、T061、T062 |
| FR-037 ~ FR-039（留档 `layers` / `clarification` / 只写不读） | T038、T039 |
| FR-040 ~ FR-044（卡片 / 规划资格 / 跳过判据 / 关闭零调用 / 改写口径） | T063、T064、T065、T066、T067、T075 |
| FR-045（不新增独立开关 + 管理平台两侧零改动） | T070 |
| FR-046 ~ FR-048（挂起不计入预算 / 恢复后剩余预算一致 / 独立计时） | T034、T035、T036、T037、T071 |
| KFR-001（三层唯一载体、归属映射唯一实现） | T007、T016、T077 |
| KFR-002（不增加判定模型调用轮次） | T013、T037 |
| KFR-003（挂起有界：时限 + 并发上限） | T025、T026、T034、T035 |
| KFR-004（澄清提交幂等） | T029、T030、T032、T043、T044 |
| KFR-005（留档 + `src/logging.ts` 六态事件） | T038、T039、T040 |
| KFR-006（不引入新第三方依赖） | T068、T072（两端 `package.json` 依赖清单零变化） |
| KFR-007（暂停计时 → 恢复计时的实现约束） | T034、T035、T036 |
| SC-001 ~ SC-012（可度量成功标准） | 各 Phase 的「独立测试标准」+ T063（SC-006）、T071（SC-007）、T072（整体门禁）、T055（SC-008 / SC-010 / **SC-012**）、T067（SC-009） |
| 宪章 L127-128（新增端点 MUST 做计时验证并记录口径与结果） | T069 |

---

## 依赖图

**阶段级**：Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5 → Phase 6 → Phase 7 → Phase 8 → Phase 9

**任务级关键边**：

```text
T003（记录 runner.ts 行数基线 731）──→ T009（拆分 → ≤ 500 行）──→ T036（接入澄清）──→ T037

T004/T005（澄清通用负载 + 校验）──→ T023/T024（候选构造）
                                ├──→ T029/T030（提交终验）
                                └──→ T034/T035（澄清编排）

T006/T007/T008（三层类型 + 领域归集）──→ T011/T012/T013（编排）
                                     ├──→ T017/T018（对象层）
                                     └──→ T020/T021（功能层）

T011（阶段链三层）──→ T015/T016（渲染器改造）──→ T059 ──→ T060/T061/T062

T023/T024（候选构造）──→ T034/T035 ──→ T036 ──→ T037
T025/T026（挂起可选负载）──→ T028/T029 ──→ T031/T032/T033
T036/T037 ──→ T038/T039（留档 layers / clarification）
            └──→ T040（澄清六态日志埋点）

T041/T042（前端类型）──→ T043/T044（提交客户端）
T045/T046（事件解析）──→ T047/T048（澄清闸门）──→ T049/T050（流式接入）
T047/T048 ──→ T051/T052（断连回填）
T049/T050 + T054/T055（弹窗）──→ T058（ChatPanel 挂载 + 收敛 ≤ 500）

T058 ──→ T063 ~ T072（回归 / 阈值登记 / 端点计时 / 性能 / 门禁）──→ T073 ~ T078（回写与复核）
```

## 并行要点

- 同一 `[P]` 标记内、且**不触碰同一文件**的任务可并行；
- **同文件冲突（必须顺序执行）**：
  - `tests/unit/intent-focus-layers.spec.ts` ← T008 → T014 → T018 → T021 → T061
  - `tests/unit/intent-focus-runner.spec.ts` ← T013 → T019 → T022 → T037 → T067
  - `tests/unit/intent-focus-prompt.spec.ts` ← T016 → T062
  - `frontend/src/api/types.ts` ← 仅 T042
  - `frontend/src/components/chat/ChatPanel.vue` ← 仅 T058
  - `agent-backend/src/domain/intent-focus/runner.ts` ← T009 → T011/T012 → T036 → T059
- **可跨侧并行**：Phase 6 的后端段（T023~T040）与前端段（T041~T057）无共享文件，可同时推进；
- 每个 `[P]` 组内建议单线程串行提交，避免同文件合并冲突。

## 并行执行示例

```text
并行组 1（Phase 2）  : T004 、 T006
并行组 2（Phase 3）  : T010 、 T014 、 T016      （依赖 T009 / T011 / T015 的产出）
并行组 3（Phase 6 后端）: T024 、 T026 、 T030 、 T032 、 T035 、 T037 、 T039 、 T040
并行组 4（Phase 6 前端）: T041 、 T042 、 T043 、 T044 、 T045 、 T046 、 T047 、 T048  （与并行组 3 同时）
并行组 5（Phase 8）  : T064 、 T065 、 T066 、 T068
```

## 实施策略

1. **逐 Phase 推进**：每个 Phase 结束跑一次门禁（后端 `npm run gate`；前端 `lint + typecheck + test:coverage + build`），红灯不出 Phase；
2. **每 Phase 结束 MUST 可编译、可测试**：Phase 2 刻意不触碰任何调用点（原 T009 的渲染器改造已迁入 Phase 3），确保中途不存在「改了一半」的断链；
3. **澄清链路先做后端**：后端可独立验收（挂起 / 提交 / 跳过 / 超时 / 中断 + 端点集成测试），再做前端；
4. **文档回写集中在 Phase 9**：避免实现过程中反复改规格（宪章原则一要求变更回写，但口径稳定期由 Phase 9 统一对齐并留修订记录）；
5. **超限文件就地收敛**：`runner.ts`（731 → ≤ 500）在 Phase 3 收敛，`types.ts`（502）与 `ChatPanel.vue`（568）在其被改动的 Phase 6 一并收敛，不留「改完仍超限」。

## 任务统计

| 项 | 数 |
|---|---|
| **总任务数** | **79**（T001~T079） |
| 阶段数 | 9 |
| Phase 1（Setup） | 3（T001~T003） |
| Phase 2（Foundational） | 5（T004~T008） |
| Phase 3（US1 领域聚焦） | 8（T009~T016） |
| Phase 4（US2 行为聚焦与对象层） | 3（T017~T019） |
| Phase 5（US3 功能聚焦与功能层） | 3（T020~T022） |
| Phase 6（US4 意图澄清） | 36（T023~T058） |
| Phase 7（US5 三层表示落到两处提示词） | 4（T059~T062） |
| Phase 8（US6 既有能力 + 门禁） | 10（T063~T072） |
| Phase 9（收尾回写与复核） | 7（T073~T079） |
| 其中测试类任务 | 33（后端单测 18 / 集成 2 / 前端 spec 7 / 回归 6） |
| 涉及规格条目 | FR-001 ~ FR-048、KFR-001 ~ KFR-007、SC-001 ~ SC-012 全部有任务承载（逐条对照见上文「需求覆盖映射」表） |

## 实施状态

> 实现阶段逐项填写；空缺即视为该 Phase 未完成。

| 项 | 期望 | 实测 | 结论 |
|---|---|---|---|
| 后端基线门禁（T001） | `npm run gate` 退出码 0 | 退出码 0；typecheck + lint + coverage + build 全过；**159 files / 2023 tests passed**（21.5s）；coverage 阈值全达标 | ✅ |
| 前端基线门禁（T001） | `lint + typecheck + test:coverage + build` 全绿 | lint **0 errors / 5 存量 warnings**（`z-gantt-table/index.vue`、`datapage/task-result.vue` 的 `vue/v-on-event-hyphenation`，与本特性无关）；typecheck 通过；**133 files / 1531 tests passed**（38.0s）；coverage 达标；build 成功（2.0s） | ✅ |
| 本体样例 skill 路径（T002） | 本体非空且 `intent_focus: true` | `agent-backend/.opt-agent/users/admin/agents/生产调度测试/`：`SOUL.md` 含 `intent_focus: true` + `intent_focus_depth: 1`；`skills/raw-material-inventory/SKILL.md` 头部 `metadata.ontology_id='1'` / `ontology_name='原材料采购和库存'`；`ontology/生产调度/原材料采购和库存/ontology.yaml` 含 `concepts[]`（6 个，各带 `title`）+ `behaviors[]` + `functions[]` | ✅ |
| `runner.ts` 行数（T003 → T009） | 731 → ≤ 500 | 基线 **731 行**（总行口径；非空行 688）。其余基线：`intent-focus/types.ts` 206、`frontend/src/api/types.ts` 502、`frontend/src/components/chat/ChatPanel.vue` 568、`frontend/src/composables/useChatStream.ts` 471 | ✅ 收敛到 **499 行**（抽出 `run-outcomes.ts` 与 `expansion-stage.ts`；后者承接 expansion + focusPaths 与「澄清选中参与发散」的起点计算） |
| `frontend/src/api/types.ts` 行数（T042） | ≤ 500 | 基线 502，超出 2 行 | ✅ **416 行**（wire 类型下沉到 `clarification-types.ts` / `interaction-types.ts`） |
| `frontend/src/components/chat/ChatPanel.vue` 行数（T058） | ≤ 500 | 基线 568 | ✅ **452 行**（澄清弹窗独立成 `IntentClarifyDialog.vue` + `chat-panel.css`） |
| `frontend/src/composables/useChatStream.ts` 行数（T049） | ≤ 500 | 基线 471；功能做完后 **507 行**（超 7 行） | ✅ **481 行**（静默心跳抽成 `useChatHeartbeat.ts`，附同名同目录 spec 6 用例） |
| 新增后端模块单列阈值（T068） | 5 个模块 80/80/80/80 达标 | 语句/分支/函数/行 | ✅ `domain/clarification.ts` 100/100/100/100；`intent-focus/clarification.ts` 100/93.33/100/100；`layers.ts` 96.39/82.71/100/100；`ontology-index.ts` 100/100/100/100；`clarification-orchestrator.ts` 100/100/100/100（另 `expansion-stage.ts` 100/90/100/100、`clarification-logging.ts` 100/100/100/100） |
| 新增前端 composable 单列阈值（T068） | `useClarificationGate.ts` 80/80/80/80 达标 | 阈值生效且 `test:coverage` 退出码 0 | ✅ 与 `api/clarification.ts` 两条 per-file 阈值均未触发 ERROR；全量 85.49/81.11/82.4/86.82 |
| 系统侧聚焦耗时增量（T071） | ≤ 20%（记录口径与 P95） | 成对交错采样 30 轮（最终门禁那次）：基线中位 **5.91ms** / 含澄清中位 **6.11ms** / 增量中位 **-0.07ms（-1.1%）**；P95 基线 11.37ms / 含澄清 15.52ms（并发噪声，仅报告）。前一次门禁 6.11ms / 6.45ms / +0.05ms（0.9%）；空载单独运行 0.3% | ✅ 三次测量均在噪声区间内，远低于 20%；不含用户停留时长（挂起时长另计） |
| 新增端点 P95（T069） | ≤ 500ms（记录测量口径与三条分支） | `app.inject` + `performance.now()`，30 次样本：成功 **15.78ms** / 幂等 **5.90ms** / 非法 **14.45ms**；**P95 14.45ms**（前一次门禁 11.74ms） | ✅ ≤ 500ms（余量 30 倍以上） |
| admin 两侧零改动（T070） | `admin-backend` / `admin-frontend` diff 为空 | `git status` 无 admin 条目；`intentFocusYamlSchema` 仍 `.strict()`、`config.ts` 无 diff | ✅ 未新增数字人粒度开关 |
| 澄清挂起时长不计入预算（T035 / T037） | 挂起超时预算仍正常落定 | `runner` 用 `deadline += pausedMs` 补偿；单测覆盖「挂起 1.2s 后仍在预算内落定」与「挂起耗尽时限 → 正常降级」 | ✅ |
| 两端最终门禁（T072） | 全绿 | 后端 `npm run gate`：**168 files / 2147 tests passed**（T079 后复跑），coverage 88.18/81.48/89.76/89.79，build 通过；前端 `lint + typecheck + test:coverage + build`：lint **0 errors / 5 存量 warnings**（`z-gantt-table/index.vue`、`datapage/task-result.vue`），typecheck 0，**141 files / 1596 tests passed**（40.79s），coverage 85.49/81.11/82.4/86.82，build 1.76s | ✅ |

### Phase 1 基线备注（2026-12-01）

**两端基线门禁各发现一处存量红灯，均已归零（与本特性无关，但会挡住 T001 / T072）：**

1. **后端 `tests/unit/plan-prompt.spec.ts:106` 红灯**：断言要求系统提示词含
   「不要规划为多次查询后自行汇总」，而实现 `src/domain/plan/prompt.ts:25` 写的是
   「不要自行计算汇总」。经 `git log -p` 核查，断言与实现**在同一次提交（`395b4f9 优化意图模型`）内引入**，
   即该用例从未绿过，属**基线既存漂移**而非本特性引入。
   **处置（按宪章「不得直接改既有断言迁就实现」）**：改实现侧——把断言指向的更具体失败模式
   补进提示词，文案变为「……不要规划为多次查询后自行汇总，也不要自行计算汇总。」，
   **既有断言一字未改**，且原约束被保留。改后 `plan-prompt.spec.ts` 15 passed。
2. **前端 `src/composables/usePreview.ts` 覆盖率红灯**：per-file 阈值 80/80/80/80，
   实际 branches **79.68%** < 80%（缺口为 `openFile` 的 `download` / `unsupported` 分支块）。
   **处置**：按「阈值地板只许上调不许下调」，**下调阈值不予采纳**；改为在
   `frontend/src/composables/usePreview.spec.ts` 补 2 个用例（`.zip` 与无扩展名文件 →
   只给下载入口、不预检不取正文），branches 升至 **81.25%**，其余指标不变。

**留档样本基线（T003 记录的既有留档字段值）**：
样本文件 `agent-backend/.opt-agent/users/admin/user-data/生产调度测试/threads/8669cf9e-5b3b-4753-9ca1-2f9ce0bc6726/intent-focus.jsonl`（最后一行，`at=2026-11-30T08:02:12.028Z`）：

- `behaviors[]`：5 条，形如 `{ name, title, ontology_id, ontology_name, score, source: 'direct', hop: 0, via_concept, from_concept }`
  （例：`QueryPurchaseRecords` / 「查询原材料采购单信息」/ score 0.9138 / `via_concept=PurchaseRecord`）；
- `functions[]`：**空数组**；
- `concepts[]`：6 条，含 5 条 `source='direct'` 与 1 条 `source='upstream'`（`CustomerOrder`，`hop=1`，`via_concept=PurchaseRecord`）；
- `tool_tip_behaviors[]`：与 `behaviors[]` 同构（本样本中 5 条完全一致）。

改造后这四个键的**取值口径与结构 MUST 逐条不变**，新增的 `layers` / `clarification` 为**可选顶层键**、
缺省即不写，旧 JSONL 行读回天然兼容。`

### Phase 8 备注（2026-12-01）

1. **T063 既有能力回归**：两端全量套件绿（后端 168 files / 2141 tests、前端 141 files / 1596 tests）。既有断言共三处变动，均属规格演进或基线红灯修复，非迁就实现：① `chat-intent-focus.spec.ts` 的提示词形态断言由「关键行为」+「· 创建采购单 B1」改为「· 写行为：创建采购单 B1」——T016 明确要求三层渲染且「不再出现关键行为 / 关键功能」；② 027 输入重写快照新增可选顶层键 `layers`（`vitest -u`，+14 行，FR-038 要求）；③ `plan-prompt.spec.ts` 的基线红灯改**实现侧**补全失败模式，断言一字未动。
2. **T064 卡片回归**：`buildFocusToolTips` 从 `runner.ts` 抽到 `next-actions.ts` 后，`tests/unit/next-actions.spec.ts` 新增 3 个用例锁定口径——候选 = 判定命中行为（判定序）+ 下游发散行为（下游序）；函数与取数行为不进卡片；空输入返回空数组。
3. **T065 改写口径回归**：`tests/integration/chat-rewrite.spec.ts` 新增 1 个用例，断言改写文本不进 SSE 事件、会话历史（摘要与记忆的来源）、`systemExtra` 聚焦段（与留档 `prompt` 同源）、卡片通道（`tool_tip_behaviors`），只在留档 `rewrite_query` 可查（027 契约 C-1 ~ C-5）。「不进哪些通道」只能在集成层观测，故落在集成文件；`tests/unit/intent-focus-rewrite.spec.ts` 保持 027 原有分工（只断言「改写被采用」的口径），未新增。
4. **T068 阈值登记**：见「实施状态」表面板两行；纯类型文件（`runner.types.ts` / `clarification-types.ts` / `interaction-types.ts`）按宪章原则三豁免、不设单列阈值。
5. **T069 端点计时**：`tests/integration/chat-clarification-latency.spec.ts`，30 次样本覆盖成功 / 幂等 / 非法三条分支；两次门禁分别测得 P95 **11.74ms** 与 **14.45ms**，均 ≤ 500ms。
6. **T070 跨侧边界**：`admin-backend` / `admin-frontend` 零改动，未新增数字人粒度开关（澄清粒度仍为全局 + 聚焦总开关）。
7. **T071 性能口径调整（重要）**：初版用「先测 30 次基线、再测 30 次含澄清」比较 P95，全量套件 168 并发 worker 下曾观测到 6.78ms vs 27.83ms 的假退化（后一段恰逢负载高峰）。改为**成对交错采样**——每轮紧邻测「基线 → 含澄清」，负载漂移对两者等价，取**差值中位数**与基线中位数之比；P95 仍打印但**只作报告不作判据**（注释里写明原因）。三次测量：空载单独运行 0.3%、两次全量并发门禁 0.9% 与 -1.1%，均远低于 SC-007 的 20%，可判定「澄清阶段没有可测出的系统侧增量」。
8. **T072 门禁**：见「实施状态」末行。后端 `npm run gate`；前端 `npm run lint && npm run typecheck && npm run test:coverage && npm run build`。

### Phase 9 备注（2026-12-01）

1. **T073 规格回写**：`spec.md` 状态从「草稿」改为「已实现」，新增口径决策 **D12**——澄清选中的条目等同直接命中（FR-022），因此参与**发散起点**（FR-034）与规划资格（FR-041），但**卡片候选来源不变**（FR-040 仍只认判定命中的行为 + 下游）；FR 48 / KFR 7 / SC 12 数量未变。
2. **T074 契约与数据模型对齐**：逐条核对 SSE 第 5 条事件、`POST /api/threads/:id/clarification`（202 / 400 / 404 / 409 / 幂等 202）、线程详情 `pending_clarification`、留档 `layers` / `clarification`。**修平四处漂移**：
   - 留档 `clarification.candidates[]` 原实现只留 `{ id, label }`，与 `data-model.md §3.2` 及「数据层信息（类别 / 本体 / 对象 / 得分）MUST 保留在留档」不符 → 扩成 9 字段（`id` / `kind` / `name` / `title` / `op_type` / `ontology_id` / `ontology_name` / `object_names[]` / `score`），由 `selectOfferedCandidates()` 从**实际下发**的候选映射，`candidate_count` 恒等于 `candidates.length`；
   - `ClarificationOption.tags` 原实现为 `['写行为', 'PurchaseRecord']`，契约 §1.1 要求 `['写行为', '对象：PurchaseRecord']` → 按契约补前缀（前端不消费 `tags`，无联动）；
   - 端点 strict 语义：契约原写「`additionalProperties: false`」，实现是 handler 显式拒绝未知字段——Fastify 默认 `removeAdditional` 会把多余字段静默删掉，schema strict 形同虚设；契约与 `data-model.md` 均改为「strict 语义」并注明缘由，对外行为（400 VALIDATION_FAILED）不变；
   - 可空性：`wait_ms` 恒为数字、无结局时 `outcome` 记 `aborted`（原文档写 `number | null` / `... | null`）→ 文档按实现改口径。
3. **T075 存量补测结论**：`plan.md`「存量补测结论」表已更新为**前端 10 个模块**（既有 5 + 新建 5）。`useChatHeartbeat.ts` 是实施期为把 `useChatStream.ts` 压回 500 行而抽出的，按同一规则随本特性交付同名同目录 spec；本特性未改动的模块维持 0%，不发起回溯性专项。
4. **T076 注释极简**：新增模块的注释只解释「为什么」——计时暂停（`deadline += pausedMs`）、候选压平（top5 + top5）、事件分流（第 5 条 SSE 事件）、发散起点（澄清选中参与）；无复述代码、无设计宣讲。`expansion-stage.ts` / `useChatHeartbeat.ts` 的模块头只写存在理由（500 行上限 / 独立定时器）。
5. **T077 行数与单一来源**：改动 / 新增**源文件**逐个实测 ≤ 500（见「实施状态」）；存量测试文件本已超 500 行，属宪章「治理不追溯存量代码」范围，不拆分。单一来源复核通过：`clarificationCandidateId` / `kindTag` 只在 `src/domain/clarification.ts`；`mergeClarified` 只在 `layers.ts`；`runExpansionStage` / `expansionStartBehaviors`（v1.2 由 `clarifiedDirectBehaviors` 扩展而来）只在 `expansion-stage.ts`（`runner.ts` 已不 import `expandNeighborhood` / `buildFocusPaths`）；`buildFocusToolTips` 只在 `next-actions.ts`；静默心跳只在 `useChatHeartbeat.ts`。
6. **T078 实施状态**：表格已填满。028 遗留的两处非本特性问题记录在案：027 快照按下述原因更新；`tests/integration/produced.spec.ts` 曾在全量并发下超时一次（5000ms），单独复跑 37 tests 全绿，判定存量并发偶发。
7. **T079 收尾补救（澄清函数的取数行为补全）**：复核时发现 `conceptQueries` 只在澄清之前按**判定命中的函数**算一次，`mergeClarified` 只并入 `capabilities` / `objects`——于是「澄清选中等同直接命中」对**函数**不成立（判定命中的函数会补出关联对象的读行为，澄清选中的不会）。修法：
   - `resolveConceptQueries` 的入参由 `FunctionDecision[]` 放宽为 `ConceptQuerySource[]`（只需 `ontologyId / ontologyName / relatedConcepts`），判定命中与澄清选中共用一份逻辑；
   - `mergeClarified` 增加第 5 个参数 `ontologies`，对选中函数补出取数行为（`source: 'concept_query'`、`score: null`），并以「本轮已在场的行为集合」去重；
   - 顺带消除重复实现：对象登记抽成 `makeObjectAdder`、取数行为映射抽成 `conceptQueryCapability`，`buildFocusLayers` 与 `mergeClarified` 共用（KFR-001 的「唯一实现」要求）。
   测试：`intent-focus-layers.spec.ts` +2（选中函数补读行为；已在场不重复补）、`intent-focus-runner.spec.ts` +1（端到端：选中函数 → `layers.capabilities` 出现 `concept_query` 且提示词含该读行为行）。**未动发散起点**（取数行为仍不是起点，FR-034「既有规则不变」）、**未动卡片**（FR-040）、**未动前端**（`concept_query` 不进 wire，前端零改动）。规格侧回写 FR-022 与 v1.1 修订记录。
8. **T080 取数行为纳入发散起点（2026-12-01，用户口径，接替 T079 的「未动发散起点」）**：用户要求把 `concept_query` 也作为上下游起点。修法：
   - `expansion-stage.ts` 新增 `expansionStartBehaviors`（判定命中 + 取数行为 + 澄清选中三类起点合口），内部 `behaviorStarts(layers, source)` 按来源纳入（无关联对象的行为不入选，避免空概念告警）；`DirectBehavior.score` 放宽为 `number | null`（取数行为无判分）。`runner.ts` 由此压回 489 行（≤ 500）；
   - `runner.ts` 的 `directBehaviors` = 判定命中行为 + 取数行为 + 澄清选中行为（单点调用）；
   - `ontology-index.ts` 的 `directConceptEntries` 把取数行为关联概念一并记作 `direct`（与起点语义一致，与行为命中概念去重）。
   测试：`intent-focus-runner.spec.ts` +2（阶数 1：只命中函数 → 取数行为成起点、对象 `direct`、上游发散出 `RawMaterial` 与其行为；阶数 0：取数行为只作三层条目不发散）、`intent-focus-ontology-index.spec.ts` +2（取数行为概念记作 `direct`；与行为命中概念重复只登一次）。**未动卡片**（FR-040 仍为「判定命中的行为 + 下游发散行为」）、**未动前端**（`concept_query` 不进 wire）。规格侧回写 FR-034、术语表「上下游发散」、新增 D13 与 v1.2 修订记录。
