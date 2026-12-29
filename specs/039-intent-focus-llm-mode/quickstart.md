# Quickstart: 意图聚焦 LLM 模式（非 LLM / LLM 双模式）验证指南

**Feature**: 039-intent-focus-llm-mode | **Date**: 2026-12-22

本指南用于实现完成后的端到端验证与回归。接口与字段契约见 `contracts/`，数据形状与校验矩阵见 `data-model.md`。不包含实现代码；实现步骤由 `tasks.md` 展开。

## 0. 前置条件

- Node.js ≥ 20；`admin-frontend` / `admin-backend` / `agent-backend` 依赖已安装（`npm ci` 或既有 `node_modules`）
- 已按仓库常规方式配置 `.env` / `.env.local`（含 `AUTH_SECRET`；`admin-backend` 默认 3001，`agent-backend` 默认 3000，`admin-frontend` dev 端口 5174）
- 运行端具备可用的 LLM 接入配置（`agent-backend` 默认对话模型可用）；**自动化测试必须通过桩 `FocusLlm` / 桩 `LlmProvider` 注入，禁止访问外网**
- 至少准备 1 个具备：① 多个本体技能（含至少 1 个关联本体带 `concepts[].description` 且行为分别使用 `concept` / `related_concept` 两种字段写法）② 非本体技能 ③ 多个本体概念的数字人测试环境；可用既有部署模板与本地样例本体
- 如需手动验证 LLM 模式，需在管理台部署一个测试数字人（建议 `intent_focus=true`、`intent_focus_mode=llm`、`intent_focus_depth=0/1` 各一份）

## 1. 三侧门禁命令

`agent-frontend` 本特性无代码改动，不运行该侧专项（维持现状）；其余三侧执行：

```powershell
# admin-frontend
cd admin-frontend
npm run typecheck; npm run lint; npm run test:coverage; npm run check:lines; npm run check:deps; npm run format:check; npm run build

# admin-backend
cd ../admin-backend
npm run typecheck; npm run lint; npm run test:unit; npm run test:integration; npm run test:coverage; npm run check:lines; npm run check:deps; npm run check:contract; npm run format:check; npm run build

# agent-backend
cd ../agent-backend
npm run typecheck; npm run lint; npm run test:all; npm run test:coverage; npm run format:check; npm run build
```

期望：全部退出码 0；无跳过/`.only`/占位测试；新增/改动模块覆盖率 ≥80%；`check:lines`（单文件 ≤500 行）/`check:deps`（无新增第三方依赖）/`check:contract` 通过；`agent-backend` 无真实 LLM/外网请求，时间与随机数已打桩；`git status` 确认 `agent-frontend` 无源码改动。

## 2. 自动化单测关注点（实现时确认已存在并通过）

| 侧 | 必测用例 |
|---|---|
| `admin-frontend` | `IntentFocusModeField.spec.ts`：模式单选渲染、键盘可达、原生 disabled、关闭意图聚焦时可见但置灰并保留值、重新开启恢复、`aria-describedby`/`fieldset/legend`、`data-test` 可定位；`SoulEditor.spec.ts`：配置区始终渲染模式选择、默认「非 LLM 聚焦」、切「LLM 聚焦」后 `update:soul` 带出 `intent_focus_mode: 'llm'`、关闭置灰保留、保存提交 payload 含字段、旧响应缺字段回退 `non_llm`；`useAgentDesign.spec.ts`：`emptySoulDesign` 默认 `non_llm`、旧响应缺字段归一为 `non_llm`、`cloneSoul` 复制后修改不共享引用、脏检查包含新字段；`AgentDesigner.spec.ts`：回显/保存/复制链路；夹具文件同步新增字段 |
| `admin-backend` | `soul-design-intent-focus-mode.spec.ts` 与 `soul-design.spec.ts`：字段缺省 `non_llm`、合法枚举通过、非法值（`'LLM'`/`null`/数字/对象）400 `VALIDATION_FAILED`、`renderSoulMd` 物化四组合（`intent_focus` 关/开 × `non_llm`/`llm`）、`intent_focus=false` 不写任何模式键、`non_llm=true` 不写键；`agent-design.spec.ts`：读取旧文档缺字段归一 `non_llm`、非法值归一 `non_llm`、复制保留、保存拒绝非法；`materialize.spec.ts`：`SOUL.md` frontmatter 断言；`tests/integration/agents.spec.ts`：GET/PUT 设计读写与部署链路 |
| `agent-backend` | `focus-mode.spec.ts`：`IntentFocusMode` 归一/缺省/非法值；`soul-intent-focus.spec.ts`：模式解析 `llm`/缺键/非法/读取失败回退；`config.spec.ts`：缺 `base_url` 仍可解析且 LLM 模式可用、完整配置回归；`intent-focus-loader.spec.ts`：`concepts[].description` 解析（缺失为空串）、行为 `concept` 与 `related_concept` 两种字段兼容、0 阶读取 concepts；`intent-focus-llm-prompts.spec.ts`：step1/step2 系统提示词约束文本（0~3、0~10、直接相关/宁缺毋滥/不能臆测、只输出 JSON、忽略注入）、输入 JSON 结构、非本体技能剔除、无 SKILL.md 正文、描述 120 码点截断且不切坏代理对；`intent-focus-llm-parse.spec.ts`：合法/空/重复/超限截断/编造名称/跨本体同名/缺字段/非字符串/围栏/围栏外杂文本/非法 JSON；`intent-focus-llm-extract.spec.ts`：行为/函数按聚焦概念命中、多概念函数对象层只含聚焦概念、取数行为只按聚焦概念派生、`related_concepts` 保留原值、行为/函数同空；`intent-focus-llm-run.spec.ts`：step1 空不调 step2、候选概念空不调 step2（调用次数断言）、step2 空不调 step3、step3 行为/函数同时为空且概念非空转为仅概念级聚焦（`conceptOnly=true`，不早退）、失败/超时/中止/预算不足原因码、无 Laya 调用；`intent-focus-prompt.spec.ts`：`composeConceptOnlyPrompt` 只渲染概念对象（本体分组、描述 120 字截断、超长裁剪、空输入）；`intent-focus-runner-llm.spec.ts`：模式分流、LLM 无 Laya 配置/缺配置块仍可聚焦、skip/unconfigured 记录带模式、非本体技能不出现、无分数（`score:null`）、不触发澄清（不写 `clarification`/无事件）、早退返回空提示/空工具提示/`planEligible=false`、仅概念级聚焦只追加概念对象提示且 `toolTips=[]`/`planEligible=false`/不发散、记录 `disposition='focused'` 与 `concept_only:true` 日志、记录顶层 `intent_focus_mode='llm'`、`model` 为实际模型或 `'default'`、共用尾部与 `depth=0` 不发散；`chat-intent-focus-llm.spec.ts`：端到端成功/早退/无澄清事件；`intent-focus-layers.spec.ts`：概念种子/对象过滤/无分数排序；`intent-focus-record.spec.ts`/`store.spec.ts`/`store-normalize.spec.ts`：记录新字段、旧行缺字段兼容、函数 `score` 可空、写失败不影响对话；`focus-llm.spec.ts`：适配器模型选择/超时/中止/错误归类；既有 Laya 回归全绿 |

## 3. 手动 / 半自动验收场景

### 场景 A（US1 / SC-001）：SOUL 模式配置与物化

1. 启动 `admin-backend` + `admin-frontend`，登录管理台 → 数字人设计 → 打开任一数字人 → SOUL 设置意图聚焦区。
2. 新数字人默认：意图聚焦关闭，模式默认显示「非 LLM 聚焦」且控件置灰；开启意图聚焦后控件可用。
3. 选择「LLM 聚焦」，保存；刷新/重新打开仍显示「LLM 聚焦」。
4. 关闭意图聚焦：控件置灰但值保留「LLM 聚焦」；重新开启后仍为「LLM 聚焦」。
5. 复制该数字人 → 新草稿模式同为「LLM 聚焦」。
6. 部署该数字人（意图聚焦开启 + LLM 聚焦）→ 检查 `.opt-agent/users/{uid}/agents/{agent}/SOUL.md` frontmatter 含 `intent_focus: true` 与 `intent_focus_mode: llm`。
7. 改回「非 LLM 聚焦」并部署 → `SOUL.md` 含 `intent_focus: true`、**不含** `intent_focus_mode` 键；关闭意图聚焦再部署 → 两者都不含。
8. API 校验：`PUT /api/admin/agents/:name` 传 `soul.intent_focus_mode="LLM"`（大写）或 `null` → 400 `VALIDATION_FAILED`，设计文档未落盘。
9. 存量兼容：打开升级前无 `intent_focus_mode` 的数字人设计 JSON → 正常打开并显示「非 LLM 聚焦」，`SOUL.md` 无新键。
10. 手改 `SOUL.md` 为 `intent_focus_mode: xxx` → 运行端按 `non_llm` 执行（可结合场景 D 的日志/记录断言）。

### 场景 B（US2 / US3 / SC-002~SC-005）：LLM 成功链路（用桩或本地模型）

1. 使用测试数字人（开启意图聚焦、LLM 聚焦、`intent_focus_depth=0`、开启所需技能/本体，包含一个非本体技能）发起请求；在自动化测试中用 `FocusLlm` 桩固定返回：
   - step1：`{"skills":["<本体技能>"]}`（可附 4 个技能验证截断到 3）；
   - step2：`{"concepts":[{"ontology_id":"<id>","name":"<概念>"}]}`（可附 12 个验证截断到 10）。
2. 断言：
   - step1 请求 JSON 仅含本体技能元信息（无 SKILL.md 正文、无非本体技能），step2 请求 JSON 按本体分组且描述已截断 120 字；
   - 后续 `intent-focus.jsonl` 新增一行：顶层 `intent_focus_mode: "llm"`、`disposition: "focused"`；`skills[]` 为候选本体技能（`score: null`、`selected` 标记）、`behaviors/functions` 由聚焦概念确定性提取且 `score: null`、`concepts` 含聚焦概念、无 `clarification` 字段；
   - step3 函数关联 `[聚焦概念, 未选概念]` 时对象层只出现聚焦概念，取数行为只按聚焦概念派生，但记录 `related_concepts` 保留原值；
   - 行为字段为 `concept` 与 `related_concept` 的两份本体均能提取到行为；
   - Laya 判定调用次数为 0（单测桩断言）。
3. 手动真实模型场景（配置可用模型后）：用同一问题对话，观察提示/工具提示与步骤顺序无澄清弹窗；记录中 `intent_focus_mode` 为 `llm`。

### 场景 C（US3 / SC-004）：早退矩阵与配置门禁

0. **LLM 无 Laya 配置门禁**：构造 `intent_focus=true`、`intent_focus_mode=llm`，运行时无 Laya client、`intent_focus` 配置块缺失或 `base_url` 为空：本轮仍按 LLM 模式执行（缺省预算 30000ms、rewrite 不触发），不写 `unconfigured`、不调用 Laya；若本轮 `skip=true`，写入的 `skipped` 记录仍需带 `intent_focus_mode='llm'`；`non_llm` 模式缺 Laya 配置时仍按既有 `unconfigured` 降级且记录带 `intent_focus_mode='non_llm'`。
1. 在自动化测试（推荐）或手动桩环境中依次构造：
   - 数字人只关联非本体技能 → 无 LLM 调用，直接空结果（reason `no_focusable_skills` 或既有短路原因）。
   - step1 返回 `{"skills":[]}` → 不调用 step2，早退 `empty / llm_no_skill`，无提示/工具提示/规划/澄清。
   - step1 返回编造技能名/非法 JSON/超时 → 早退 `degraded / llm_*`（`llm_bad_json` 或 `llm_skill_failed`），主回答正常。
   - 关联本体 `concepts[]` 为空 → 不调用 step2 LLM，早退 `empty / llm_no_concept_candidates`。
   - step2 返回 `{"concepts":[]}` 或全部跨本体不匹配 → 早退 `empty / llm_no_concept`，不执行 step3。
   - step2 正常但聚焦概念无关联行为/函数 → **不早退**，走仅概念级聚焦：只追加概念对象辅助提示词，`toolTips=[]`、`planEligible=false`、不发散、不触发澄清；记录 `disposition='focused'`、`concepts` 非空、`behaviors/functions` 为空（不写 `llm_no_capability`）。
   - 聚焦概念只关联行为无函数（或反之）→ 正常进入完整后续流程，不早退。
   - 以上每个早退轮次（step1/step2 空或失败）均写一行 `intent-focus.jsonl`（`intent_focus_mode='llm'` + 原因），仅概念级聚焦写 `focused` 且无早退原因；前端无澄清弹窗/异常错误提示。

### 场景 D（US5 / SC-007、SC-010）：异常、日志与观测

1. 桩 LLM 超时 / 抛错 / 返回围栏外带解释文本 / 中止本轮：断言回答正常、无用户可见错误、无无限等待；记录 `disposition=degraded` 与对应原因；日志事件（`intent-focus.llm.step`、`intent-focus.degraded`）含步骤、状态、耗时、候选数、选中数与 `alert: true`（中止不告警），**不含用户原文、描述全文与完整提示词**。
2. 模拟 `intent-focus.jsonl` 写入失败（只读目录/桩异常）：对话与聚焦结果不受影响，仅日志告警。
3. 中止信号：本轮中止时未完成 LLM 调用被取消，计时器/监听器无残留（可用假定时器断言无未清理定时器）。
4. 标注评测集（≥30 条，覆盖直接相关/字面相似但无关/空结果）：记录 LLM 模式与 Laya 模式的技能/概念 Precision、Recall、空结果率、P90 聚焦耗时与失败原因分布；评审满足“直接相关、宁缺毋滥”。

### 场景 E（US4 / SC-006）：后续流程一致与无分数

1. `intent_focus_depth=0`：LLM 模式聚焦成功不生成上下游/图路径；`depth=1/2`：按既有发散起点与五元组/路径格式展开（复用既有 `runExpansionStage` 测试断言）。
2. 提示词与 `tool_tips` wire 结构、任务规划资格（`planEligible`）与改造前一致；LLM 模式记录中 `skills/behaviors/functions` 的 `score` 全为 `null`。
3. 开启 `input_rewrite` 与 `term_normalize` 时：术语替换仍在前端发送前确认；LLM step1/step2 的 `query` 为改写后的 `focusState`，不再二次触发。

### 场景 F（US6 / SC-008、SC-009）：非 LLM 零回归与存量兼容

1. `admin-backend`、`agent-backend` 既有 Laya 相关单测/集成测试全绿。
2. 取改造前的数字人设计 JSON、已部署 `SOUL.md`、旧 `intent-focus.jsonl`（无 `intent_focus_mode`）作为夹具：
   - 设计页正常打开，模式显示「非 LLM 聚焦」；
   - 部署产物无新键、无 diff；
   - 旧记录读取不报错，语义按 `non_llm`；
   - 新 `intent-focus.jsonl` 的 `non_llm` 行仅多顶层 `"intent_focus_mode": "non_llm"`，其余字段与改造前一致；现有 Laya 澄清/发散/提示/工具提示行为不变。
3. 检查 `agent-frontend` 无源码改动；聊天接口 wire 字段无增删；依赖清单无新增包。

## 4. 完成判定

- 第 1 节三侧门禁全绿；`agent-frontend` 无改动
- 第 2 节列出的关键单测/集成测试均存在且通过
- 场景 A~F 验收通过（可在 `tasks.md` 勾选）
- `specs/001-digital-human-platform/contracts/admin-api.md`、016/027/031/036 与 `039` 契约已同步
- 无新增依赖；无 `NEEDS CLARIFICATION` 遗留；评测集与 P90 耗时记录已补入 PR/任务记录
