# 契约：意图聚焦分层组织与意图澄清（031）

- **规格**：[../spec.md](../spec.md)
- **数据模型**：[../data-model.md](../data-model.md)
- **计划**：[../plan.md](../plan.md)
- **日期**：2026-11-30

## 1. 对外契约总表

| 契约面 | 结论 |
|---|---|
| HTTP 端点 | **新增 1 个**：`POST /api/threads/:id/clarification`（见 [intent-clarification.md](./intent-clarification.md) §2）；既有端点**零修改** |
| SSE 事件 | **新增 1 个**：`intent_clarification_request`（见 [intent-clarification.md](./intent-clarification.md) §1）；`thinking` / `content` / `tool_call` / `tool_call_end` / `plan_progress` / `interaction_request` / `done` / `error` 全部保持原样 |
| `interaction_request` 负载 | **零修改**（`clarification` 为可选字段，工具确认路径上恒缺省） |
| `POST /api/threads/:id/interaction` | **零修改**（请求体、错误码、状态码全部照旧） |
| `GET /api/threads/:id` | **新增 1 个可选字段** `pending_clarification`（断连恢复）；既有 `pending_interaction` 语义不变 |
| `intent-focus.jsonl` | **新增 2 个可选顶层字段** `layers` / `clarification`；既有字段一字不改（见 [focus-layers.md](./focus-layers.md) §3） |
| `history.jsonl` | **零新增字段**；澄清交互 MUST NOT 进历史（FR-025） |
| `tool-events.jsonl` | 零新增字段；工具结果照常落盘 |
| 系统提示词 | **形态变化**：直接命中部分由「关键行为 / 关键函数」两段并列改为「领域 → 对象 → 功能」三层（见 [focus-layers.md](./focus-layers.md) §2） |
| 任务规划提示词 | **零代码改动**：第 2 段消费的 `focusPrompt` 字符串内容随之变化，但 `renderFocus` 与分段结构不变 |
| 管理平台 | **零改动**：`admin-backend` / `admin-frontend` 不新增开关（澄清跟随已有「意图聚焦」开关，FR-045） |
| 运行侧配置 | **零新增键**：`config.yaml` 的 `intent_focus` 块结构不变（`intentFocusYamlSchema` 为 `.strict()`） |
| 前端类型 | 澄清类型**新增在 `api/clarification-types.ts`**（5 个类型）；`api/types.ts` 只加 `ThreadDetail.pending_clarification` 1 个可选字段 + `import type` 重导出，既有 interaction 四件套迁至 `api/interaction-types.ts`（**导入方零改动**），澄清类型 MUST NOT 定义在 `api/types.ts` |

**一条对外可见的行为变化**：聚焦提示的「直接命中」部分改为三层结构（模型可见）。
未开启意图聚焦的数字人，其提示词与现状**逐字相同**。

## 2. 内部契约（模块间）

| 编号 | 契约 | 位置 |
|---|---|---|
| IC-001 | `FocusLayers` 是三层语义的**唯一载体**：领域归属、对象归集、功能归类只在 `buildFocusLayers` 完成；`prompt.ts` 只渲染，不做归属映射 | data-model §1 |
| IC-002 | `composeFocusPrompt(layers, options)` 的入参**只有**三层结构与渲染选项；既有 `(skills, capabilities, options)` 签名被替换，唯一调用点 `intent-focus/runner.ts` | `src/domain/intent-focus/prompt.ts` |
| IC-003 | `ClarificationOption` 是**通用**形状，`domain/clarification.ts` MUST NOT 出现「本体 / 行为 / 函数 / 概念」等本体语义；本体语义在 `intent-focus/clarification.ts` 压平时一次性完成 | data-model §2.1、`research.md` R-006 |
| IC-004 | `run-manager.resolveClarification` 只依赖 `domain/clarification.ts` 的通用负载与校验函数，MUST NOT import `domain/intent-focus/*` | `src/domain/run-manager.ts` |
| IC-005 | 澄清挂起复用 `InteractionGate`：`clarification` 为**可选**负载字段，缺省时 gate 行为与现状逐字节一致；`snapshot()` 只返回工具类，新增 `clarificationSnapshot()` 只返回澄清类 | `src/domain/interaction-gate.ts` |
| IC-006 | 澄清的「跳过 / 超时 / 中断」三种结局在业务上等价，一律映射为「无用户选择」；落定通道复用 gate 的 `submit` / `reject` / `expired` 三态，MUST NOT 新增第四种结局态 | data-model §2.3、`research.md` R-003 |
| IC-007 | 聚焦耗时预算在澄清挂起期间**暂停计时**：`deadline += pausedMs`；澄清挂起时限**独立计时**，两者互不影响 | spec FR-046 ~ FR-048 / KFR-007 |
| IC-008 | 澄清 MUST 在「能力判分之后、发散与铸提示之前」发起：触发条件依赖「对象与功能均为空」的判定结果，且澄清选中的行为要作为直接命中参与发散 | `src/domain/intent-focus/runner.ts` |
| IC-009 | 用户勾选的聚焦点**一次性**并入三层结果（绕过阈值、来源记 `user`（036 起字段名为 `origin`）、补全关联对象）；MUST NOT 存在二次应用路径 | spec FR-022、`research.md` R-010 |
| IC-010 | 计划资格仍为纯规则（本体领域 + 至少一条直接命中的功能）；用户勾选的功能计入直接命中 ⇒ 计入资格；跳过澄清则不满足 ⇒ `plan.skipped(no_focus_capability)` | spec FR-041、`src/domain/plan-gate.ts` |

## 3. 与既有模块的只读契约

| 既有模块 | 本特性如何使用 | 约束 |
|---|---|---|
| `domain/interaction-gate` | 复用挂起 / 落定 / 超时 / 中断机制 | 只加可选字段；不改 `settle` / `expire` / `drain` 语义 |
| `domain/plan/*` | 零改动；仅消费变化后的 `focusPrompt` 字符串 | 不改分段、不改 `renderFocus` |
| `domain/next-actions` | 零改动；`FocusToolTip` 结构不变 | 卡片候选来源仍为「直接命中行为 + 下游发散行为」 |
| `domain/rule-gate/*`、`domain/scope-guard/*` | 零改动 | 判定分支不动 |
| `domain/term-normalize` | 零改动 | 「发送前预检」与本特性的「轮内挂起」并存，互不触发 |
| `intent-focus/selection` | 零改动；`selectSkills` / `selectCapabilities` 口径不变 | 阈值与去重规则不动 |
| `intent-focus/concept-queries` | 零改动；取数行为仍由函数反查得出 | 仅在三层结构中换了个归位 |
| `intent-focus/expansion`、`intent-focus/paths` | 零改动 | 发散起点改为「含用户勾选行为的直接命中」，规则本身不变 |
| `intent-focus/ontology-loader` | 零改动 | 只读 `behaviors[].concept` / `functions[].relatedConcepts` / `concepts[]` |
| `config.ts` | 零改动 | `intentFocusYamlSchema` 保持 `.strict()`，不新增键 |
| `domain/soul.ts` | 零改动 | 澄清跟随 `isIntentFocusEnabled`，不新增开关 |

## 4. 兼容性与回归约束

| 项 | 约束 |
|---|---|
| 既有 `interaction_request` 全链路 | MUST NOT 出现行为差异：`clarification` 缺省 → payload 与事件体逐字节一致、`snapshot()` 语义一致、既有前端组件零改动 |
| 既有聚焦行为 | 无澄清触发时（对象或功能有命中）本轮聚焦耗时与产出**与改造前同构**，仅提示文本形态变化 |
| 既有留档消费者 | `bom-service/report.py` 与后端测试读取的既有字段 MUST NOT 改语义；新增字段缺省即不写该键 |
| 未开启聚焦 | 零调用、零字段、零弹窗（FR-043） |
| 旧前端消费新后端 | 未识别 `intent_clarification_request` 的前端会忽略该事件（`decodeStreamEvent` 的 `default` 分支返回 `null`），不会崩溃 |
