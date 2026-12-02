# 实施计划：意图聚焦分层组织与意图澄清（031）

- **分支**：`main`（本仓库未注册 `before_plan` git 钩子，未新建特性分支；规格目录为权威落点）
- **日期**：2026-11-30
- **规格**：[spec.md](./spec.md)
- **数据模型**：[data-model.md](./data-model.md)
- **契约**：[contracts/](./contracts/)
- **任务清单**：[tasks.md](./tasks.md)（78 个任务，T001~T078，9 个阶段）
- **输入**：`specs/031-intent-focus-layered/spec.md`
- **说明**：本计划基于现有 `agent-backend`（Node 20+ / TypeScript ESM / Fastify 5）与 `frontend`
  （Vue 3 + Vite）技术栈；**不新增第三方依赖、不新增配置键**；管理平台两侧
  （`admin-backend` / `admin-frontend`）**零改动**（澄清跟随既有「意图聚焦」开关）。
  SSE 新增 1 个事件 `intent_clarification_request`，HTTP 新增 1 个端点
  `POST /api/threads/:id/clarification`。

## 摘要

把意图聚焦从「技能 →（行为 ∪ 函数）两段并列」改造为「**领域 → 对象 → 功能**」三层结构，
并在「领域命中本体技能、但对象与功能均为空」时发起一次**轮内挂起**的意图澄清，由用户
点选本轮真正想要的聚焦点。

| 层 | 输入 | 产出 | 判分 |
|---|---|---|---|
| 领域聚焦 | 可聚焦技能（含本体 / 非本体） | `FocusDomain[]` | 技能阈值 |
| 行为聚焦 | 命中本体技能所属本体的行为 | `FocusObject[]` + 行为条目 | 行为阈值 |
| 功能聚焦 | 命中本体技能所属本体的函数 | 函数条目 | 函数阈值 |

三层结构由**唯一载体** `FocusLayers` 承载（`domain/intent-focus/layers.ts`），
提示词铸造（系统提示词 + 任务规划提示词）改为**纯渲染**该结构：任务规划侧
`plan/prompt.ts` 的 `renderFocus(focusPrompt)` **零改动**——它消费的是字符串，
三层已在字符串里成型。

澄清复用 `domain/interaction-gate.ts` 已有的挂起机制（超时 / 并发上限 / 幂等落定 /
中断 drain），**不新建第二套挂起实现**；澄清提交走**独立端点**
`POST /api/threads/:id/clarification`，不改动既有 `/interaction` 契约。

**硬边界**：上下游发散、下一步动作卡片、留档既有字段、规划资格规则、既有 HITL 工具确认链路
**全部保持不变**；澄清交互不进对话历史、不上聊天区消息流。

## 技术上下文

**Language/Version**：TypeScript（ESM）/ Node.js ≥ 20（后端）；Vue 3 + TypeScript（前端）。

**Primary Dependencies**（全部既有，**无新增**）：
- 后端：`fastify` 5、`yaml` 2.9（本体文件）、`zod` 4（配置校验）、
  `@earendil-works/pi-agent-core` 0.85.1（agent loop，规划侧复用）
- 前端：`vue` 3、`vite`、`vitest` 5；弹窗基件 `components/common/BaseDialog.vue`（原生 `<dialog>`）、
  按钮基件 `components/common/BaseButton.vue`
- 既有判定模型客户端：`infra/laya-client.ts`（`noul` 题型），**评分口径与题面一律不改**

**Storage**：
- 运行时：澄清挂起为 run 级内存对象（挂在既有 `InteractionGate.pending` 内），轮末随 run 释放
- 留档：线程目录 `intent-focus.jsonl`（既有侧车，**只写不读**），新增**两个可选顶层字段**
  `layers` 与 `clarification`；既有 `behaviors[]` / `functions[]` / `concepts[]` 一字不改
- 配置：**无新增 yaml 键**（`intentFocusYamlSchema` 为 `.strict()`，新增键需迁移；
  本特性不需要可配项，澄清挂起时限用代码常量）

**Testing**：
- 后端：Vitest；`npm run gate`（= `typecheck && lint && test:coverage && build`）、
  `npm run test:integration`
- 前端：Vitest；`npm run lint` / `npm run typecheck` / `npm run test:coverage` / `npm run build`
- 判定模型、挂起、SSE 全部以桩注入，**不依赖真实 LLM**
- **测试只在宿主机本地跑**，容器不承担测试（宪章原则三）

**Target Platform**：Linux 容器（部署）/ Windows 本地开发（中文路径，全部走 `node:path`）。

**Project Type**：多端 Web 应用（本特性只动 `agent-backend` + `frontend` 两端）。

**Performance Goals**：
- 系统侧聚焦耗时相对改造前同输入基线增加 ≤ **20%**（SC-007，不含用户在澄清弹窗上的停留时间）
- 澄清挂起期间**不消耗聚焦预算**；挂起时限独立计时（缺省 300 秒，与既有 interaction 同量级）
- 三层结构构建为纯内存 O(领域 + 对象 + 功能)，无新增 IO；候选构造 ≤ 96 × 2 次比较
- 非澄清路径**零额外延迟**（无候选时直接跳过澄清，不产生任何 await）

**Constraints**：
- 单文件 ≤ **500 行**（新增模块目标 ≤ 300 行）
- 新增模块语句覆盖率 ≥ **80%**；前端 `src/api` / `src/composables` / `src/utils` 覆盖率地板不得下调
- 不改 `domain/plan/*`（任务规划）、不改 `domain/next-actions.ts`（卡片）、不改
  `domain/rule-gate/*`（规则闸门）、不改 `domain/scope-guard/*`（权限闸门）
- 不改 `config.yaml` 结构（`intentFocusYamlSchema` 为 `.strict()`）
- 既有 `interaction_request` 事件、`POST /api/threads/:id/interaction` 端点、
  `InteractionDialog.vue`、`useInteractionGate.ts` 行为**零变化**

**Scale/Scope**：
- 澄清候选 ≤ **10 条**（行为全局 top5 + 函数全局 top5）
- 澄清每轮至多 **1 次**
- 三层对象数 ≤ 本体概念总数；功能数 ≤ `max_capabilities`（缺省 96）
- 影响文件：后端 ~18 个（新增 5 / 修改 12 / 配置 1）、前端 ~18 个（新增 11 / 修改 6 / 配置 1）；另新增规格资产 `demo/`（3 个纯静态 demo，供 `quickstart.md` §4.7 与实现阶段参考，不参与构建）

## 宪章检查（Phase 0 前）

*GATE：以下各项必须通过；不通过项 MUST 在「复杂度跟踪」说明。*

| 原则 | 结论 | 说明 |
|---|---|---|
| 一、中文文档与规格驱动 | 通过 | `spec.md`（v0.9）/ `plan.md` / `research.md` / `data-model.md` / `contracts/*` / `quickstart.md` 全中文并含修订记录；**已按宪章待办第 1 项给出存量补测结论**（见「存量补测结论」）；实施时回写 `013` / `016` / `019` / `027` / `028` 的关联口径 |
| 二、代码质量与模块化 | 通过 | 三层结构与澄清逻辑集中在 `domain/intent-focus/layers.ts` / `clarification.ts`（纯函数，无 IO）；挂起复用既有 `domain/interaction-gate.ts`（**不复制第二套挂起实现**）；渲染集中在 `domain/intent-focus/prompt.ts`；前端澄清状态集中在 `composables/useClarificationGate.ts`，组件零业务逻辑。**注释极简**：新增代码只在「计时暂停 / 候选压平 / 事件分流」三处留「为什么」注释 |
| 三、测试完备性 | 通过 | 后端：三层构建、候选构造、选择合并、选择校验均为纯函数 → 各自单测（`tests/unit/` 平铺命名）；新增端点有集成测试（`tests/integration/`）+ **端点 P95 计时验证**（宪章原则五）；`agent-backend` 新增模块覆盖率 ≥ 80%。前端：`IntentClarifyDialog.spec.ts`（属性 / 事件 / 边界）、`useClarificationGate.spec.ts`、`api/clarification.spec.ts`、`api/messages.spec.ts` 补澄清事件解析、`useThreads.spec.ts` 补挂起回填。宿主本地执行。**平台差异风险已登记于复杂度跟踪** |
| 四、无障碍 | 通过 | 复用原生 `<dialog>`（`BaseDialog`）→ 模态焦点约束、Esc 承接；候选为原生 `<input type="checkbox">` + 整行 `<label>`；错误位 `role="alert"`（照 `TermNormalizeDialog.vue:77` 范式，不用既有 `InteractionDialog` 的裸 `<p>`）；倒计时 `aria-live="polite"`；状态不只靠颜色（候选行以**中文标题文本**呈现，倒计时以文本秒数呈现） |
| 五、性能与一致性 | 通过 | 系统侧耗时增量 ≤ 20%（SC-007）；澄清挂起有界（时限 + 并发上限）；三层结果为单次内存替换，无部分提交；澄清选择的写入是**单次原子替换**（一次性并入三层结果，不做增量写盘） |
| 六、依赖治理 | 通过 | **无新增依赖**；不复用 `harness/*`；前端复用既有 `BaseDialog` / `BaseButton` / 原生 `<dialog>` |
| 七、接口契约两侧同改 | 通过 | 新增 SSE 事件 `intent_clarification_request` 与端点 `POST /api/threads/:id/clarification`：**后端 `run-events.ts` / `domain/clarification.ts` / `routes/chat.ts` 与前端 `constants/events.ts` / `api/clarification-types.ts` / `api/clarification.ts` / `api/messages.ts` / `api/types.ts` 同一次改动内完成**；契约文档见 `contracts/intent-clarification.md`。既有 `/interaction` 与 `interaction_request` 契约**不变**；`api/threads.ts` 既有方法**零改动** |
| 八、测试部署简单可控 | 通过 | **两端各自单命令门禁**（`agent-backend` → `npm run gate`；`frontend` → `npm run lint && npm run typecheck && npm run test:coverage && npm run build`）；不新增部署步骤；澄清关闭（聚焦关闭）时与现状零差异 |
| 九、优雅降级与故障可观测 | 通过 | 澄清任一环节失败（挂起异常、候选构造异常、提交校验失败）→ 降级为「不澄清、按只有领域层继续」，**MUST NOT 中断本轮对话**；结构化日志事件 `intent_focus.clarification.*`（发起 / 选择 / 跳过 / 超时 / 中断 / 失败）落入 `src/logging.ts` 的**既有日志通道**；澄清交互明细另落留档 `intent-focus.jsonl` 的 `clarification` 字段（只写不读）；重试与超时均有界 |

## 存量补测结论（宪章待办第 1 项）

宪章文首待办要求：`frontend` 的 `src/api/**`（7 个）与 `src/composables/**`（13 个）共 20 个 0% 模块，
其**补测顺序与范围 MUST 在下一个特性的 `plan.md` 给出结论**。本特性即为该「下一个特性」，结论如下。

| 项 | 结论 |
|---|---|
| 本期是否补测 | **部分补测**。本特性实际改动了 10 个前端模块（既有 5：`api/messages.ts` / `api/types.ts` / `composables/useChatStream.ts` / `composables/useThreads.ts` / `composables/useAppSession.ts`；新建 5：`api/clarification.ts` / `api/clarification-types.ts` / `api/interaction-types.ts` / `composables/useClarificationGate.ts` / `composables/useChatHeartbeat.ts`）——这些模块**属「当次需求实际改动到的模块」**（澄清提交走独立的 `api/clarification.ts`，`api/threads.ts` 零改动），其补测 MUST 随本特性一并交付并计入当次验收（宪章「适用范围与不追溯」：宪章约束作用于本次改动到的模块）。`useChatHeartbeat.ts` 是实施期从 `useChatStream.ts` 抽出静默心跳（后者改完 507 行超 500 上限）时新增的，已随本特性交付同名同目录 spec |
| 本期不补的存量 | `src/api/**` 与 `src/composables/**` 中**本特性未改动**的其余模块（如 `useChatPanel` 等）**维持 0%**，MUST NOT 借本特性发起回溯性补齐专项 |
| 纯类型文件豁免 | `src/api/clarification-types.ts` / `src/api/interaction-types.ts` 为**纯类型声明**（无运行时行为、无可执行分支），按宪章原则三不适用「纯函数模块一一对应测试」；其正确性由 `api/clarification.spec.ts` 与 `api/messages.spec.ts` 的 wire 断言间接覆盖 |
| 是否发起专项 | **否**。宪章「治理 § 适用范围与不追溯」明文 MUST NOT 组织回溯性补齐专项 |
| 顺序（未来若做） | ① `src/composables/useWorkspace*`（三个视图共用、改动最频繁）→ ② `src/api/*` 剩余 5 个（契约面，须与契约文档同改）→ ③ 其余 composables |
| 范围（未来若做） | 只补「当次需求实际改动到的模块」，逐特性携带；MUST NOT 一次性批量补齐 20 个 |
| 触发条件 | 任一后续特性改动上述模块时，该模块的补测 MUST 随该特性一并交付并计入当次验收 |
| 覆盖率地板 | `frontend/vite.config.ts` 的全局阈值（statements 81 / branches 78 / functions 74 / lines 82）**只许上调不许下调**；新增 `src/composables/useClarificationGate.ts` 按既有 `src/composables/useInteractionForm.ts` 范式**首次为 `src/composables/**` 新增单列阈值条目**（80/80/80/80）；新增 `src/api/clarification.ts` 同样纳入 `include: ['src/api/**/*.ts']` 的全局地板，受阈值约束；`src/api/types.ts` 已被 exclude，不受影响 |
| **后端覆盖率门禁（新增模块）** | 宪章「后端核心业务逻辑语句覆盖率 MUST ≥ 80%」在仓库由 `agent-backend/vitest.config.ts` 的 per-file `80/80/80/80` 阈值表落地（已含 `intent-focus/runner.ts` / `prompt.ts` / `record.ts` / `store.ts` 等 9 个域模块）。本特性新增的 **5 个**后端核心域模块 MUST 同样登记单列阈值：`src/domain/clarification.ts`、`src/domain/intent-focus/layers.ts`、`src/domain/intent-focus/clarification.ts`、`src/domain/intent-focus/ontology-index.ts`、`src/domain/intent-focus/clarification-orchestrator.ts`——否则它们只受全局地板 `66/61/65/67` 约束，门禁绿灯但违反宪章 MUST |

## 模块划分

### 新增（`agent-backend`）

```
src/domain/clarification.ts              澄清通用负载：ClarificationOption / ClarificationPayload
                                        + 纯函数 validateClarificationSelection（不含本体语义）
（单测）tests/unit/clarification.spec.ts

src/domain/intent-focus/layers.ts        三层结构的唯一载体：FocusDomain / FocusObject / FocusCapability
                                        / FocusLayers + 纯函数 buildFocusLayers / mergeClarifiedCapabilities
（单测）tests/unit/intent-focus-layers.spec.ts

src/domain/intent-focus/clarification.ts 意图聚焦侧候选构造：行为/函数候选 → 通用 ClarificationOption
                                        + 触发判据 clarificationNeeded
（单测）tests/unit/intent-focus-clarification.spec.ts

src/domain/intent-focus/ontology-index.ts 本体索引装配（从 runner.ts 抽出）：概念 / 行为 / 函数的
                                        本体侧索引构建与查询；使 runner.ts 收敛到 ≤500 行
（单测）tests/unit/intent-focus-ontology-index.spec.ts

src/domain/intent-focus/clarification-orchestrator.ts 澄清阶段编排（从 runner.ts 抽出）：发起挂起 /
                                        落定 / 选择并入 / 计时暂停；不依赖 run-manager 与 HTTP 层
（单测）tests/unit/intent-focus-clarification-orchestrator.spec.ts
```

> 后端单测按仓库既有约定放在 `agent-backend/tests/unit/` 平铺目录（形如
> `intent-focus-layers.spec.ts`），**不**在 `src/` 内同目录放 spec；前端则沿用
> 「组件 / composable / 纯函数与其 spec 同目录」的约定。

约束：
- `domain/clarification.ts` 是**通用**模块：只认 `id / label / description / group / tags / score`，
  **不出现本体、行为、函数等字样**；意图聚焦的领域语义在 `intent-focus/clarification.ts` 压平后传入。
  这样 `run-manager` 校验澄清时**不依赖意图聚焦模块**（低耦合）。
- `intent-focus/layers.ts` 是**三层结构的唯一来源**：领域归属、对象归集、功能归类全在此完成；
  `prompt.ts` 只渲染，不再做归属映射（消除「同一职责两处实现」）。
- 后端单测放在 `agent-backend/tests/unit/` 平铺目录（既有约定：`intent-focus-*.spec.ts`）；
  前端 spec 与被测文件同目录（既有约定）。

### 修改（`agent-backend`）

| 文件 | 改动 | 约束 |
|---|---|---|
| `src/domain/intent-focus/types.ts` | 新增三层类型（`FocusDomain` / `FocusObject` / `FocusCapability` / `FocusLayers`）与 `ClarificationOutcome` | **既有 `CapabilitySelection` / `CapabilityDecision` / `FunctionDecision` / `FocusToolTip` 一字不改**（`selection.ts` / `concept-queries.ts` / `record.ts` 零改动） |
| `src/domain/intent-focus/prompt.ts` | `composeFocusPrompt` 改签名：入参从 `(skills, capabilities, options)` 改为 `(layers, options)`；`renderItem` 改为「领域 → 对象 → 功能」三段渲染；删除 `renderFunctionLine` / `unlinkQuery`（取数行为不再内嵌在函数行里）；裁剪优先级改为「路径行 → 取数行为行 → 函数条目 → 直接行为行」 | 纯渲染器：不再做归属映射、不再读本体；`maxPromptChars` / `PROMPT_PREFIX` 不变；**唯一调用点 `runner.ts`** |
| `src/domain/intent-focus/runner.ts` | 阶段链改为「领域 → 行为 → 功能 → **澄清** → 三层构建 → 发散 → 铸提示 → 落档」；`deadline` 由 `const` 改 `let`（澄清挂起期间暂停计时）；新增澄清发起与选择并入；`planEligible` 改由三层结果判定 | `deadline` 口径：`deadline += pausedMs`（KFR-007）；既有早退分支（开关关闭 / skip / 无配置 / 无技能 / 全批失败 / 低于阈值）的落档与返回**逐条保持不变**；**本文件 MUST 收敛到 ≤ 500 行**（现 731 行）——本体索引装配迁至 `ontology-index.ts`、澄清编排迁至 `clarification-orchestrator.ts` |
| `src/domain/intent-focus/record.ts` | `buildRecordDraft` 新增两个**可选**字段：`layers`（三层快照）与 `clarification`（澄清交互记录） | 新字段一律可选 → `IntentFocusRecordDraft`（`Omit<>` 派生）不破编译；既有 `behaviors[]` / `functions[]` / `concepts[]` / `tool_tip_behaviors[]` 映射**一字不改** |
| `src/domain/intent-focus/store.ts` | `IntentFocusRecord` 新增两个可选顶层字段 | 旧 JSONL 行读回时该键缺席即 `undefined`（`readAll` 不校验），向后兼容 |
| `src/domain/interaction-gate.ts` | `InteractionRequestInput` / `InteractionRequestPayload` 各加**一个可选** `clarification` 负载字段；`InteractionRequestInput` 加可选 `title`（澄清标题）；`snapshot()` 改为**只返回工具类**挂起；新增 `clarificationSnapshot()` | `clarification` 恒缺省时行为与现状**逐字节一致**；`settle` / `expire` / `drain` / 并发上限语义**不动** |
| `src/domain/run-impl.ts` | `gate.onCreated` 按 `payload.clarification` 是否存在分流 SSE 事件类型（`interaction_request` / `intent_clarification_request`），澄清事件负载映射为专用 wire 形状 | 工具确认事件的负载**不变** |
| `src/domain/run-events.ts` | `SsePayload` 新增 `intent_clarification_request` | 既有事件类型不动 |
| `src/domain/run-manager.ts` | 新增 `resolveClarification(threadId, id, action, selected)` 与 `pendingClarificationOf(threadId)` | 与 `resolveInteraction` **并列**、不复用其 schema 校验路径（澄清的选择语义不是工具参数） |
| `src/routes/chat.ts` | 新增 `POST /api/threads/:id/clarification`（strict body、独立错误码） | 既有 `/interaction` 端点**零改动** |
| `src/routes/threads.ts` | 线程详情新增 `pending_clarification` | 既有 `pending_interaction` 语义不变（工具类） |
| `src/logging.ts` | 在**既有**日志通道输出澄清六态结构化事件 `intent_focus.clarification.*`（发起 / 选择 / 跳过 / 超时 / 中断 / 失败），每条携带 `req_id`、线程 id、数字人 id 与结局 | MUST NOT 新增日志框架或新依赖；失败 MUST NOT 静默吞掉（KFR-005） |
| `vitest.config.ts` | 为 5 个新增后端域模块登记单列覆盖率阈值 `80/80/80/80` | 全局地板**只许上调不许下调**（宪章 L88-89） |

**不改动**：`src/domain/plan/*`、`src/infra/plan-orchestrator.ts`、`src/infra/agent-factory.ts`、
`src/domain/next-actions.ts`、`src/domain/rule-gate/*`、`src/domain/scope-guard/*`、
`src/config.ts`、`src/domain/soul.ts`、`src/domain/skill-header.ts`、`src/domain/ontology-*.ts`。

### 新增（`frontend`）

```
src/api/clarification-types.ts         澄清 wire 类型：ClarificationOption / IntentClarificationRequestData
                                        / IntentClarificationSnapshot / ClarificationSubmitRequest
                                        / ClarificationSubmitResponse（snake_case 逐字段手写）

src/api/clarification.ts                 澄清提交客户端（createClarificationApi(client).submitClarification）
src/api/clarification.spec.ts            同名单测

src/api/interaction-types.ts             从 api/types.ts 迁出的既有 interaction wire 类型
                                        （InteractionRequestData / InteractionSnapshot
                                        / InteractionSubmitRequest / InteractionSubmitResponse）
                                        —— types.ts 以 export type 重导出，既有导入方零改动

src/composables/useClarificationGate.ts   澄清状态闸门：pendingClarification / submitClarification
                                        / skipClarification / restoreClarification
src/composables/useClarificationGate.spec.ts  同名单测

src/composables/useChatEscape.ts          从 ChatPanel.vue 抽出的 Esc 中断瀑布（唯一目的是让该文件
                                        回到 ≤ 500 行，优先级顺序逐条不变）
src/composables/useChatEscape.spec.ts     同名单测

src/components/chat/IntentClarifyDialog.vue   澄清弹窗（多选候选 + 跳过）
src/components/chat/IntentClarifyDialog.spec.ts  同名单测

src/components/chat/chat-panel.css       从 ChatPanel.vue 外置的 scoped 样式
                                        （以 <style scoped src="./chat-panel.css"> 引入）
```

> 前端 spec 与被测文件**同目录**（既有约定：`src/api/term-normalize.spec.ts`、
> `src/composables/useInteractionGate.spec.ts`、`src/components/chat/RulePickerDialog.spec.ts`）。

### 修改（`frontend`）

| 文件 | 改动 | 约束 |
|---|---|---|
| `src/constants/events.ts` | 新增 `INTENT_CLARIFICATION_REQUEST: 'intent_clarification_request'` | 既有常量不动 |
| `src/api/types.ts` | `ThreadDetail` 加 `pending_clarification`；既有 interaction 四件套迁至 `src/api/interaction-types.ts` 并以 `export type` 重导出 | **wire 一律 snake_case**（仓库无自动转换器，逐字段手写）；澄清类型**MUST NOT** 定义在本文件（见 `clarification-types.ts`）；本文件行数 MUST ≤ 500（现 502） |
| `src/api/messages.ts` | `decodeStreamEvent` 新增 `intent_clarification_request` 分支 | 既有分支不动；候选解析失败（非法结构）→ 整条丢弃返回 `null`，不产生半截弹窗 |
| `src/api/threads.ts` | **零改动** | 澄清提交走独立的 `src/api/clarification.ts`；`ThreadDetail.pending_clarification` 类型在 `src/api/clarification-types.ts`（经 `types.ts` 重导出） |
| `src/composables/useChatStream.ts` | 新增 `pendingClarification` ref；SSE 分支；`reset` / 终局 / 网络错误 / `stop` 清理；心跳「挂起期不判 stalled」判断纳入澄清 | **不与 `pendingInteraction` 混用**（两个独立 ref，两类弹窗互斥出现）；澄清分支 MUST 委托 `useClarificationGate`；本文件行数 MUST ≤ 500（现 471） |
| `src/composables/useThreads.ts` | `refresh()` 时回填 `pendingClarification`（断连恢复） | 既有 `pendingInteraction` 回填不动 |
| `src/composables/useAppSession.ts` | 注入 `submitClarification` 依赖 | 既有注入不动 |
| `src/components/chat/ChatPanel.vue` | 挂载 `IntentClarifyDialog`（`v-if="pendingClarification"`）；`<style scoped>` 外置为 `chat-panel.css`；Esc 中断瀑布抽为 `useChatEscape.ts` | 既有 `InteractionDialog` / `TermNormalizeDialog` 挂载不动；两类弹窗互斥（澄清挂起期不会有工具确认）；弹窗内部逻辑 MUST NOT 写入本文件；本文件行数 MUST ≤ 500（现 568） |
| `src/vite.config.ts` | 为 `src/composables/useClarificationGate.ts` 登记单列阈值 `80/80/80/80` | 全局地板**只许上调不许下调** |

**不改动**：`src/components/chat/InteractionDialog.vue`、`src/composables/useInteractionGate.ts`、
`src/components/common/BaseDialog.vue`、`src/components/common/BaseButton.vue`、
`src/api/threads.ts` 既有方法、`src/composables/useChatPanel.ts` 的发送主流程。

## 关键设计决策

| 决策 | 结论 | 理由 |
|---|---|---|
| 澄清挂起通道 | **复用 `InteractionGate`**，加可选 `clarification` 负载 + `onCreated` 事件分流 | 挂起机制（超时 / 并发上限 / 幂等落定 / drain 中断收尾）在 `domain/interaction-gate.ts` 已是唯一实现；复制一份即违反宪章原则二「同一职责唯一来源」。可选字段恒缺省时既有链路行为零变化 |
| 澄清提交端点 | **新增 `POST /api/threads/:id/clarification`**，不改 `/interaction` | 既有端点按工具 `schema` 终验 `args`，而澄清的 `args` 是「候选标识集合」，语义错位；独立端点让 wire 自洽、错误码独立，且**既有契约零变更**（原则七里「不改」是最强的保护） |
| 跳过（pass）的落点 | 映射为 gate 的 `reject` 结局（`reason: 'user'`） | gate 已有三态 `submit / reject / expired`；`reject` 与 `expired` 都不带用户选择 → 后端一律按「无澄清选择」处理（跳过），零新增结局态 |
| 三层结构的载体 | **新建 `FocusLayers`**，`CapabilitySelection` 保持原样 | `CapabilitySelection` 是「行为 / 函数 / 取数行为」三数组，表达不了「对象」层；加字段会让它同时承担两件事。代价是一次纯函数映射 |
| 三层表示的产出点 | `composeFocusPrompt` 改为**纯渲染器**，任务规划侧零改动 | 规划侧 `renderFocus(focusPrompt)` 消费字符串；三层在字符串里成型即两处一致（SC-005），无需改 `domain/plan/*`（降低回归面） |
| 取数行为的归位 | 作为**功能层的行为条目**，按其 `concept` 归入对象；不再内嵌在函数行里 | 三层表示下「对象 → 行为 / 功能」是同层并列；内嵌 `→ 行为名` 会形成「功能里挂功能」的错位。连带删除 `renderFunctionLine` / `unlinkQuery` |
| 裁剪优先级 | 路径行 → 取数行为行 → 函数条目 → 直接行为行（与现状同序） | 规格 FR-035 措辞（「功能层条目」与「行为层条目」重叠）在本计划中收敛为现状同序口径，并**回写 spec FR-035**（v0.5 措辞澄清） |
| 候选的通用形状 | `ClarificationOption { id, label, description?, group?, tags?, score? }` | 前端组件与后端校验都**不认识本体**：类别 / 读写 / 对象由 `tags` 承载，`group` 承载所属本体。本体语义在 `intent-focus/clarification.ts` 压平时一次性完成。**展示层只渲染 `label`（中文标题）**：`description` / `group` / `tags` / `score` 只留在数据层（排序、留档、排障），MUST NOT 渲染（FR-018 / SC-010 / SC-012）；前端类型只声明 `id` + `label` |
| 澄清弹窗的界面文案 | 标题固定「请问你想聚焦哪方面信息（可多选）」；候选行**只呈现中文标题**；展示**剩余时间倒计时**（逐秒更新，归零按跳过收尾） | 用户指定（spec v0.7 / v0.8、`## Clarifications` Session 2026-12-01）。类别 / 所属对象 / 所属本体 / 得分都是模型侧结构，摆在选择列表里只增加业务用户的认知负担；用户勾选后关联对象与所属领域由系统自动并入三层结构（FR-022），用户无需预先判断；得分另见 FR-018。数据层字段全部保留在留档 `clarification.candidates[]`，事后可查 |
| 「至少选一个」的校验 | 前端 `disabled` + 后端 `validateClarificationSelection` 终验 | 前端拦体验，后端拦正确性；后端失败返回 400 且**挂起保持、可重提**（照既有 `SCHEMA_VALIDATION_FAILED` 语义） |
| 澄清挂起时限 | **代码常量** 300 秒，与既有 interaction 同量级；**不新增 yaml 键** | `intentFocusYamlSchema` 是 `.strict()`，新增键须同步改 `config.yaml` 并给迁移报错；规格未要求可配。澄清时限与聚焦预算是两件事（FR-048） |
| 聚焦预算的暂停 | `deadline` 由 `const` 改 `let`，澄清前后取时差并 `deadline += pausedMs` | 落实 KFR-007「以系统侧实际耗时计量」；澄清发生在能力判分之后（触发条件要求「对象与功能均为空」这一判定结果），此后仅剩纯内存的发散与铸提示，实际影响面小，但口径必须正确 |
| 澄清时点 | 能力判分**之后**、发散与铸提示**之前** | 触发条件依赖「对象与功能均为空」的判定结果，不可能更早；此时澄清选中的行为尚未参与发散，故澄清必须先于发散 |
| 澄清选中的行为参与发散 | **参与**（作为直接命中行为进入发散起点） | FR-022 定义用户选择即「直接命中」；FR-034 规定发散起点 = 直接命中行为所属对象，两者自洽 |
| 留档形态 | 新增**两个可选顶层字段** `layers` / `clarification`；既有字段一字不改 | `IntentFocusRecord` 是写盘契约，既有消费者（测试、`bom-service/report.py`）不能被打扰；新字段承载新语义，不复用旧字段（避免双来源） |
| 断连恢复 | 线程详情新增 `pending_clarification`，前端 `useThreads.refresh()` 回填 | 与既有 `pending_interaction` 的恢复机制对齐；否则刷新页面后用户永远看不到挂起的澄清 |

## 复杂度跟踪

| 项 | 说明 | 处理 |
|---|---|---|
| `interaction-gate.ts` 承载两类挂起 | 工具确认与意图澄清共用一套挂起机制 | 用**可选负载字段**区分；`snapshot()` 按类型分流（工具类走既有路径，澄清类走新方法）。既有语义逐条不动；`clarification` 恒缺省时行为等价 |
| `run-impl.ts` 的事件分流 | 一个 `onCreated` 要发两种事件 | 分流判断只有一处（`payload.clarification` 真值），两行代码；不引入新抽象层 |
| `prompt.ts` 渲染器重写 | 旧的「归属映射 + 渲染」合一，改为纯渲染 | 归属映射迁到 `layers.ts`（单一来源）；`prompt.ts` 净减行数。旧 `PromptItem` / `BehaviorLine` / `FunctionLine` / `ownerByOntology` 一并删除 |
| `runner.ts` 阶段链变长 | 新增「澄清」阶段 + 计时暂停 | 澄清逻辑抽到 `intent-focus/clarification.ts`（候选构造）+ `intent-focus/clarification-orchestrator.ts`（挂起发起 / 落定 / 并入 / 计时暂停），`runner.ts` 只做编排调用；计时暂停抽成 3 行局部逻辑 |
| `runner.ts` **存量 731 行，已超宪章 500 行上限 46%**（2026-11-30 实测，非「接近」） | 阶段链 + 澄清编排会继续推高；宪章 L60「MUST NOT 新增或保留超过 500 行的 `.ts` 文件；超限 MUST 按『拆子组件 / 抽 `useXxx` / 抽纯函数』三种方式之一拆分」 | **本特性 MUST 借机拆分**（宪章「改动即修」，不违反「不追溯存量」）：把「本体索引装配」抽为 `intent-focus/ontology-index.ts`、「澄清编排」抽为 `intent-focus/clarification-orchestrator.ts`，使 `runner.ts` 收敛到 **≤ 500 行**；澄清编排逻辑落在新模块，runner 只留编排调用。**拆分前 MUST 先记录 `runner.ts` 行数基线（731），拆分后 MUST ≤ 500** |
| 新增第 5 条 SSE 事件 `intent_clarification_request` | 前端流式状态多一个 ref | 只加一个事件分支，复用既有 SSE 通道与断线处理；MUST NOT 引入新端点轮询。事件频率 = 每轮至多 1 次 |
| 新增 1 个 HTTP 端点 | 澄清提交 | 端点为纯幂等落定（无业务副作用），P95 ≤ 500ms 目标由「不落盘、不查库」天然满足 |
| `types.ts` 增长 | 三层类型 + 澄清类型 | 三层类型集中在 `intent-focus/types.ts`（既有文件已 206 行，增后仍在 500 行内）；澄清通用类型独立成 `domain/clarification.ts` |
| `frontend/src/api/types.ts` **存量 502 行，已超宪章 500 行上限** | 本特性要在此文件加 `ThreadDetail.pending_clarification` 字段 | 宪章 L60「MUST NOT 新增或保留超过 500 行的文件」+「改动即修」：澄清类型 MUST 独立成 `frontend/src/api/clarification-types.ts`，MUST NOT 继续加长 `types.ts`；`types.ts` 只做 `import type` 重导出。为守住 500 行，本特性把既有 interaction 四件套迁至 `frontend/src/api/interaction-types.ts`（`export type` 重导出，既有导入方零改动），迁出后本文件 MUST ≤ 500 行 |
| `frontend/src/components/chat/ChatPanel.vue` **存量 568 行，已超宪章 500 行上限** | 本特性要在此文件挂载澄清弹窗 | 同上：澄清弹窗 MUST 独立成组件（本已是 `IntentClarifyDialog.vue`），`ChatPanel.vue` 只加挂载 + 依赖注入，MUST NOT 把弹窗内部逻辑写进 `ChatPanel.vue`；并在本特性内降到 ≤ 500 行——手段：① `<style scoped>` 外置为 `frontend/src/components/chat/chat-panel.css`（`<style scoped src="./chat-panel.css">`，样式逐条不变）；② Esc 中断瀑布抽为 `frontend/src/composables/useChatEscape.ts`（优先级顺序逐条不变） |
| 澄清提交的幂等 | 重复提交同一选择 | 复用 gate 的 `settle` 幂等（已落定返回首次结果）；后端 MUST NOT 重复并入聚焦点（`applyClarification` 在 runner 内一次性合并，不存在二次应用路径） |
| Windows / Linux 平台差异（宪章原则三 MUST 登记） | 本体 yaml 读取、中文路径、CRLF 影响对象标题与候选 label | 沿用 `016`/`019`/`020`/`021` 既有口径：一律**内存比较前归一**（`normalizeName` / `normalizeOpType`），不依赖目录名大小写；不新增平台相关分支。被否决方案：改为大小写敏感匹配——本体 yaml 与 MCP 注册名不一致时会漏掉行为，安全代价更高 |
| 前后端 wire 转换 | 仓库无自动 camelize/snakeize 工具 | 新增 wire 字段一律**逐字段手写映射**，与既有 `api/messages.ts` / `api/types.ts` 同风格；不引入转换库（原则六） |

## 阶段划分

| 阶段 | 交付 | 可独立验收 |
|---|---|---|
| P1 | `domain/clarification.ts`（通用负载 + 校验）+ `intent-focus/layers.ts`（三层结构）+ 各自单测 | 纯函数，无 IO，可穷举 |
| P2 | `intent-focus/types.ts` 三层类型 + `intent-focus/prompt.ts` 改三层渲染 + 单测 | 给定三层结构 → 断言渲染文本 |
| P3 | `intent-focus/clarification.ts`（候选构造 + 触发判据）+ 单测 | 给定判定结果 → 断言候选清单（≤10 条、全局 top5、中文标题） |
| P4 | `intent-focus/runner.ts` 编排（阶段链 + 计时暂停 + 选择并入）+ **拆分 `ontology-index.ts` / `clarification-orchestrator.ts`（runner.ts 收敛到 ≤500 行）** + `record.ts` / `store.ts` 留档扩展 | 桩判定 + 桩挂起 → 断言三层结果与留档；行数基线 731 → ≤500 |
| P5 | 挂起链路（`interaction-gate.ts` 可选负载 / `run-impl.ts` 事件分流 / `run-events.ts` / `run-manager.resolveClarification` / `routes/chat.ts` 端点）+ `src/logging.ts` 的澄清事件埋点 + 集成测试 | 端点集成测试：提交 / 跳过 / 超时 / 中断 / 非法选择 |
| P6 | 前端（`api/clarification-types.ts` / `api/interaction-types.ts` / `api/clarification.ts` / `api/types.ts` / `api/messages.ts` / `useClarificationGate.ts` / `useChatStream.ts` / `useThreads.ts` / `useAppSession.ts` / `useChatEscape.ts` / `IntentClarifyDialog.vue` / `ChatPanel.vue` / `chat-panel.css`）+ 各自 spec；**澄清类型 MUST NOT 继续加长已超限的 `api/types.ts`（502 行）**；`ChatPanel.vue` 在本阶段收敛到 ≤ 500 行 | 组件测试 + composable 测试 + 事件解析测试 |
| P7 | 两端门禁全绿 + **新增后端域模块登记 80/80/80/80 单列覆盖率阈值** + 性能实测（系统侧耗时增量 ≤ 20%）+ 规格回写（`spec.md` v0.9 及实现期增量）+ **新增端点 P95 计时验证** + **跨侧边界核对（admin 两侧零改动）** | 达标后可上线 |

> 与 `tasks.md` 的阶段对应（任务级细化见 `tasks.md`）：
> P1~P2 → `tasks.md` Phase 2~3（Foundational + US1）；P3 → Phase 6 起（US4 的候选构造）；
> P4 → Phase 3~5（US1 / US2 / US3 的编排、归集与拆分）；P5 → Phase 6 后端段；
> P6 → Phase 6 前端段与 Phase 7；P7 → Phase 8~9。

## 验收前置条件

1. P1 ~ P4 的纯函数单测全绿（不依赖任何 IO 桩）
2. 桩判定模型能模拟四类结果：行为与函数均过阈值 / 均不过阈值 / 部分过阈值 / 判分全批失败
3. 桩挂起能模拟四类结局：提交选择 / 跳过 / 超时 / 中断（drain）
4. 本地存在至少一个**本体 skill** 且其本体非空（否则澄清路径不可达，无法验收）
5. `frontend` 与 `agent-backend` 的既有聚焦 / 发散 / 卡片 / 规划相关测试在改造前**全绿**（作为回归基线）

---

## 宪章检查（Phase 1 设计后复核）

设计产出（`research.md` / `data-model.md` / `contracts/` / `quickstart.md`）落地后**重新逐条复核**，
结论：**九条原则全部仍然通过**，无新增违例。以下为设计阶段新出现的、需重点复核的四项：

| 原则 | 设计后复核结论 | 依据 |
|---|---|---|
| 二、代码质量与模块化 | 通过 | 三层结构唯一载体 `intent-focus/layers.ts`；澄清通用负载 `domain/clarification.ts` 不含本体语义（IC-003）；`run-manager` 不 import 意图聚焦模块（IC-004）；挂起机制零复制（IC-005）；`prompt.ts` 由「组装 + 渲染」退化为纯渲染，净减行数 |
| 三、测试完备性 | 通过 | 后端新增 **5 个**模块各有单测（`tests/unit/clarification.spec.ts`、`tests/unit/intent-focus-layers.spec.ts`、`tests/unit/intent-focus-clarification.spec.ts`、`tests/unit/intent-focus-ontology-index.spec.ts`、`tests/unit/intent-focus-clarification-orchestrator.spec.ts`），既有 `intent-focus-prompt` / `intent-focus-runner` / `interaction-gate` 单测扩展；澄清六态日志埋点另立 `tests/unit/intent-focus-clarification-logging.spec.ts`；端点有集成测试（`tests/integration/`，`quickstart.md` §3 列出 8 个场景）；前端组件 / composable / api 各有 spec。**声明待落地项**：单文件覆盖率以 `npm run gate` 实测为准，低于 80% 即在实现阶段补齐 |
| 七、接口契约两侧同改 | 通过 | 新增 1 事件 + 1 端点 + 1 线程详情字段 + 2 留档字段，四项均有前后端对应落点（`contracts/README.md` §1 契约总表逐项列出）；`interaction_request` 与 `/interaction` 契约**零变更** |
| 九、优雅降级与故障可观测 | 通过 | 降级链路已闭环：候选构造失败 / 挂起异常 / 提交校验失败 → 一律降级为「不澄清、按只有领域层继续」，不中断对话（契约 C-5）；`clarification.outcome` 四态可观测；`wait_ms` 可观测等待时长 |

**设计阶段新识别并已处置的宪章相关风险**：

| 风险 | 处置 |
|---|---|
| 「同一职责两处实现」——三层归属映射可能同时出现在 `layers.ts` 与 `prompt.ts` | IC-001 明确归属映射只在 `layers.ts`；`prompt.ts` 只渲染 |
| 「同一职责两处实现」——候选「至少选一个」校验可能同时在前端与后端各写一套规则 | 规则**只有一份**（后端 `validateClarificationSelection`）；前端只做同源的按钮禁用与提示文案，不另立判定逻辑 |
| 「不追溯存量」——可能借本特性重构 `runner.ts` / `prompt.ts` 的存量结构 | 明确**不重构**：增量逻辑全部落在新模块；`runner.ts` 只加编排调用；`prompt.ts` 只改签名与渲染形态 |
| 「平台差异 MUST 登记」（原则三） | 已在「复杂度跟踪」登记：对象 / 行为名一律内存归一后比较，不依赖目录名大小写 |

**GATE 复核结论**：无未解释的违例，可进入 `/speckit.tasks`。
