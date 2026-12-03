# 数据模型：意图聚焦分层组织与意图澄清（031）

- **日期**：2026-11-30
- **规格**：[spec.md](./spec.md) ｜ **计划**：[plan.md](./plan.md) ｜ **选型**：[research.md](./research.md)
- **约定**：本文只描述**数据形状与状态流转**，不含实现代码。所有标识符保持英文，
  文档与注释用中文（宪章原则一）。

---

## 1. 运行时三层结构（`agent-backend`）

三层结构是本特性的**核心数据形状**，唯一载体为 `FocusLayers`
（`src/domain/intent-focus/layers.ts`）。

### 1.1 实体关系

```text
FocusLayers
├── domains: FocusDomain[]           1 : N  ── 领域（技能 + 本体）
│                                   │  N : 1
│                                   ▼
├── objects: FocusObject[]           1 : N  ── 对象（本体概念）
│                                   │  N : M
│                                   ▼
└── capabilities: FocusCapability[]  1 : N  ── 功能（行为 / 函数）
```

- 一个**领域**（命中的技能）拥有 0..N 个**对象**与 0..N 个**功能**。
- 一个**对象**归属于**恰好一个领域**（本体 skill 边界清晰，见 §1.5 不变量）。
- 一个**功能**归属于**恰好一个领域**；可挂在 0..N 个**对象**之下（行为 0..1，函数 0..N）。
- 功能与对象是 **N : M**（函数可关联多个概念；同一概念可被多个功能关联）。

### 1.2 `FocusDomain`（领域）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `skillName` | `string` | 非空 | 命中的技能名（`SKILL.md` 头部 `name`） |
| `isOntology` | `boolean` | — | 是否本体技能 |
| `ontologyId` | `string \| null` | `isOntology === true` 时非空 | 本体标识；非本体技能恒为 `null` |
| `ontologyName` | `string \| null` | — | 本体名（可缺，展示回退标识） |
| `score` | `number \| null` | `0 ≤ score ≤ 1` | 技能判分；未判分时 `null` |
| `order` | `number` | ≥ 0 | 展示序（分数降序后的稳定序） |

### 1.3 `FocusObject`（对象）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `name` | `string` | 非空 | 本体概念标识（`concepts[].name`） |
| `title` | `string` | 非空 | 人读名称；本体未写标题时以 `name` 兜底（FR-013） |
| `ontologyId` | `string` | 非空 | 所属本体 |
| `domainKey` | `string` | 非空 | 归属领域的键（见 §1.6） |

### 1.4 `FocusCapability`（功能）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `name` | `string` | 非空 | 本体条目标识（行为名 / 函数名） |
| `title` | `string` | 非空 | 人读标题；本体未写标题时以 `name` 兜底（与 FR-018 同口径） |
| `kind` | `'behavior' \| 'function'` | — | 类别 |
| `opType` | `'command' \| 'query' \| null` | `kind === 'behavior'` 时非空 | 读写类别（FR-007 / FR-030）；`function` 恒为 `null` |
| `ontologyId` | `string` | 非空 | 所属本体 |
| `domainKey` | `string` | 非空 | 归属领域键 |
| `score` | `number \| null` | `0 ≤ score ≤ 1` | 判分；取数行为为 `null`，用户澄清选中项为候选得分 |
| `objectNames` | `string[]` | 行为 ≤ 1，函数 ≥ 0 | 关联对象（概念标识）；无对象时为空数组 |
| `origin` | `'judged' \| 'rule' \| 'user'` | — | 来源（见下表）；036 起取代 `source` |

`origin` 三态（036 起；旧 `source` 由迁移映射归一，见 `specs/036-intent-focus-origin-normalization/data-model.md`）：

| 值 | 含义 | `score` | 典型来源 |
|---|---|---|---|
| `judged` | 判定模型直接命中且过阈值 | 实际得分 | 行为聚焦 / 功能聚焦的入选条目 |
| `rule` | 由命中函数反查出的取数行为（**不判分**） | `null` | `concept-queries.ts` 的 `resolveConceptQueries` |
| `user` | 用户在澄清弹窗中勾选（**绕过阈值**） | 候选得分 | 澄清提交（FR-022） |

> 去重口径：同一 `(ontologyId, name, kind)` 只保留一条；用户勾选与自动命中重复时
> **来源记为 `user`**（规格「边界情况」明确口径）。
>
> 036 起 `source` 不再落盘；行为与概念条目的「方向」独立为 `direction`（`self` / `upstream` / `downstream`），本层（`layers.capabilities`）不写该字段。

### 1.5 `FocusLayers`（三层聚焦结果）

| 字段 | 类型 | 说明 |
|---|---|---|
| `domains` | `FocusDomain[]` | 领域集合，按分数降序 |
| `objects` | `FocusObject[]` | 对象集合，按首次出现序 |
| `capabilities` | `FocusCapability[]` | 功能集合，按（类别 → 分数降序 → 判分原序） |

**不变量**：

1. 每个 `FocusObject.domainKey` MUST 命中某个 `FocusDomain` 的键。
2. 每个 `FocusCapability.domainKey` MUST 命中某个 `FocusDomain` 的键。
3. 每个 `FocusCapability.objectNames` 中的每个名字 MUST 命中同 `ontologyId` 内的某个
   `FocusObject.name`。
4. `isOntology === false` 的领域 MUST NOT 拥有任何对象与功能（FR-005）。
5. 同名对象在同一领域内只出现一次；同名功能在同一领域内只出现一次（FR-012）。

### 1.6 `domainKey` 的取值规则

| 领域类型 | `domainKey` | 理由 |
|---|---|---|
| 本体技能 | `ontologyId` | 同一本体可能被多个技能引用（既有 `ownerByOntology` 就是「同本体只挂第一个技能」）；用本体标识做键可保证对象与功能**只归属一次**，不跨技能重复 |
| 非本体技能 | `skillName` | 非本体技能无对象与功能，键仅用于留档可读性 |

> 展示时本体技能仍以**技能名**作标题（`技能 X → 本体 Y（ontology_id=Z）`），与既有提示一致；
> `domainKey` 只用于数据归属，不用于展示。

---

## 2. 澄清数据（`agent-backend`）

### 2.1 通用负载（`src/domain/clarification.ts`）

该模块**不含本体语义**，只描述「一组可选项 + 选几条」。

| 类型 | 字段 | 类型 | 说明 |
|---|---|---|---|
| `ClarificationOption` | `id` | `string` | 选项标识，**在一次澄清内唯一**；前端原样回传 |
| | `label` | `string` | **弹窗唯一呈现项**（中文标题；本体未写标题时以标识名兜底） |
| | `description` | `string \| null` | 英文标识名；**仅数据层**（留档 / 排障），MUST NOT 进入展示层 |
| | `group` | `string \| null` | 所属领域 / 本体名；**仅数据层**，MUST NOT 进入展示层 |
| | `tags` | `string[]` | 文本标签（类别 / 读写 / 对象）；**仅数据层**，MUST NOT 进入展示层 |
| | `score` | `number \| null` | 判分得分；**仅用于排序与留档**，MUST NOT 进入展示层（FR-018）；无分时 `null` |
| `ClarificationPayload` | `options` | `ClarificationOption[]` | 候选项；**空数组即无可澄清** |
| | `minSelect` | `number` | 至少选择数；≥ 1 |
| | `allowSkip` | `boolean` | 是否允许跳过 |
| | `title` | `string` | 弹窗标题；**固定文案「请问你想聚焦哪方面信息（可多选）」** |
| | `timeoutSeconds` | `number` | 挂起时限（独立计时，缺省 300） |

**wire 形态**（snake_case，逐字段手写映射，与仓库既有风格一致）：

```json
{
  "clarification_id": "i_m1x2y3_abcd",
  "title": "请问你想聚焦哪方面信息（可多选）",
  "options": [
    {
      "id": "b:order_scheduling::submit_purchase_order",
      "label": "提交采购订单",
      "description": "submit_purchase_order",
      "group": "订单调度",
      "tags": ["写行为", "对象：采购订单"],
      "score": 0.62
    }
  ],
  "min_select": 1,
  "allow_skip": true,
  "timeout_seconds": 300
}
```

> `score` 出现在 wire 里仅为了**排序与留档**；前端 MUST NOT 渲染它（FR-018 / SC-012）。
> 同理 `description` / `group` / `tags` 也只留在数据层——弹窗候选行**只渲染 `label`**（FR-018 / SC-010）。
> 前端类型只需声明 `id` + `label`（`frontend/src/api/clarification-types.ts`）。

### 2.2 候选标识 `id` 的生成规则

`id` MUST 在一次澄清内唯一且**稳定**（前端回传时原样带回，服务端据此匹配候选）：

```text
行为： "b:" + ontologyId + "::" + name
函数： "f:" + ontologyId + "::" + name
```

`b:` / `f:` 前缀区分类别，避免同名行为与函数撞号。本体标识不允许含 `::`
（既有 `normalizeName` 口径），故分隔符安全。

### 2.3 澄清结局（`ClarificationOutcome`）

| 值 | 触发 | 业务含义 |
|---|---|---|
| `selected` | 用户提交 ≥ 1 项 | 勾选项并入直接命中 |
| `skipped` | 用户点「跳过」 | 无选择，按「只有领域层」继续 |
| `expired` | 超过挂起时限 | 同 `skipped` |
| `aborted` | 用户停止 / 断连（`gate.drain()`） | 同 `skipped` |

> 落定通道复用 gate 的 `submit` / `reject` / `expired` 三态（见 `research.md` R-003）；
> `skipped` / `expired` / `aborted` 三者在业务上等价，**一律按「无用户选择」处理**。

### 2.4 状态流转

```text
                  ┌──────────────────────────────────────────┐
                  │  领域聚焦命中本体 skill                   │
                  │  且 对象集合为空 且 功能集合为空           │
                  └───────────────────┬──────────────────────┘
                                      ▼
                            ┌────────────────────┐
                            │ building_candidates│  构造候选（全局 top5+top5）
                            └─────────┬──────────┘
                                      ▼
                    候选为空 ──► 直接进入「无澄清」分支（FR-026）
                                      │
                                      ▼
                            ┌────────────────────┐
                            │ waiting（挂起中）  │  ◄── 独立计时器（FR-048）
                            └─────────┬──────────┘
        ┌─────────────────┬───────────┼───────────┬──────────────────┐
        ▼                 ▼           ▼           ▼                  ▼
   submit(≥1)        reject       expired      drain            端点 400
   → selected        → skipped    → skipped    → aborted        （未选够）
   → 并入直接命中    → 只有领域层  → 只有领域层  → 只有领域层      → 挂起保持
```

**离开 `waiting` 的唯一出口**：`gate.settle` / `gate.expire` / `gate.drain` 三者之一。
MUST NOT 存在「挂起中但聚焦已返回」的中间态（否则会出现提示词缺澄清结果的竞态）。

---

## 3. 留档结构（`agent-backend`，线程侧车 `intent-focus.jsonl`）

`IntentFocusRecord` 新增**两个可选顶层字段**；既有字段一字不改（见 `research.md` R-010）。

### 3.1 `layers`（三层快照）

```json
{
  "layers": {
    "domains": [
      { "skill_name": "订单调度", "is_ontology": true, "ontology_id": "order_scheduling",
        "ontology_name": "订单调度", "score": 0.91 }
    ],
    "objects": [
      { "name": "PurchaseOrder", "title": "采购订单", "ontology_id": "order_scheduling",
        "domain_key": "order_scheduling" }
    ],
    "capabilities": [
      { "name": "submit_purchase_order", "title": "提交采购订单", "kind": "behavior",
        "op_type": "command", "ontology_id": "order_scheduling", "domain_key": "order_scheduling",
        "score": 0.88, "objects": ["PurchaseOrder"], "origin": "judged" },
      { "name": "query_stock", "title": "查询库存", "kind": "behavior",
        "op_type": "query", "ontology_id": "order_scheduling", "domain_key": "order_scheduling",
        "score": null, "objects": ["Stock"], "origin": "rule" }
    ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `layers.domains[]` | 领域快照 |
| `layers.objects[]` | 对象快照（**只含直接命中的对象**；上游发散概念仍在既有 `concepts[]`） |
| `layers.capabilities[]` | 功能快照（**只含直接命中的功能**；发散行为仍在既有 `behaviors[]`） |

### 3.2 `clarification`（澄清交互记录）

```json
{
  "clarification": {
    "triggered": true,
    "outcome": "selected",
    "candidate_count": 8,
    "candidates": [
      { "id": "b:order_scheduling::submit_purchase_order", "kind": "behavior",
        "name": "submit_purchase_order", "title": "提交采购订单", "op_type": "command",
        "ontology_id": "order_scheduling", "ontology_name": "订单调度",
        "object_names": ["PurchaseOrder"], "score": 0.62 }
    ],
    "selected": ["b:order_scheduling::submit_purchase_order"],
    "wait_ms": 8400
  }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `triggered` | `boolean` | 本轮是否发起过澄清（该键只在 `true` 时写入） |
| `outcome` | `'selected' \| 'skipped' \| 'expired' \| 'aborted'` | 澄清结局；异常降级导致无结局时记 `aborted` |
| `candidate_count` | `number` | **实际下发**的候选数（≤ 10）；与 `candidates.length` 恒等 |
| `candidates[]` | 候选明细 | 只收下发的那些候选，字段与 `ClarificationCapabilityRecord` 同构：`id` / `kind` / `name` / `title` / `op_type` / `ontology_id` / `ontology_name` / `object_names[]` / `score` |
| `selected` | `string[]` | 用户勾选的候选 `id`；跳过 / 超时 / 中断时为空数组 |
| `wait_ms` | `number` | 挂起等待时长（**不计入聚焦预算**，仅留档观测）；恒为数字 |

### 3.3 向后兼容

- 新字段均为**可选**（`?`）→ `IntentFocusRecordDraft`（`Omit<>` 派生）不破编译。
- 旧 JSONL 行读回时新键缺席即 `undefined`；`store.readAll` 只 `JSON.parse` 不校验，天然兼容。
- 既有 `behaviors[]` / `functions[]` / `concepts[]` / `tool_tip_behaviors[]` 的**映射逻辑一字不改**。

---

## 4. 接口数据形状

### 4.1 SSE 事件 `intent_clarification_request`

| 字段 | 类型 | 说明 |
|---|---|---|
| `clarification_id` | `string` | 与挂起 id 一致 |
| `title` | `string` | 弹窗标题 |
| `options` | `ClarificationOption[]`（wire 形态） | 候选清单 |
| `min_select` | `number` | 至少选择数 |
| `allow_skip` | `boolean` | 是否允许跳过 |
| `timeout_seconds` | `number` | 挂起时限（独立计时） |

### 4.2 `POST /api/threads/:id/clarification`

**请求体**（strict 语义：出现未知字段即 `400`）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `clarification_id` | `string`（minLength 1） | 是 | 挂起 id |
| `action` | `'submit' \| 'reject'` | 是 | `submit` = 提交选择；`reject` = 跳过 |
| `selected` | `string[]` | `action === 'submit'` 时必填 | 勾选的候选 `id` |

**响应体**：

| 状态码 | 体 | 说明 |
|---|---|---|
| `202` | `{ accepted: true, result: 'settled' \| 'already-resolved' }` | 幂等：重复提交返回首次结果 |
| `400` | `{ error: { code: 'CLARIFICATION_INVALID', message, details? } }` | 未选够 / 选了不存在的候选；**挂起保持，可重提** |
| `404` | `{ error: { code: 'CLARIFICATION_NOT_FOUND', message } }` | 挂起不存在或已落定 |
| `409` | `{ error: { code: 'CLARIFICATION_EXPIRED', message } }` | 挂起已超时 |

---

## 5. 前端类型（`frontend/src/api/clarification-types.ts`）

> 澄清类型**独立成文件**：`frontend/src/api/types.ts` 存量已 502 行（超宪章 500 行上限），
> 澄清类型 MUST NOT 定义在其中；`types.ts` 只做 `import type` 重导出
> （既有 interaction 四件套迁至 `frontend/src/api/interaction-types.ts`，导入方零改动）。

| 类型 | 对应后端 | 说明 |
|---|---|---|
| `ClarificationOption` | `ClarificationOption` | 候选项（wire 形态，snake_case 字段） |
| `IntentClarificationRequestData` | SSE 事件体 | `clarification_id` / `title` / `options` / `min_select` / `allow_skip` / `timeout_seconds` |
| `IntentClarificationSnapshot` | 同上 + `remaining_seconds` | 挂起快照（供断连恢复） |
| `ClarificationSubmitRequest` | 请求体 | `clarification_id` / `action` / `selected?` |
| `ClarificationSubmitResponse` | 响应体 | `accepted: boolean` / `result: 'settled' \| 'already-resolved'` |

`ThreadDetail` 新增 `pending_clarification: IntentClarificationSnapshot | null`
（与既有 `pending_interaction` 并列，语义独立）。

---

## 6. 校验规则汇总

| 位置 | 规则 | 失败处置 |
|---|---|---|
| 澄清候选构造 | 候选只取**已判分**条目（得分非空）；总数 ≤ 10 | 无候选 → 不发起澄清（FR-026） |
| 澄清触发判据 | 至少 1 个本体领域 且 对象集合为空 且 功能集合为空 | 不满足 → 不发起澄清 |
| 前端提交前 | 已选数 ≥ `min_select` | 按钮 `disabled` + `disabled-reason` 提示 |
| 后端提交终验 | `selected` 非空数组、每项在候选 `id` 集合内、长度 ≥ `min_select` | `400 CLARIFICATION_INVALID`，挂起保持可重提 |
| 后端候选回填 | 勾选项 MUST 存在于本轮候选集合 | 未知 `id` 视为无效选择 → `400` |
| 三层构建 | §1.5 的 5 条不变量 | 违反即视为构造缺陷 → 落档 `warning`，不阻断本轮 |
| 留档 | `layers` / `clarification` 为可选字段 | 缺省即不写该键 |
| 端点 body | strict 语义：只接受 `clarification_id` / `action` / `selected`，未知字段由 handler 显式拒绝（schema 不开 `additionalProperties: false`——Fastify 默认 `removeAdditional` 会把多余字段静默删掉，strict 就成了空话） | `400 VALIDATION_FAILED`（未知字段直接拒） |
