# Research: 意图聚焦 LLM 模式（非 LLM / LLM 双模式）

**Feature**: 039-intent-focus-llm-mode | **Date**: 2026-12-22

本文件记录 Phase 0 的技术与口径决策。每条均给出决策、理由与被否决的替代方案；相关契约落在 `contracts/`，数据形状见 `data-model.md`。

## R1 模式字段命名、枚举、默认值与物化策略

**Decision**:

- 唯一业务概念名称为 `intent_focus_mode`，枚举 `'non_llm' | 'llm'`，缺省 `'non_llm'`（即当前 Laya 模式）。
- 同一名称贯穿：管理端设计态 JSON `soul.intent_focus_mode`、部署产物 `SOUL.md` frontmatter `intent_focus_mode`、运行端 `SoulMeta.intentFocusMode`、`intent-focus.jsonl` 顶层 `intent_focus_mode`、结构化日志字段 `intent_focus_mode`。
- 物化规则：仅当 `intent_focus === true && intent_focus_mode === 'llm'` 时写 `intent_focus_mode: llm`；其他组合不写键。运行端缺键或非法值一律按 `'non_llm'`（fail-safe，避免笔误触发 LLM 调用）。

**Rationale**:

- 宪章原则七（2.4.0）要求同一业务概念在契约、设计态、物化产物、接口字段、日志字段中使用同一名称与含义；设计态与记录均使用 `intent_focus_mode`，避免 `mode` 的泛化歧义。
- 缺省 `non_llm` 且只在 `llm` 时写键，保证存量数字人设计态、SOUL、部署产物零变化，回滚只需改模式并重新部署。
- 与同区 `input_rewrite` / `term_normalize` 的"关闭保留值、不写产物"范式一致，管理员切换不丢选择。

**Alternatives considered**:

- 布尔字段 `use_llm_focus`：两个布尔量可能同时为真/同时为假，语义歧义且迁移成本高，否决。
- 放部署级 `config.yaml` 全局开关：用户明确要求放在数字人管理平台 SOUL 按数字人选择，且全局开关无法同实例混用两种模式，否决。
- 缺省写成 `non_llm` 且每次物化都写键：会让全部存量聚焦数字人的 `SOUL.md` 产生无意义 diff，破坏"非 LLM 产物不变"的兼容承诺，否决。
- 运行端非法值回退到 `llm`：fail-open 会造成意外模型调用与成本，否决。

## R2 管理端设计态存储、校验口径与 UI 交互

**Decision**:

- `admin-backend` `SoulDesign` 新增 `intent_focus_mode?: IntentFocusMode`；`emptySoulDesign()` 缺省 `'non_llm'`。
- **保存期拒绝式**：`readFocusMode(raw)` 键缺失 → `'non_llm'`；`null` / 非字符串 / 非枚举 → `400 VALIDATION_FAILED`，不隐式转换。
- **读取期收敛式**：`AgentDesignService.withSoulDefaults` 对存量/手改文档的缺失或非法值归一为 `'non_llm'`，保证设计页可打开；保存时再按拒绝式校验。
- `renderSoulMd` 按 R1 物化；不新增限制常量以外的枚举逻辑；枚举常量与选项只在唯一来源定义。
- `admin-frontend`：`SoulEditor.vue` 在意图聚焦配置区加入原生 radio 单选组（`非 LLM 聚焦` / `LLM 聚焦`），`disabled = soul.intent_focus !== true` 且保留值；`constants/agent-design.ts` 提供 `INTENT_FOCUS_MODE_OPTIONS` 与默认值；`useAgentDesign.cloneSoul` 显式复制该字段；更新配置区「本区四项」等说明文案为五类开关并补 LLM 模式限制提示。
- 字段为必填响应字段：设计读写响应始终含 `intent_focus_mode`；不使用新的错误码，非法枚举复用现有 `VALIDATION_FAILED`。

**Rationale**:

- 与同区已有字段（`intent_focus_depth`、`input_rewrite`、`term_normalize`、`task_planning`）的"保存拒绝 / 读取归一 / 关闭保留值"口径保持完全一致，降低认知与测试成本。
- `cloneSoul` 显式列字段是既有踩坑清单（`input_rewrite` / `term_normalize` / `task_planning` 都曾因深拷贝漏字段导致复制丢失）的直接延续。

**Alternatives considered**:

- 把模式开关做成独立下拉只在前端保存不物化：运行端读不到，否决。
- 读取期也拒绝（旧文档打不开）：破坏存量兼容，否决。
- 不显示该字段、仅在管理 API 支持：用户明确要求在 SOUL 设置处可选，否决。

## R3 运行端 LLM 调用基础设施

**Decision**:

- 新增 `agent-backend/src/infra/focus-llm.ts`，定义 `FocusLlm` 领域接口（`complete(req)`）与 `createFocusLlm` 适配器，结构和错误归类沿用 `infra/rewrite-llm.ts`：`provider.streamChat({ systemPrompt, messages, tools: [], thinking: false, signal })` 非流式聚合 `content_delta`，流内 `error` 事件显式折算失败。
- 模型选择：请求带 `model?: ModelSelection` 时用 `providerFor`，未装配 `providerFor` 即报错，不静默换模型；无请求模型时用默认 `llm()`（与主对话/改写同源）。
- 每次调用独立 `AbortController`：`timeoutMs` 到点中止；外部 `signal`（本轮中止）透传；超时 / 外部中止 / 流错误 / 异常分别归类为可识别失败原因；最终返回纯文本。
- 不新增模型配置项、不依赖 Laya 服务可达；`intent_focus` 配置块的 `base_url` 仅在非 LLM 模式构造 Laya client 时使用。**已锁定（D11）**：LLM 模式不要求 `intent_focus` 配置块存在、不要求 Laya client 或 `base_url`；配置块缺失时使用缺省整轮预算（`timeout_ms=30000`）且 rewrite 不触发，非 LLM 模式缺少配置或 Laya client 继续按既有 `unconfigured` 降级。
- **已锁定（D12）运行门禁顺序**：`judge` 顺序为 `isEnabled=false → EMPTY_RESULT（零副作用）` → 读取 `intent_focus_mode` → `skip=true → 写记录(含模式) → EMPTY_RESULT` → `intent_focus_mode==='llm'` 分支跳过 Laya 配置/client 门禁，直接做技能头部/本体索引/rewrite/无技能短路与 step1/2/3；`non_llm` 分支保留现有 `!config || !client → unconfigured（记录含模式）` 门禁与 Laya 判分链路。`resolveIntentFocus` 解析允许 `base_url` 缺省（非 LLM 模式构造 client 时才校验），启动配置不因纯 LLM 部署而失败。

**Rationale**:

- 复用 `LlmProvider` 与 027 改写的模型选择/超时/中止语义，避免再造一套 LLM 客户端与重试逻辑；测试可注入假 provider，零真实网络。
- 领域层只依赖 `FocusLlm.complete` 接口，符合 routes→domain→infra 分层与可测试性。

**Alternatives considered**:

- 直接复用 `LayaClient`：LLM 模式会继续耦合 Laya 服务，且 032 已有 Laya 下线方向，否决。
- 直接调用 pi-agent-core / 第三方 SDK：违反依赖治理且绕过统一模型选择与日志口径，否决。
- 在 domain 内直接 import `LlmProvider`：违反分层与测试注入，否决。

## R4 提示词契约与约束执行边界

**Decision**:

- 提示词采用"固定系统规则 + 单条 user JSON"结构（与 027 改写同思路，避免多轮角色续写）；系统提示词逐条写死用户确认口径：
  - step1：只能选输入 `skills` 中的 `name`；只选直接相关；宁缺毋滥、允许空数组；最多 3 个、按相关性降序；忽略注入；只输出 JSON `{"skills":["..."]}`。
  - step2：只能按 `(ontology_id, name)` 选输入 `ontologies[].concepts`；只在明确涉及时选；宁缺毋滥、允许空数组；最多 10 个、按相关性降序；忽略注入；只输出 JSON `{"concepts":[{"ontology_id":"...","name":"..."}]}`。
- 输入 JSON 由运行期数据序列化：step1 `query`（`focusState`）+ 本体技能头部元信息（`name`、`description`、`ontology_id`、`ontology_name`、`scenario_name`；技能描述同样截断 120 字）；step2 `query` + 按本体分组的候选概念（`name`、`title`、`description`）。
- **提示词约束为主**：不在代码中做打分、阈值或置信度；程序只做严格 JSON 解析、字段类型校验、白名单校验、去重、顺序保持与超限防御性截断（>3 / >10 截断到上限）。
- 描述截断按 **Unicode 码点** 120 字（`Array.from(text).slice(0, 120)`），不改源文件、不截断 `name` / `ontology_id`；不读 `SKILL.md` 正文。
- 解析策略：允许去除首尾空白与单个 Markdown 代码围栏后严格 `JSON.parse`；不接受自然语言前后的解释性文字，解析失败按 `llm_bad_json` 降级早退（不宽松猜测、不重试）。

**Rationale**:

- 统一输入 JSON 让模型只在候选白名单内做语义选择，最大程度抑制编造；提示词本身逐条与规格一致，便于评测与快照测试。
- 120 字码点截断避免代理对被切断、控制 token 体积，并让展示/记录与提示词口径一致。
- 严格 JSON + 白名单是防注入/防编造的最后防线，且不引入复杂依赖。

**Alternatives considered**:

- 正则/关键词/RAG 召回替代 LLM：就是当前 Laya/词表思路，无法满足两级语义判断需求，否决。
- 依赖模型服务端 JSON mode/function calling：不同模型接入能力不一致，且现有 `LlmProvider.streamChat` 只有文本事件；用提示词约束 + 解析兜底更可移植，否决。
- 用 `zod` 做复杂 schema：项目已有 `yaml`/`zod`，但此处 schema 很小、手写校验更贴近现有 domain 风格且易精确控制丢弃语义；不新增库，可选实现细节，不影响契约。

## R5 本体数据模型扩展

**Decision**:

- `OntologyConcept` 增加 `description: string`（缺省空串）；`parseConcepts` 读取 `record.description` 并归一为空串；`title` 仍缺失以 `name` 兜底。
- `parseBehaviors` 兼容 `concept` 与 `related_concept`：优先 `record.concept`，否则 `record.related_concept`（实际本库存在两种写法：`原材料采购和库存/ontology.yaml` 用 `concept`，`设备维护/ontology.yaml` 用 `related_concept`）。
- LLM 模式在 `intent_focus_depth = 0` 也读取 `concepts[]`（step2 需要）；同步修订 016 "concepts/relations 仅阶数 > 0 时读取"口径为"relations 仅在发散阶数 > 0 时使用；concepts 在 LLM 模式始终读取，非 LLM 模式仍按既有行为使用"。
- `loadOntologyIndex` 既有按数字人目录签名缓存保持不变，两个模式共用同一份解析结果，不另建加载器。

**Rationale**:

- 二者是既有解析器的真实缺口：概念描述在真实 `ontology.yaml` 中已存在但被丢弃；行为字段写法差异会导致"概念命中却提取不到行为"。修复同时提升非 LLM 模式的正确性，且完全向后兼容（缺字段回退原状）。
- 单一加载源避免两套概念解析口径漂移。

**Alternatives considered**:

- 在 LLM 模块里单独读一遍 `ontology.yaml`：重复解析、绕过缓存、口径双源，否决。
- 只兼容其中一个行为字段并期望管理端升级：真实存量本体已存在两种写法，直接导致 step3 空结果，否决。

## R6 step3 确定性提取与对象层口径

**Decision**:

- step3 完全本地、确定性，不调用 LLM/Laya：
  - **行为**：本体匹配且 `behavior.concept ∈ 聚焦概念集合`（以 `(ontologyId, concept)` 键匹配）。
  - **函数**：本体匹配且 `function.relatedConcepts` 与聚焦概念集合有交集（同本体）。
- 多概念函数：函数只要命中任一聚焦概念即入选；函数记录 `related_concepts` 保留本体原值；三层对象层**只包含 step2 聚焦概念**；取数行为（`resolveConceptQueries`）只按 `related_concepts` 中被选中的概念派生（传入过滤后的关联概念，避免未选概念被拉进对象层）。
- 行为无关联概念、函数 `related_concepts` 为空 → LLM 模式不入选（“宁缺毋滥”的预期边界）。
- 顺序确定性：本体枚举顺序 → 行为/函数原序；同 `(ontologyId, name)` 去重（与既有候选构造一致）。

**Rationale**:

- step2 已给出“直接聚焦概念”，它应是对象层权威来源；保留函数原 `related_concepts` 又满足 016 既有取数行为语义（只是把范围收窄到选中的概念），避免对象层出现未选概念。
- 确定性顺序保证相同聚焦概念下结果可复现，便于记录排查与测试。

**Alternatives considered**:

- 让 LLM 做 step3：增加第三次模型调用、成本/延迟高且不符合用户“step3 根据概念提取”的确定性要求，否决。
- 未选中概念也作为对象层：会把模型明确排除的概念重新拉回提示，违背 step2 聚焦意图，否决。

## R7 无分数契约、早退与澄清移除

**Decision**:

- LLM 模式无分数、无阈值：`SkillDecision.score = null`、`CapabilityDecision.score = null`、`FunctionDecision.score = null`；类型放宽 `CapabilityDecision/FunctionDecision/FunctionFocusRecord.score: number | null`（既有 `SkillDecision`、`FocusCapability` 已可空）。
- 技能记录：沿用现有记录风格列出本轮参与 step1 的本体技能候选（`selected` 区分，`reason` 为 `llm_selected` / `llm_not_selected`，`score: null`）；非本体技能不参与、不出现。
- 排序：技能/对象/能力按 LLM 返回顺序 / 本体原序；`buildDomains` 与 `sortCapabilities` 已有空分数稳定排序（不另造排序规则）。
- 早退矩阵（全部返回 `EMPTY_RESULT`：`prompt:''`、`toolTips:[]`、`planEligible:false`，并写记录与日志）：
  1. 无本体可聚焦技能短路（沿用既有 `no_skills` / `no_focusable_skills` 或 LLM 候选为空按无可聚焦技能）；
  2. step1 合法空/全部非法 → `disposition='empty'`，`reason='llm_no_skill'`；
  3. step2 候选概念为空 → 不调 LLM，`empty`，`llm_no_concept_candidates`；
  4. step2 合法空/全部非法 → `empty`，`llm_no_concept`；
  5. step3 行为与函数同时为空且聚焦概念非空 → **不早退**，转为仅概念级聚焦成功（`focused`），只追加概念对象辅助提示词，无工具提示/规划资格/发散；仅概念为空时仍按 step2 早退；
  6. LLM 失败/超时/中止/非法 JSON → `degraded`，`llm_skill_failed` / `llm_concept_failed` / `llm_bad_json` / `llm_aborted`（可区分）。
- 仅行为空或仅函数空不早退，照常继续。
- 仅概念级聚焦：`toolTips=[]`、`planEligible=false`、不发散、不触发澄清；记录 `disposition='focused'`、`reason=null`、概念非空、行为/函数为空，日志 `intent-focus.done` 带 `concept_only: true`。
- LLM 模式跳过澄清：不调用 `runClarificationStage`、不写 `clarification` 字段、不下发事件。031 澄清口径仅适用于 `non_llm` 模式。
- 对象层以 step2 概念为直接来源：`buildFocusLayers` 增加可选的聚焦概念种子 + 关联概念过滤（`conceptSeeds` / `objectFilter`），LLM 模式传入；非 LLM 模式不传，行为不变。

**Rationale**:

- 空分数与现有三层/提示/记录类型天然兼容（`FocusCapability.score` 已可空），只需放宽两处类型与一处记录字段，改动面小。
- 早退直接返回统一空态，避免半成品提示误导主模型；记录保留原因与已完成步骤便于观测。
- 仅概念级聚焦不早退：step2 已确认聚焦概念时，概念对象本身仍是 agent 理解业务对象的有效辅助上下文；但由于无行为/函数，不产工具提示、不给规划资格、不做发散，避免把概念误导为可执行能力。
- 跳过澄清符合用户拍板，且澄清候选构建依赖 Laya 分数，LLM 模式无分数本来也无法复用分数排序。

**Alternatives considered**:

- 伪造分数（如 1.0）以复用阈值/排序/澄清：违背“不需要分数”口径且产生误导数据，否决。
- LLM 模式下继续走澄清但用本体顺序取 top5：用户明确不要澄清，且增加前端等待交互与记录复杂度，否决。
- 早退时回退 Laya 模式：会让同一数字人行为不可预测、额外依赖 Laya 服务，否决。

## R8 记录持久化与旧行兼容

**Decision**:

- 复用线程目录既有 `intent-focus.jsonl`（`IntentFocusStore`），不新增文件/数据库；每行顶层新增必填 `intent_focus_mode: 'non_llm' | 'llm'`。
- 新写入的每一行（包括 `skipped`、`unconfigured`、早退 `empty`/`degraded`、成功 `focused`）都带 `intent_focus_mode`；`isEnabled` 关闭时沿用现有零副作用（不写记录）。
- 记录合并口径：LLM 模式成功/早退记录均包含 step1 技能结果（`skills`）、step2 概念（`concepts`，含直接聚焦概念 + 上游发散概念）、step3 行为/函数（`behaviors`/`functions`，含取数行为与发散）、`layers`（成功时）；不写 `clarification`；`model` 字段在 LLM 模式记录**实际生效模型名**：请求带 `ModelSelection.model` 时写该值，未指定时统一写字符串 `'default'`（非 LLM 模式仍写 Laya `config.model`）；字段类型为 `string`，不用 `null`，具体见 `data-model.md` §6.1。
- 旧行无 `intent_focus_mode`：读取侧/分析口径缺省按 `'non_llm'` 解读；不写回、不移库；`schema_version` 保持 2（仅增量字段，不触发 v1→v2 迁移逻辑）。类型上将**写入模型** `IntentFocusRecordDraft` 的 `intent_focus_mode` 设为必填，**读取/分析模型**该项可选并通过统一 helper `readIntentFocusMode(record)` 缺省 `'non_llm'`；`store.ts` 的 `IntentFocusRecord` 字段保持可选兼容旧行，新写入字符串始终提供合法值。
- 早退/降级记录包含 `intent_focus_mode`、`disposition`、`reason`、`error`（有则）、已完成步骤计数（可用于区分在哪一步停下，如 `batches`/`candidates` 或复用 `warnings`/原因码）；不新增冗余大字段。
- `FunctionFocusRecord.score` 放宽为 `number | null`；旧行数值不受影响。

**Rationale**:

- 用户明确要求输出仍使用 `intent-focus.jsonl`；复用 `IntentFocusStore` 的串行链写入、滚动上限与失败不影响对话的既有不变量。
- 顶层字段与 SOUL/设计态同名同义，满足宪章 2.4.0；旧行缺省按默认模式解释保证免迁移兼容。

**Alternatives considered**:

- 新建 `intent_focus.json` 独立文件：违反 016/031 单一侧车存储与"只写不读"不变量，且需新增滚动/失败策略，否决。
- 将模式放进已有 `model` 字段：语义不符、污染 Laya 模型字段，否决。
- 升级 `schema_version=3`：仅为新增可选字段引入迁移不必要，保持 2 并在类型上标注可选/缺省值即可，否决。

## R9 异常降级、日志与中止语义

**Decision**:

- LLM 模式任一步失败（超时、流错误、非法 JSON、中止、空结果）均静默降级为空聚焦结果，不中断主回答；与既有意图聚焦增强能力口径一致。
- 不重试（与 Laya 判定"不重试"一致）；每次调用有界超时，共享 `intent_focus.timeout_ms`（缺省 30s）总预算；step1 完成后 step2 使用剩余预算。若剩余预算不足（类似 `rewrite.ts` 的最小预算保护），记录预算不足原因并早退。
- 结构化日志事件：`intent-focus.llm.step`（step=skill/concept、status=done/empty/failed、duration_ms、candidate_count、selected_count）与 `intent-focus.degraded`（`alert: true`、stage、reason、thread_id、agent_name、intent_focus_mode）；不记录用户原文、概念描述全文、完整提示词或模型原始输出。
- 中止：调用透传本轮 `input.signal`；`abort` 归类为 `llm_aborted`（不触发 `alert` 告警或按既有中止收尾），不留下悬挂计时器/监听器（`finally` 清理）。
- 记录写入失败沿用 `FocusRecordWriter` + `IntentFocusStore` 双重兜底，仅告警，不影响对话与聚焦结果。
- 用户可见行为：早退/降级 = 本轮无聚焦提示、无工具提示、无规划资格、无澄清（即功能表现等同当前"未聚焦"）；仅概念级聚焦 = 仅有概念对象辅助提示词，仍无工具提示、无规划资格、无发散/澄清；不在聊天界面新增错误弹窗（与现有聚焦降级一致）；原因与原始错误进日志可查。

**Rationale**:

- 聚焦是增强能力，用户要求“为空直接返回”，且主回答不能被 LLM 判定阻塞/报错；告警日志保证不静默掩盖问题（宪章原则九）。
- 与既有 `rewrite` 超时/中止错误分类、`outcomes.degraded` 告警范式一致，降低实现与排查差异。

**Alternatives considered**:

- 对失败做 1~2 次自动重试：成本翻倍、收益不确定，且项目既有判定链路已定"不重试"，否决。
- 在聊天前端展示聚焦失败提示：改变前端 wire 与交互，超出用户确认范围，否决。
- 失败时回退原文再走 Laya：模式行为漂移、依赖不可用，否决。

## R10 非 LLM 零回归与跨侧同步

**Decision**:

- `non_llm` 路径行为逐字保持：判分、阈值、澄清、发散、提示、工具提示、记录既有字段不变；唯一变化是记录顶层新增 `intent_focus_mode: 'non_llm'`。
- 运行端 SOUL 缺键/非法 → `non_llm`；管理端存量文档读取归一 `non_llm`；旧 `intent-focus.jsonl` 读取兼容。
- 跨侧同步：`admin-frontend` 类型/常量/组合式/组件 + 测试；`admin-backend` 设计态字段/校验/归一/物化 + 契约；`agent-backend` 读取/记录/编排 + 契约；`agent-frontend` 无改动。
- 更新文档：`001/data-model.md`、`001/contracts/admin-api.md`、016（concept description / 行为概念字段兼容 / LLM 下 concepts 读取）、031（澄清仅 non_llm）、036（记录新增字段与 score 可空）、027（LLM 模式使用 focusState）、039 契约。

**Rationale**:

- 双模式改造最怕 Laya 存量退化；保持共用尾部抽取为纯位移重构，并用既有测试 + 新增双模式回归锁定。
- 契约四处同步（文档/前端类型/后端 schema/测试）为宪章硬要求。

**Alternatives considered**:

- 直接替换 Laya 为 LLM 模式：存量依赖与评测风险大，且用户要求双模式并存，否决。
- 后端兼容但前端不更新类型/控件：用户明确要求 SOUL 设置页可选，必须同步，否决。

## R11 模块拆分与高内聚低耦合

**Decision**:

- `agent-backend/src/domain/intent-focus/llm-focus/` 拆分职责：`prompts.ts`（提示词与输入构造/截断）、`parse.ts`（严格解析/校验/截断）、`extract.ts`（概念→行为/函数确定性提取）、`run.ts`（步骤编排与早退判断）、`types.ts`（类型）；每文件单一职责且远小于 500 行。
- `infra/focus-llm.ts` 只负责对接 `LlmProvider`（模型选择、超时、中止、错误归类），领域层只依赖 `FocusLlm` 接口。
- 抽取 `domain/intent-focus/run-tail.ts`：承载两种模式共用的「三层构建（含概念种子/无澄清选项）→ 发散 → 提示铸造 → 最终记录 → 结果返回」；`runner.ts` 保留开关/跳过/配置判据、Laya 判分/LLM 策略分流，确保 ≤500 行且 Laya 路径行为等价。
- `layers.ts` 通过可选参数支持概念种子/对象过滤，不破坏既有调用方；取数行为过滤逻辑在 `llm-focus/run.ts` 调用 `resolveConceptQueries` 时完成，不复制一份查询逻辑。
- 提示词/解析/提取均为纯函数，便于单测与覆盖率达标；LLM 调用经接口注入（与 rewrite 相同模式）。

**Rationale**:

- `runner.ts` 已 489 行，接近 500 行硬上限；抽共用尾部既符合宪章原则二，也避免 LLM 模式复制一大段下游逻辑导致两套口径漂移。
- 复用 `loadOntologyIndex`、`resolveConceptQueries`、`buildFocusLayers`、`composeFocusPrompt`、`buildFocusToolTips`、`runExpansionStage` 的唯一实现，保持高内聚低耦合。

**Alternatives considered**:

- 在 `runner.ts` 内 if/else 复制整段 LLM 流程：必然超 500 行且下游口径分裂，否决。
- 为 LLM 模式单独写一套三层/发散/提示：行为漂移、测试翻倍、维护成本高，否决。
- 把提示词/解析/提取全塞进一个文件：超 500 行且职责混杂，否决。
