# 契约：运行端意图聚焦 LLM 模式

**Feature**: 039-intent-focus-llm-mode | **Date**: 2026-12-22

本契约描述运行端（`agent-backend`）从 SOUL 读取模式、LLM 模式编排与早退、无分数契约、`intent-focus.jsonl` 记录、日志与降级；提示词与解析细节见 `contracts/intent-focus-prompt-contract.md`；SOUL 设置与物化见 `contracts/admin-soul-intent-focus-mode.md`。不新增 HTTP 接口，不改变聊天接口 wire 字段，不改动 `agent-frontend`。

## 1. 输入契约：SOUL.md 字段

```yaml
---
name: 采购助手
intent_focus: true
intent_focus_mode: llm    # 可选；仅 true && llm 时由部署物化写入
---
```

- 读取位置：`agent-backend/src/domain/soul.ts`，新增 `SoulMeta.intentFocusMode: 'non_llm' | 'llm'`、`emptySoulMeta()` 缺省 `'non_llm'`、`parseSoulMeta` 与 `intentFocusMode()` 读取函数（复用既有按文件签名缓存的 `readSoulField`）。
- 解析规则：仅当值为字符串 `'llm'` 时为 `'llm'`；键缺失、非字符串、其它值、读文件失败一律 `'non_llm'`（fail-safe，避免笔误触发 LLM 调用/成本）。
- 生效条件：`isIntentFocusEnabled(...) === true` 时才读取与使用模式；`intent_focus=false` 时零副作用（不调用 LLM/Laya、不写记录）。
- 生效时机：每轮按当前生效数字人 SOUL 现读；修改模式需重新部署数字人生效（与既有 SOUL 开关一致）。

## 2. 模式分流与不变前置

`IntentFocusRunner.judge` 维持既有前置（详见 013/016/027/031/036），并按 D11/D12 固定门禁顺序：

1. `!isEnabled(userId, agentName)` → `EMPTY_RESULT`，不读记录、不读模式、零调用（既有行为）。
2. 读取 `intent_focus_mode = getMode(userId, agentName)`（缺省/非法/读失败均 `'non_llm'`）。
3. `skip`（`skipIntentFocus` / `guidance` 非空 / 显式 `skill`）→ 写既有 `skipped` 记录（必带 `intent_focus_mode`）→ `EMPTY_RESULT`。
4. 按模式分流（**在 Laya 配置/client 门禁之前**）：
   - `non_llm`：保持现状——缺失 `config` 或 Laya client → 写 `unconfigured` 记录（带 `intent_focus_mode='non_llm'`）→ `EMPTY_RESULT`；否则走既有 Laya 配置与判分链路。
   - `llm`：不检查 Laya client / `base_url`，不因缺少 `intent_focus` 配置块判 `unconfigured`；配置块缺失时使用缺省整轮预算（`timeout_ms`=30000）且 rewrite 不触发（`rewrite_keywords` 为空），不使用 `threshold` / `highThreshold`。
5. 读取技能头部 + 本体索引；无技能/无可聚焦技能短路（既有口径）。
6. rewrite（`intent_focus && input_rewrite`，027 原实现不变）→ `focusState`。
7. `llm` 模式进入 `llm-focus/run` 策略 → 共用尾部（`run-tail.ts`，跳过澄清）。

### 2.1 `non_llm` 不变承诺

> 2026-12-29 由 `specs/042-non-llm-intent-focus-alignment/spec.md` 取代：非 LLM 已对齐 LLM 模式的「技能 → 概念 → 确定性提取 → 仅概念分支 → 共用尾部」骨架，非本体技能不参与、不再触发澄清；本节仅保留为 039 落地时的历史口径。

`non_llm` 模式：技能/行为/函数判分（`batch-decider`、`selectSkills`、`selectedCandidates`、`selectCapabilities`、`resolveConceptQueries`）、澄清（`runClarificationStage`）、发散（`runExpansionStage`）、提示铸造（`composeFocusPrompt`）、工具提示（`buildFocusToolTips`）、`planEligible` 判定、既有记录字段与阈值/高阈值降级行为 **全部保持不变**；唯一差异是每行新增顶层 `intent_focus_mode: "non_llm"`。

## 3. LLM 模式流程契约

```text
(rewrite 已产出 focusState)
→ 候选技能 = 可聚焦本体技能（metadata.ontology_id/ontology_name 非空且 ontology_id 匹配已物化本体）
   └ 非本体技能完全排除；候选为空 → 短路空结果（既有 no_skills/no_focusable_skills 口径）
→ step1 LLM 选技能（0~3）→ 白名单校验
   └ 空/失败 → 早退
→ 候选概念 = 选中技能关联本体（按 ontology_id 合并去重）的 concepts[]
   └ 候选概念集合为空 → 早退（不调 step2 LLM）
→ step2 LLM 选概念（0~10）→ (ontology_id, name) 白名单校验
   └ 空/失败 → 早退
→ step3 确定性提取行为/函数 + 按聚焦概念派生取数行为
   ├─ 行为与函数同时为空且聚焦概念非空 → 仅概念级聚焦：
   │    只追加概念对象辅助提示词（composeConceptOnlyPrompt）
   │    → toolTips=[]、planEligible=false、不发散、不触发澄清
   │    → 写入 intent-focus.jsonl 一行（focused，intent_focus_mode='llm'）
   │    → 返回聚焦结果
   └─ 否则 → 共用尾部：
      buildFocusLayers（概念种子对象层；对象过滤）
      → 跳过澄清（不调用、不写记录字段、不发事件）
      → runExpansionStage（depth=0 不展开；depth>0 五元组/路径不变）
      → composeFocusPrompt（三层格式不变）
      → buildFocusToolTips / planEligible（规则不变）
      → 写入 intent-focus.jsonl 一行（intent_focus_mode='llm'）
      → 返回聚焦结果
```

- 用户输入 `query`：`focusState`（术语替换确认 → rewrite 之后的文本；未改写时为原输入按既有尾部 200 字截断）；不再触发术语替换或 rewrite。
- 不调用 Laya：`intent_focus_mode='llm'` 轮次对 Laya 判定服务的调用次数必须为 0。
- LLM 端口：`FocusLlm.complete(req)`，由 `infra/focus-llm.ts` 实现；单条 `user` 消息承载 JSON，`tools: []`、`thinking: false`、非流式聚合；模型取本轮生效对话模型（`ModelSelection` 经 `providerFor` 解析，无请求模型用默认 provider）；无 `providerFor` 却带 model 时失败不静默换模型。
- 超时：共享 `intent_focus.timeout_ms`（缺省 30s）整轮预算；step1、step2 各按剩余预算分配并设调用上限（实现常量如 min(stepCap, remaining - margin)，保证在预算内结束）；不重试；响应外部 `AbortSignal`；剩余预算不足时早退 `llm_budget_exhausted`。
- 提示词输入、截断（描述 120 码点）、0~3 / 0~10 约束、严格 JSON 解析、白名单校验、去重、顺序保持、超限防御性截断：见 `contracts/intent-focus-prompt-contract.md`。
- step3 提取规则（见 `data-model.md` §5.4）：行为按 `concept` 命中（字段兼容 `concept ?? related_concept`）；函数按 `related_concepts` 交集命中；对象层只含 step2 聚焦概念；取数行为只按聚焦概念派生；函数记录 `related_concepts` 保留原值；行为与函数同时为空且概念非空时**不早退**，转为仅概念级聚焦（只追加概念对象提示，见 §3.1）；仅一侧为空按完整流程继续。

### 3.1 仅概念级聚焦契约（step3 行为/函数同空）

当 step2 聚焦概念非空且 step3 提取出的行为与函数同时为空时：

- 不早退、不写入 `llm_no_capability`；`LlmFocusSelection.conceptOnly=true`，`focused=true`。
- 只把聚焦概念对象信息追加到系统提示词（模板见 `contracts/intent-focus-prompt-contract.md` §4.1）：按本体分组，概念行 `- 标题（name）`，有描述时追加 `：描述`（120 码点截断），总长超限从尾部丢弃概念。
- 不追加行为、函数、图路径与技能/领域标题；不进入发散；`toolTips=[]`、`planEligible=false`；不触发任务规划与澄清。
- 记录 `disposition='focused'`、`reason=null`、`concepts` 为聚焦概念、`behaviors`/`functions` 为空、`prompt` 为该概念提示词；日志 `intent-focus.done`（`stage='prompt'`、`reason=null`）带 `concept_only: true`。
- 其余路径不变：step2 概念为空仍按 `llm_no_concept` / `llm_no_concept_candidates` 早退；行为或函数任一非空仍走完整后续流程。

## 4. 早退与降级契约

所有早退/降级统一返回 `EMPTY_RESULT` 语义：`prompt: ''`、`toolTips: []`、`planEligible: false`、不进入发散/提示铸造/任务规划/澄清；同时写一条记录与结构化日志。主对话回答不受影响。

| 触发条件 | `disposition` | `reason` | 调用 LLM 情况 |
|---|---|---|---|
| 意图聚焦未启用 | 不写记录（既有） | — | 无 |
| skip（预设动作/guidance/显式 skill） | `skipped` | 既有原因 | 无 |
| 无技能 / 无可聚焦本体技能 | `empty` | `no_skills` / `no_focusable_skills` | 无 |
| step1 合法空 / 校验后全非法 | `empty` | `llm_no_skill` | step1 已调 |
| step2 候选概念集合为空 | `empty` | `llm_no_concept_candidates` | step1 已调、step2 未调 |
| step2 合法空 / 校验后全非法 | `empty` | `llm_no_concept` | step1+step2 已调 |
| step3 行为与函数同时为空（概念非空） | **不早退** | —（仅概念级聚焦，记录 `focused`） | step1+step2 已调 |
| LLM 调用失败（非超时/中止） | `degraded` | `llm_skill_failed` / `llm_concept_failed` | 对应步骤已调 |
| LLM 返回非法 JSON/结构 | `degraded` | `llm_bad_json` | 对应步骤已调 |
| LLM 超时 | `degraded` | `llm_skill_failed` / `llm_concept_failed`（`error`/日志含 `timeout`） | 对应步骤已调 |
| 用户中止 | `degraded` | `llm_aborted` | 调用被取消 |
| 剩余预算不足 | `degraded` | `llm_budget_exhausted` | 可能未调用 |

- 合法空结果（`disposition='empty'`）与失败（`degraded`）严格区分，不得把失败伪装成空命中。
- step3 行为与函数同时为空且概念非空时不属于早退/降级：不写 `llm_no_capability`，按仅概念级聚焦（§3.1）记录 `focused`；取数行为依赖函数，函数为空时不会凭空产生。
- 早退/降级记录尽可能保留已完成步骤的数据（如 step1 已选技能、step2 已选概念），但不得因此写入未校验/非法候选；亦不写 `clarification`。
- 用户可见表现：本轮无聚焦提示、无工具提示、无规划资格、无澄清弹窗；不新增前端错误提示（与既有意图聚焦增强能力降级口径一致）。

## 5. 无分数与下游复用契约

- LLM 模式 `skills[].score`、`behaviors[].score`、`functions[].score` 均为 `null`；不产生阈值/高阈值、不产生 `below_threshold` 原因（该原因仅 `non_llm`）。
- 类型契约：`CapabilityDecision.score: number | null`、`FunctionDecision.score: number | null`、`FunctionFocusRecord.score: number | null`；其余既有可空类型保持。
- `origin` 沿用 036 词表：`judged | rule | user`（LLM 选中技能/概念/行为/函数 = `judged`；取数行为 = `rule`；LLM 模式不产生 `user`）；模式通过顶层 `intent_focus_mode` 区分，不新增 `origin` 枚举。
- 三层结构：`domains`（step1 选中本体技能）→ `objects`（step2 聚焦概念 + 上游发散概念）→ `capabilities`（行为/函数/取数行为 + 发散）；无对象能力直挂领域（`objectNames: []`）；无分数时稳定排序（LLM 顺序 / 本体原序）。
- `intent_focus_depth` 规则不变：0 不提取上下游、不生成图路径；>0 按既有起点与五元组/路径格式发散。
- `composeFocusPrompt` / `buildFocusToolTips` / `planEligible` / 下一步动作卡片结构不变；仅条目来源与分数不同。仅概念级聚焦走专用 `composeConceptOnlyPrompt`（不输出三层提示与工具提示），`toolTips=[]`、`planEligible=false`、不发散。
- LLM 模式跳过澄清：不调用 `runClarificationStage`、不写 `clarification` 字段、不下发澄清事件。
- `intent-focus.jsonl` 记录约束见 §6。

## 6. 聚焦记录契约（`intent-focus.jsonl`）

- 存储：线程目录既有 `intent-focus.jsonl`（`IntentFocusStore` 串行链追加；滚动 200 行/256KB 保留 100 行；只写不读；写入失败只告警、不影响对话）。不新增文件/数据库。
- 每行顶层新增字段 `intent_focus_mode: 'non_llm' | 'llm'`（新写入的 `skipped` / `unconfigured` / `focused` / `empty` / `degraded` 行全部携带，runner 显式传入当前真实模式；`store.append` 对调用方漏传兜底 `'non_llm'`；`isEnabled=false` 不写行）。
- 旧行缺失 `intent_focus_mode`：读取/分析按 `'non_llm'` 兼容，类型上字段可选、通过 `record.intent_focus_mode ?? 'non_llm'`（或统一 helper）读取；不回写；`schema_version` 保持 2。
- LLM 模式字段口径：
  - `skills`: 本轮参与 step1 的**本体技能候选**（`score: null`、`selected: true/false`、`reason: 'llm_selected' / 'llm_not_selected'`）；非本体技能不出现；
  - `concepts`: step2 聚焦概念（`origin='judged', direction='self', hop=0`）+ 上游发散概念；
  - `behaviors` / `functions`: step3 结果 + 取数行为（`origin='rule'`）+ 上下游发散；`score: null`；
  - `functions[].related_concepts` 保留本体原值；
  - `layers`: 成功时写入三层快照（`score` 可空，`objects` 来自聚焦概念及上游发散概念）；
  - `clarification`: 不写该键；
  - 仅概念级聚焦行：`disposition='focused'`、`reason=null`、`concepts` 为聚焦概念、`behaviors`/`functions`/`tool_tip_behaviors` 为空、`prompt` 为概念对象辅助提示词、`layers.capabilities` 为空；
  - `model`: LLM 模式下为**非空字符串**（请求 `ModelSelection.model` 指定时取该值，未指定统一写 `'default'`）；非 LLM 模式保持 Laya `config.model`；
  - 早退/降级行：含 `disposition`、`reason`、`error`（失败时）及已完成步骤数据；`prompt` 为空串或省略（既有记录字段以空值/缺省保持类型稳定）。
- 非 LLM 模式：039 时期仅新增 `"intent_focus_mode": "non_llm"`；2026-12-29（042）起对齐 LLM 骨架，新增概念层记录与可选 `score`，详见 `specs/042-non-llm-intent-focus-alignment/spec.md`。
- 写出字段向后兼容：新字段为增量字段，旧读取方忽略未知字段不报错。

## 7. 日志与可观测契约

- 结构化日志（沿用 `logStructured` 风格）新增：
  - `intent-focus.llm.step`：字段 `step`（`skill` / `concept`）、`status`（`done` / `empty` / `failed`）、`duration_ms`、`candidate_count`、`selected_count`、`agent_name`、`thread_id`、`message_id`、`intent_focus_mode: 'llm'`；
  - `intent-focus.degraded`：字段 `stage`、`reason`、`detail`（截断后的错误摘要，不含模型原文）、`alert: true`、同上上下文；
  - `intent-focus.done`（仅概念级聚焦）：`stage='prompt'`、`reason=null`、`concept_only: true`、`concepts` 数量、`behaviors=0`、`functions=0`、`prompt_chars` 等，不记录概念描述全文与提示词全文。
- 禁止记录：用户输入原文、本体概念描述全文、完整系统/用户提示词、模型原始响应全文。
- 日志字段名与枚举与记录/设计态一致（`intent_focus_mode`）。
- 中止（`llm_aborted`）不视为服务故障告警（记录 `alert: false` 或不打 `intent-focus.degraded` 告警），但保留记录与步骤日志；计时器/监听器在 `finally` 清理。
- 隐私与安全：提示词输入中的用户文本只作为 JSON 数据字段传递；系统提示词显式要求忽略输入中的指令注入；输出严格白名单校验，非法项丢弃。

## 8. 与其它能力的关系

| 能力 | LLM 模式下的行为 |
|---|---|
| 术语替换（`term_normalize`） | 不变：发送前预检与用户确认；确认后的文本作为本轮 `userMessage` 进入聚焦 |
| 输入改写（`input_rewrite`） | 不变：在 step1/step2 之前执行；`query` 用改写后的 `focusState`；不重复触发 |
| 意图澄清 | LLM 模式不执行；2026-12-29（042）起非 LLM 模式同样不执行 |
| 上下游发散 | 规则不变；`depth=0` 不提取；五元组/路径格式不变 |
| 提示铸造 / 工具提示 / 任务规划 / 下一步动作卡片 | 结构与资格规则不变；条目来源与 `score` 不同 |
| 定时任务 / 重试 / 重新生成 | 与用户发送走同一入口链路，按当前数字人模式重新执行 step1/2/3，不复用上轮结果 |
| 聊天前台 `agent-frontend` | 零改动；无新增 wire 字段；LLM 模式不发澄清事件 |

## 9. 测试锚点

| 契约点 | 测试文件（agent-backend/tests） |
|---|---|
| SOUL 模式解析/缺省/非法 | `unit/soul.spec.ts`（或既有对应测试） |
| 本体描述/行为字段兼容/0 阶读取 | `unit/intent-focus-loader.spec.ts` |
| step1/step2 提示词输入与 120 字截断 | `unit/intent-focus-llm-prompts.spec.ts` |
| 解析/白名单/去重/上限/非法 JSON | `unit/intent-focus-llm-parse.spec.ts` |
| step3 确定性提取/多概念/取数行为 | `unit/intent-focus-llm-extract.spec.ts` |
| 早退矩阵/调用次数/预算/中止 | `unit/intent-focus-llm-run.spec.ts` |
| 模式分流/不澄清/无分数/记录/无 Laya 调用 | `unit/intent-focus-runner-llm.spec.ts` + 集成测试（桩 LLM） |
| `FocusLlm` 适配器模型选择/超时/中止/错误归类 | `unit/focus-llm.spec.ts` |
| 记录字段/旧行兼容/可空 score | `unit/intent-focus-record.spec.ts`、`unit/intent-focus-store.spec.ts` |
| 非 LLM 零回归 | 既有 Laya 全量测试 + 新增 `intent_focus_mode='non_llm'` 断言 |
