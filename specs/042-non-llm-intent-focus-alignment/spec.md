# 特性规格：非 LLM（Laya）意图聚焦对齐 LLM 模式

- **特性标识**：`042-non-llm-intent-focus-alignment`
- **创建日期**：2026-12-29
- **状态**：已实现（2026-12-29 18:10 开工）
- **影响范围**：`agent-backend`（`domain/intent-focus`、`config.ts`、`config.example.yaml`、`vitest.config.ts`、相关单测/集成测试与快照）
- **上游依据**：`specs/039-intent-focus-llm-mode/spec.md`、`contracts/agent-intent-focus-llm.md`、`specs/016-ontology-skill-focus/spec.md`

## 原始输入（用户需求）

> 非LLM下，laya对齐LLM模式下的意图聚焦逻辑。概念-行为-发散，只有概念时，只聚焦概念。
> 对齐LLM模型下的聚焦逻辑，完全一致，只是用的是laya小模型而已。
> 保留 LLM 意图聚焦分支，不受影响。

## 对齐口径（2026-12-29 拍板）

1. **非本体技能**：与 LLM 模式一致，不参与非 LLM 候选与判定；仅本体技能进入 step1。
2. **澄清**：澄清功能整体下线（2026-12-29 用户确认删除）；非 LLM 与 LLM 均不触发澄清、不写 `clarification` 字段，澄清模块、SSE 事件、提交接口、前端弹窗及记录字段已全部删除。
3. **阈值与配置**：新增 `intent_focus.ontology_concept_threshold`（缺省 0.8，严格大于才入选）；`ontology_behavior_threshold` / `ontology_function_threshold` 已下线（2026-12-29 用户确认删除），键保留在 schema 中仅为给出可执行的迁移报错，配置即拒绝启动。
4. **分数留档**：技能与概念保留 Laya 判定分；确定性提取的行为/函数 `score` 恒为 `null`（与 LLM 模式一致）；概念记录新增可选 `score` 字段（LLM 行不写该键）。
5. **数量上限**：技能最多选 3 个、概念最多选 10 个（与 LLM 模式一致），超出上限的高分项按分数降序取前 N，技能未入选原因记 `cap_exceeded`。

## 非 LLM 流程（与 LLM 模式同骨架）

```text
(rewrite 产出 focusState)
→ 候选技能 = 可聚焦本体技能（非本体技能排除）
→ step1 Laya 逐候选 noul + skill_threshold（严格大于）+ top-3
   └ 无技能 / 无候选 / 全低于阈值 → 早退
→ 候选概念 = 选中技能关联本体的 concepts[]（按 ontologyId 合并去重，上限 max_capabilities）
   └ 候选为空 → empty / no_concept_candidates（不调概念判定）
→ step2 Laya 逐候选 noul + ontology_concept_threshold（严格大于）+ top-10
   └ 全低于阈值 → empty / below_threshold；全批失败 → degraded（stage=concept）
→ step3 确定性提取（extractCapabilitiesFromConcepts，与 LLM 模式同一实现）
   ├─ 行为与函数同时为空且概念非空 → 仅概念级聚焦：
   │    composeConceptOnlyPrompt（只追加概念对象提示）
   │    toolTips=[]、planEligible=false、不发散
   │    记录 disposition=focused、concepts 带分数、behaviors/functions 为空
   └─ 否则 → 共用尾部（buildLlmLayers → runExpansionStage → composeFocusPrompt
      → buildFocusToolTips / planEligible），记录含 layers
```

- 行为/函数不再逐条 noul 判分；`selectCapabilities` / `buildCapabilityCandidates` / `buildCapabilityQuestions` 等旧能力判分链路已删除（不再保留兼容导出）。
- 取数行为与 LLM 模式同一实现：对直接命中函数的全部关联概念按 `resolveConceptQueries` 派生。
- `BatchDecider.decideAll` 的 stage 联合类型新增 `'concept'`。
- 早退与降级原因码：新增 `EMPTY_REASON.noConceptCandidates = 'no_concept_candidates'`；概念全低分沿用 `below_threshold`；概念全批失败 `degraded`（stage=`concept`，错误归因与 LLM/旧能力链一致）。
- 记录顶层 `intent_focus_mode: 'non_llm'` 不变；概念条目可带 `score`；`IntentFocusRecord` / `ConceptFocusRecord` 的 `score` 为可选增量字段，`schema_version` 保持 2。

## LLM 分支不受影响

- `IntentFocusRunner.judge` 分流顺序不变：`mode === 'llm'` 在 Laya 配置/client 门禁之前直接进入 `runLlmMode`。
- `llm-focus/run.ts`、`runner-llm.ts` 的判定行为不变；共享常量（`focus-limits.ts`）、step3 提取实现（`capability-extract.ts`，`llm-focus/extract.ts` 转发壳已删除）、上游准备与改写（`run-shared.ts`）及下游收尾（`run-tail.ts` 的 `finishConceptOnlyFocus` / `finishFocusedFocus`）统一收口，两条 runner 只保留模式差异部分。
- `intent-focus-llm-*` / `intent-focus-runner-llm.spec.ts` 全部通过，证明 LLM 模式输出未变。

## 测试与门禁

- 重写 `agent-backend/tests/unit/intent-focus-runner.spec.ts` 覆盖新链路（早退矩阵、上限、概念→行为/函数提取、仅概念聚焦、上下发散、分批与部分降级、改写、记录与日志）。
- 补充 `intent-focus-candidates.spec.ts`、`intent-focus-selection.spec.ts` 对新增/存量模块分支的覆盖。
- 更新 `tests/integration/chat-intent-focus.spec.ts` 夹具与快照（新对齐后的留档/提示快照）。
- `vitest.config.ts` 覆盖率门禁新增 `non-llm-runner.ts`、`run-shared.ts`、`capability-extract.ts`（80%；原 `non-llm-concept-only.ts` 已合并进 `run-tail.ts` 并删除登记；澄清模块已删除并移除登记）。
- 回归结果：`npm run typecheck`、`npm run lint`、`npx vitest run --coverage`（193 files / 2384 tests，覆盖率门禁通过）。
