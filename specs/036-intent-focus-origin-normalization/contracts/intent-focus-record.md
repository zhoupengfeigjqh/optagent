# 契约：`intent-focus.jsonl` v2

**版本**：2（`schema_version: 2`）

**位置**：`{OPT_AGENT_ROOT}/users/{uid}/agent-data/{agent_name}/threads/{thread_id}/intent-focus.jsonl`

**写入语义**：每轮聚焦结束追加一行（`seq` 单调递增）。历史行 MUST NOT 被改写。所有写入分支（含无技能、降级、异常早退）的行 MUST 携带 `schema_version: 2`。

## 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema_version` | `2` | 是 | 本版本新增；缺省视为 v1 |
| `at` | ISO 字符串 | 是 | 写入时刻 |
| `seq` | 数字 | 是 | 会话内自增 |
| `thread_id` / `agent_name` / `message_id` | 字符串 / 字符串 / 字符串\|null | 是 | 归属 |
| `input` / `input_truncated` | 字符串 / 布尔 | 是 | 本轮输入 |
| `disposition` / `reason` | 枚举 / 字符串\|null | 是 | 聚焦结论 |
| `model` / `round_ms` / `candidates` / `batches` / `truncated` / `depth` | 原样 | 是 | 运行元数据 |
| `skills` | 数组 | 是 | 技能判定留档 |
| `concepts` | 数组 | 是 | 见「条目结构」 |
| `behaviors` | 数组 | 是 | 见「条目结构」 |
| `tool_tip_behaviors` | 数组 | 是 | 见「条目结构」 |
| `functions` | 数组 | 是 | 函数留档（无来源字段） |
| `prompt` / `prompt_truncated` | 字符串 / 布尔 | 是 | 注入模型的能力段 |
| `warnings` / `error` | 字符串数组 / 字符串\|null | 是 | 降级与告警 |
| `rewrite_*` | 七个字段 | 是 | 输入重写留档（027） |
| `layers` | 对象 | 否 | 三层快照（031） |
| `clarification` | 对象 | 否 | 澄清留痕（031） |

## 条目结构

### 能力条目（`behaviors[]` / `tool_tip_behaviors[]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` / `title` | 字符串 | 能力标识与中文名 |
| `ontology_id` / `ontology_name` | 字符串 / 字符串\|null | 所属本体 |
| `score` | 数字\|null | 判定得分；发散与取数行为为 `null` |
| **`origin`** | `judged` \| `rule` \| `user` | 谁决定它进入本轮 |
| **`direction`** | `self` \| `upstream` \| `downstream` | 相对判定起点的位置 |
| `hop` | 数字 | 跳数（`direction='self'` 时为 0） |
| `via_concept` / `from_concept` | 字符串\|null | 本跳终点 / 起点概念（`self` 时 `from_concept` 为 `null`） |

### 概念条目（`concepts[]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` / `title` / `ontology_id` / `ontology_name` | 字符串 | 概念标识 |
| **`origin`** | 恒 `judged` | 概念无"澄清"来源 |
| **`direction`** | `self` \| `upstream` | 不含 `downstream` |
| `hop` / `via_concept` | 数字 / 字符串\|null | 跳数与终点概念 |
| `via_edges` | 数组 | 关系边（`from` / `relation`） |

### 三层能力条目（`layers.capabilities[]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` / `title` / `kind` / `op_type` / `ontology_id` / `domain_key` / `score` / `object_names` | 原样 | 结构不变 |
| **`origin`** | `judged` \| `rule` \| `user` | 取代旧 `source` |
| `direction` | — | 本层不写（不表达跳数） |

## 合法取值组合（穷举）

| 场景 | origin | direction | 可出现于 |
|---|---|---|---|
| 判定直接命中 | `judged` | `self` | behaviors / tool_tip_behaviors / layers |
| 澄清勾选 | `user` | `self` | behaviors / tool_tip_behaviors / layers |
| 概念解析取数 | `rule` | `self` | behaviors / layers |
| 上游发散 | `judged` | `upstream` | behaviors |
| 下游发散 | `judged` | `downstream` | tool_tip_behaviors |

> 发散条目的 `origin` 恒为 `judged`：`origin` 记"入口"，`direction` 记"走法"。

## 顺序约束

| 数组 | 顺序 |
|---|---|
| `behaviors[]` | 判定命中 → 取数行为 → 澄清勾选 → 上游发散 |
| `tool_tip_behaviors[]` | 判定命中 → 澄清勾选 → 下游发散 |
| `concepts[]` | 直接关联 → 澄清对象 → 上游概念 |

顺序为本契约的一部分：消费方按顺序取前 N 条时结果稳定。

## 兼容与迁移

- v1 行（无 `schema_version`，含 `source`）在读取时归一化，映射见 [data-model.md](../data-model.md) 的「v1 → v2」表。
- v2 行 MUST NOT 含 `source` 键。
- 未知 `source` 值：记 warn，回退 `judged` + `self`，整行保留。
- 本版本为**破坏性变更**：031 登记的「既有字段一字不改」约束在 v2 范围内解除，登记于 [spec.md](../spec.md) FR-010。

## 示例

```json
{
  "schema_version": 2,
  "seq": 3,
  "behaviors": [
    { "name": "CreatePurchaseOrder", "title": "创建采购单", "score": 0.91, "origin": "judged", "direction": "self", "hop": 0, "via_concept": "PurchaseOrder", "from_concept": null },
    { "name": "QueryMaterialStock", "title": "查询材料库存", "score": null, "origin": "rule", "direction": "self", "hop": 0, "via_concept": "Material", "from_concept": null },
    { "name": "ConfirmDeliveryDate", "title": "确认交期", "score": 0.62, "origin": "user", "direction": "self", "hop": 0, "via_concept": "PurchaseOrder", "from_concept": null }
  ],
  "tool_tip_behaviors": [
    { "name": "CreatePurchaseOrder", "title": "创建采购单", "score": 0.91, "origin": "judged", "direction": "self", "hop": 0, "via_concept": "PurchaseOrder", "from_concept": null },
    { "name": "QuerySupplierQuote", "title": "查询供应商报价", "score": null, "origin": "judged", "direction": "downstream", "hop": 1, "via_concept": "Supplier", "from_concept": "PurchaseOrder" }
  ],
  "concepts": [
    { "name": "PurchaseOrder", "title": "采购订单", "origin": "judged", "direction": "self", "hop": 0, "via_concept": null, "via_edges": [] }
  ]
}
```

（示例仅节选与本契约相关的字段，其余顶层字段按上表原样保留。）
