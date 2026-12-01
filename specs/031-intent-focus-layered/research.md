# 研究与选型记录：意图聚焦分层组织与意图澄清（031）

- **日期**：2026-11-30
- **规格**：[spec.md](./spec.md)
- **计划**：[plan.md](./plan.md)
- **说明**：本文件记录 `/speckit.plan` Phase 0 的技术选型。每项按「决策 / 理由 / 被否决的替代方案」三段式
  登记。所有决策均以**不破坏既有功能**与**高内聚低耦合**为第一优先级。

## R-001 澄清挂起通道：复用 `InteractionGate` vs 新建独立闸门

**背景**：意图澄清需要一个「挂起 → 等待用户 → 落定」的通道。仓库已有两套可参考的挂起 / 交互机制：
`domain/interaction-gate.ts`（工具调用确认，run 级内存挂起）与「发送前预检」模式
（`routes/term-normalize.ts` + 前端 `useTermNormalize.ts`）。

**决策**：**复用 `InteractionGate`**，以**可选负载字段** `clarification` 区分两类挂起；
`RunImpl.gate.onCreated` 按该字段是否存在分流 SSE 事件类型。

**理由**：
1. 挂起机制本身（超时定时器、并发上限 FIFO 排队、幂等 `settle`、`drain` 中断收尾、`dispose` 清理）
   是**同一份职责**。复制一份即触犯宪章原则二「同一职责 MUST 只有一处实现」。
2. `clarification` 是可选字段，工具确认路径上恒为 `undefined` → 既有 payload、既有事件、
   既有前端组件、既有端点的行为**逐字节不变**。
3. 澄清挂起与工具确认挂起在**同一 run、同一个 gate** 内，天然互斥（同一时刻只挂一个），
   不会出现「两个弹窗同时挂起」的竞态。

**被否决的替代方案**：

| 替代方案 | 否决理由 |
|---|---|
| 新建 `ClarificationGate`（独立类） | 需重写超时 / 并发 / 幂等 / drain 四套机制（约 100 行），直接触犯原则二「唯一来源」；且两套 gate 的 `pending` 生命周期需额外对齐 |
| 发送前预检（前端先调端点再发送） | 规格 Clarifications Q1 已明确否决：候选得分只有判分完成后才有，预检要么重复判分（判定模型调用翻倍）、要么缓存判分结果（引入跨请求状态与失效口径） |
| 复用 `/interaction` 端点并把选择塞进 `args` | 既有端点按工具 `schema` 终验 `args`，而澄清的 `args` 是「候选标识集合」，语义错位；且会污染既有端点契约（原则七要求契约两侧同改，不改是最强保护） |

## R-002 澄清提交端点：独立端点 vs 复用 `/interaction`

**决策**：新增 `POST /api/threads/:id/clarification`，body `{ clarification_id, action, selected? }`，
错误码独立（`CLARIFICATION_NOT_FOUND` / `CLARIFICATION_EXPIRED` / `CLARIFICATION_INVALID`）。

**理由**：
1. 既有 `/interaction` 的语义是「确认某次工具调用的参数」，其终验依赖挂起时登记的 `schema`；
   澄清没有 schema，校验规则是「选择集 ⊆ 候选集 且 |选择集| ≥ min_select」——两套校验规则不同源。
2. 独立端点让 wire 契约自解释：前端不需要「把候选数组塞进 args 再让服务端猜这是什么」。
3. 既有端点的 body schema 是 `additionalProperties: false` 的 strict 对象，
   复用它必须扩字段 → 改动了既有契约。

**被否决的替代方案**：复用 `/interaction` 并在 `args` 里塞 `{ selected: [...] }`。
否决理由同上第 1、3 条；额外风险是 `validateInteractionArgs` 会用工具 schema 校验澄清参数，
一旦两套语义混用，错误码会误导用户（「参数校验失败」实为「请至少选一项」）。

## R-003 跳过的映射：复用 `reject` 结局 vs 新增结局态

**决策**：跳过（pass）映射为 gate 既有的 `{ kind: 'reject'; reason: 'user' }`。

**理由**：
1. gate 的三态 `submit / reject / expired` 已覆盖「用户给了选择 / 用户没给选择 / 超时没给选择」
   三种情形——**跳过与超时在业务上等价**（都不带用户选择）。
2. `drain()`（用户停止 / 断连）落定的也是 `reject / aborted` → 规格 FR-024「中断按跳过处理」
   **零额外代码**即天然满足。
3. 新增第四种结局态要同步改 `InteractionOutcome` 联合类型、`settle` 的入参联合、
   `run-manager` 的映射、前端 `submit` 动作枚举——为一个语义等价的场景扩一条状态机。

**被否决的替代方案**：新增 `{ kind: 'skip' }` 结局态。否决理由：与 `reject` 在业务上无差别，
却让状态机多一条分支与一条前端动作。

## R-004 三层结构的载体：新建 `FocusLayers` vs 扩 `CapabilitySelection`

**决策**：新建 `FocusLayers`（`domain/intent-focus/layers.ts`），`CapabilitySelection` 保持原样。

**理由**：
1. `CapabilitySelection` 的三个数组是「行为 / 函数 / 取数行为」——按**候选类别**切分，
   表达不了「对象」这一**层级**。硬塞 `objects` 字段会让它同时承担「类别视图」与「层级视图」两件事。
2. 保持 `CapabilitySelection` 原样 ⇒ `selection.ts` / `concept-queries.ts` / `record.ts` 的既有映射
   **零改动**，`selection.ts` 与 `concept-queries.ts` 的既有测试**零回归**。
3. `FocusLayers` 成为三层语义的**唯一载体**：领域归属、对象归集、功能归类全在 `buildFocusLayers` 完成；
   `prompt.ts` 退化为纯渲染器，消除「归属映射」在两处实现（原则二）。

**被否决的替代方案**：在 `CapabilitySelection` 上加 `objects` 字段并在 `prompt.ts` 里做归集。
否决理由：第 1、2 条；且 `prompt.ts` 会同时承担「数据组装」与「渲染」两责。

## R-005 三层表示的渲染形态

**决策**：领域块内先列对象块（每个对象块列出其下的行为与函数条目），无对象的功能条目直接挂在领域块下，
对象块标题固定为「对象」；行为条目带读写类别前缀，函数条目不带。

**目标文本形态**（示意，`↵` 为换行）：

```
技能 订单调度 → 本体 订单调度（ontology_id=order_scheduling）

对象 采购订单（PurchaseOrder）
· 写行为：提交采购订单 submit_purchase_order
· 函数：计算采购总金额 calc_purchase_amount

对象 库存（Stock）
· 读行为：查询库存 query_stock

图路径（上游 1 跳；→/← 为本体边方向，按从左到右即本轮路径）
……
```

**理由**：
1. 规格 FR-028 要求「领域 → 对象 → 功能」三层，FR-029 要求「无对象的功能条目直接挂在所属领域之下，
   MUST NOT 生成空对象条目」——文本形态必须同时满足这两条。
2. 读写类别（FR-030）用文字前缀而非图标 / 颜色：状态不只靠颜色传达（宪章原则四）。
3. 保留既有的「中文标题 + 英文标识名」拼接（`label(title, name)`）：模型既能读懂中文语义，
   又能拿到与本体 yaml 一致的标识名去拼工具名。

**被否决的替代方案**：

| 替代方案 | 否决理由 |
|---|---|
| 每层用编号缩进（`L1/L2/L3`） | 对模型友好但对人不可读；规格要求的是「可辨识的层级」，缩进已足够表达 |
| 保留「关键行为 / 关键函数」两段并在段内列对象 | 仍是两段并列，不是三层；规格 D1 已定「取代而非并存」 |
| 沿用现状函数行内嵌 `→ 取数行为名` | 「功能里挂功能」层级错位；且裁剪时需要额外的悬空引用清理（`unlinkQuery`）。改为取数行为独立成条后，该逻辑可整体删除 |

## R-006 澄清候选的负载形状：通用选项 vs 本体语义直传

**决策**：通用形状 `ClarificationOption { id, label, description?, group?, tags?, score? }`，
定义在 `domain/clarification.ts`（**不含本体语义**）；本体语义在
`domain/intent-focus/clarification.ts` 压平时一次性完成。

**理由**：
1. 前端弹窗组件与后端落定校验都**不需要知道本体**：组件只渲染「标题」一条文本
   （spec v0.8：候选行只呈现中文标题，`description` / `group` / `tags` / `score` 仅留在数据层）；
   校验只需要「候选 id 集合 + 最小选择数」。→ 低耦合。
2. `run-manager.resolveClarification` 若直接 import 意图聚焦模块，会把「运行期挂起编排」与
   「意图聚焦领域」绑死；通用负载让 `run-manager` 只依赖 `domain/clarification.ts`。
3. 通用形状仍要携带类别 / 读写 / 所属本体 / 所属对象（`label` = 中文标题、`description` = 英文标识名、
   `group` = 所属本体名、`tags` = `['写行为' | '读行为' | '函数', '对象：X']`），
   但它们的**用途是留档与排障**（`clarification.candidates[]`）、以及勾选后的对象补全（FR-022），
   不是弹窗展示项（展示口径由 FR-018 / SC-010 约束）。

**被否决的替代方案**：直接把 `ClarificationCandidate`（含 `ontology_id` / `op_type` / `object_name`）
定义在 `intent-focus/` 并让 `run-manager` 依赖它。否决理由：第 2 条——运行期编排层不应知道本体。

## R-007 候选排序与 top5 的实现口径

**决策**：合并所有命中本体 skill 的已判分候选，行为按得分降序取全局前 5、函数按得分降序取全局前 5；
得分相同保持判分原序；候选总数 ≤ 10。

**理由**：
1. 规格 Clarifications Q2 已拍板「全局 top5+top5，不按本体分组」。
2. 判分原序即 `CapabilityCandidate.index`（与 `selection.ts` 的 `byScoreThenIndex` 同款口径），
   排序规则与既有筛选**同一套**（宪章原则二「同一规则唯一来源」）。
3. 候选来自**已判分**条目：判分失败或得分缺失的条目没有分数，不能进候选（规格 FR-016）。

**被否决的替代方案**：按本体分组各取 top5。否决理由：规格已否决；且多本体时列表长度随本体数膨胀，
用户面对的是「本轮该聚焦什么」而非「每个本体各聚焦什么」。

## R-008 聚焦预算的暂停：顺延截止点 vs 独立时钟对象

**决策**：`runner.ts` 的 `deadline` 由 `const` 改 `let`；澄清挂起前后取时差，
`deadline += pausedMs`（挂起结束后再继续用）。

**理由**：
1. 落实规格 KFR-007「以系统侧实际耗时计量，MUST NOT 以墙钟时间直接扣减」。
   `deadline += pausedMs` 等价于「挂起期间暂停计时、恢复后顺延」——恢复后的截止点
   = 暂停前的剩余预算 + 挂起后经过的时间，与 KFR-007 的表述逐字对齐。
2. 现状 `deadline` 已是「绝对时刻」语义（`startedAt + timeoutMs`），
   改为可顺延的绝对时刻是最小改动；引入独立时钟对象会波及 `batch-decider` / `rewrite` 的签名。

**被否决的替代方案**：

| 替代方案 | 否决理由 |
|---|---|
| 引入 `FocusClock` 对象统一管理预算 | 更「干净」，但要改 `batch-decider.decideAll` / `rewrite` 的入参签名，牵动面从 1 个文件扩到 4 个；收益（可测试性）可由 `runner` 已有的 `now` 注入桩获得 |
| 把澄清超时也并入聚焦预算 | 直接违反规格 FR-048（挂起时限 MUST 独立计时） |

**澄清时点的连带结论**：澄清发生在**能力判分之后**（触发条件要求「对象与功能均为空」这一判定结果，
不可能更早），此后仅剩纯内存的发散与铸提示（现状即不受 `deadline` 约束）。
因此预算暂停的实际影响面很小，但口径仍 MUST 正确——否则将来任一阶段新增 deadline 消费方即会踩坑。

## R-009 断连恢复：`pending_clarification` 回填

**决策**：线程详情响应新增 `pending_clarification`（`InteractionSnapshot` 的同构形状，
但负载为澄清专用），前端 `useThreads.refresh()` 回填到 `pendingClarification` ref。

**理由**：
1. 既有 `pending_interaction` 已建立「刷新页面后恢复挂起弹窗」的机制（`routes/threads.ts:168`
   → `runManager.pendingInteractionOf` → `useThreads.ts:152`）。澄清若不恢复，
   用户刷新后永远看不到挂起的澄清，且挂起会一直等到超时——体验断裂。
2. `gate.snapshot()` 现状返回**第一个 waiting** 条目。澄清与工具确认共处一个 map 后，
   必须按类型分流：`snapshot()` 只返回工具类（保持既有语义不变），新增
   `clarificationSnapshot()` 只返回澄清类。否则挂起澄清时 `pending_interaction`
   会返回澄清负载，**破坏既有契约**。

**被否决的替代方案**：不做断连恢复。否决理由：第 1 条——挂起等超时是明确的体验缺陷，
且规格 FR-024 要求「中断按跳过收尾」，而断连后 run 仍在，语义上并未中断。

## R-010 留档的扩展方式：新增顶层字段 vs 复用既有字段

**决策**：新增**两个可选顶层字段** `layers`（三层快照）与 `clarification`（澄清交互记录）；
既有 `behaviors[]` / `functions[]` / `concepts[]` / `tool_tip_behaviors[]` 的映射**一字不改**。

**理由**：
1. `IntentFocusRecord` 是写盘契约，既有消费者（后端测试、`bom-service/report.py`）不能被打扰。
2. `IntentFocusRecordDraft` 由 `Omit<IntentFocusRecord, ...>` 派生 → 新增**必填**字段会让
   `buildRecordDraft` 的所有调用点编译失败；用**可选**字段规避（`store.ts` 的 `readAll`
   不校验，旧行读回时该键缺席即 `undefined`，向后兼容）。
3. 新字段承载的是**新语义**（三层结构、来源标记、澄清交互），与既有字段（「直接 + 取数 + 上游发散」
   的运行期明细）语义不同，硬塞进既有字段会造成「一个字段两种语义」的双来源。

**被否决的替代方案**：把三层结构塞进既有 `behaviors[]` / `functions[]` / `concepts[]`。
否决理由：第 3 条；且既有字段的「含上游发散」语义与三层的「只含直接命中」语义不同，
混用会让读者无法判断某条记录是直接命中还是发散结果。

## R-011 裁剪优先级的收敛（并回写规格 FR-035）

**背景**：规格 FR-035 写作「先丢发散路径行，再丢功能层条目，最后丢行为层条目」，
但规格术语表把「功能」定义为「本体行为与本体函数的统称」——「功能层条目」与「行为层条目」语义重叠，
不可判定。

**决策**：本计划的实际口径为「**发散路径行 → 取数行为行 → 函数条目 → 直接命中行为行**」
（与现状 `dropWorstPathLine → dropQueryLine → dropFunctionLine → dropDirectBehaviorLine` 同序），
并**回写规格 FR-035** 为可判定表述（`spec.md` v0.5，措辞澄清，不改意图）。

**理由**：
1. 规格 FR-035 的意图是「其他功能不变」——保持现状同序即最小风险。
2. 现状顺序里「取数行为行」先于「函数行」被丢：函数行内嵌 `→ 取数行为名` 引用，
   先丢取数行才能保证不出现悬空引用。新结构里取数行为已是独立条目、无内嵌引用，
   但**保持同序**可让裁剪行为与现状完全一致，便于回归对照。

**被否决的替代方案**：新结构下简化为「路径行 → 功能条目 → 行为条目」两级。
否决理由：会让取数行为（无对象或低价值的行为）比直接命中行为**更晚**被丢，
与现状相反，可能把用户没选的取数行为留到最后——不改变行为语义，但改变裁剪结果，不划算。

## R-012 前端挂起状态：独立 ref vs 复用 `pendingInteraction`

**决策**：新增**独立 ref** `pendingClarification`（`useChatStream.ts`），与 `pendingInteraction` 并列，
两者互斥出现；前端新增独立 composable `useClarificationGate.ts` 与独立组件
`IntentClarifyDialog.vue`。

**理由**：
1. 两类挂起的**形状与交互完全不同**（工具确认是 schema 驱动的表单 + 单次提交；
   澄清是固定候选列表 + 多选 + 跳过）。塞进同一个 ref 会让 `InteractionDialog` 的
   props 变成联合类型，组件内到处要判别——违反「组件单一职责」。
2. 独立 composable 便于单测（宪章原则三要求 composable 与其纯函数模块一一对应 spec）。
3. 既有 `useInteractionGate.ts` 的「终验失败保留弹窗」「先清 pending 再发请求」等语义
   在澄清场景同样需要，但澄清的失败语义是「未选够」——独立实现可让错误文案更贴切
   （「请至少选择一项」而非「参数校验失败」）。

**被否决的替代方案**：复用 `pendingInteraction`，用 `payload.clarification` 存在与否在
`ChatPanel.vue` 里分流渲染两个组件。否决理由：第 1、3 条——`pendingInteraction` 的类型会变成
联合类型，`useChatStream` / `useInteractionGate` / `ChatPanel` 三处都要加判别分支，
耦合面反而更大。

## R-013 心跳「挂起期不判 stalled」

**决策**：`useChatStream.ts` 的心跳判定里，「有挂起在等」的条件从
`pendingInteraction !== null` 扩展为 `pendingInteraction !== null || pendingClarification !== null`。

**理由**：澄清挂起期可能长达数十秒（用户思考时间），若心跳仍按「无增量」判 stalled，
前端会误报「响应较慢」。这是澄清引入的**新等待态**，必须纳入既有豁免。

**被否决的替代方案**：给澄清单独一套 stalled 阈值。否决理由：等待「人的输入」与等待「模型产出」
是两种不同语义，前者不该有 stalled 阈值——用户思考 3 分钟不是故障。
