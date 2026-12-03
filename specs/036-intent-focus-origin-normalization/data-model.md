# Data Model: 意图聚焦留档 v2

## 枚举

```ts
/** 谁决定了该条目进入本轮（正交于方向） */
export type FocusOrigin = 'judged' | 'rule' | 'user';

/** 相对判定起点的位置 */
export type BehaviorDirection = 'self' | 'upstream' | 'downstream';

/** 概念只有直接与上游，下游只进卡片候选（019 FR-003） */
export type ConceptDirection = Extract<BehaviorDirection, 'self' | 'upstream'>;
```

| 值 | 含义 | 旧值对应 |
|---|---|---|
| `origin = 'judged'` | 判定模型直接命中 | `auto` / `direct` |
| `origin = 'rule'` | 概念关联规则解析派生 | `concept_query` |
| `origin = 'user'` | 用户在澄清弹窗勾选 | `clarified` |
| `direction = 'self'` | 起点本身（`hop = 0`） | 旧 `direct` / `auto` / `clarified` / `concept_query` |
| `direction = 'upstream'` | 沿关系向上游发散 | 旧 `upstream` |
| `direction = 'downstream'` | 沿关系向下游发散 | 旧 `downstream` |

## 规格名 ↔ 代码类型

| 规格/契约中的写法 | 代码类型 | 所在文件 |
|---|---|---|
| 留档单行 | `IntentFocusRecord` | `store.ts` |
| `layers.capabilities[]` | `FocusCapabilityRecord` | `store.ts` |
| `behaviors[]` / `tool_tip_behaviors[]` | `CapabilityFocusRecord` | `store.ts` |
| `concepts[]` | `ConceptFocusRecord` | `store.ts` |

## 记录结构（v2）

`IntentFocusRecord` 新增一个顶层字段，其余顶层字段不变：

| 字段 | 类型 | 变化 |
|---|---|---|
| `schema_version` | `2` | **新增** |
| `thread_id` / `agent_name` / `message_id` / `seq` / `at` | 原样 | 不变 |
| `input` / `input_truncated` / `disposition` / `reason` | 原样 | 不变 |
| `model` / `round_ms` / `candidates` / `batches` / `truncated` / `depth` | 原样 | 不变 |
| `skills` | `SkillFocusRecord[]` | 不变 |
| `concepts` | `ConceptFocusRecord[]` | 见下 |
| `behaviors` | `CapabilityFocusRecord[]` | 见下 |
| `tool_tip_behaviors` | `CapabilityFocusRecord[]` | 见下 |
| `functions` | `FunctionFocusRecord[]` | 不变 |
| `prompt` / `prompt_truncated` / `warnings` / `error` | 原样 | 不变 |
| `rewrite_*` | 原样 | 不变 |
| `layers` | `FocusLayersRecord?` | `capabilities[].source` → `origin` |
| `clarification` | `ClarificationFocusRecord?` | 不变 |

### `CapabilityFocusRecord`（`behaviors[]` / `tool_tip_behaviors[]`）

| 字段 | v1 | v2 |
|---|---|---|
| `name` / `title` / `ontology_id` / `ontology_name` / `score` / `hop` / `via_concept` / `from_concept` | 有 | 不变 |
| `source` | `'direct' \| 'upstream' \| 'downstream' \| 'concept_query'` | **删除** |
| `origin` | — | `FocusOrigin` |
| `direction` | — | `BehaviorDirection` |

取值组合（穷举，避免出现非法对）：

| 条目场景 | origin | direction |
|---|---|---|
| 判定直接命中行为 | `judged` | `self` |
| 澄清选中行为 | `user` | `self` |
| 概念解析出的取数行为 | `rule` | `self` |
| 上游发散行为 | `judged` | `upstream` |
| 下游发散行为 | `judged` | `downstream` |

> 发散条目的 `origin` 恒为 `judged`：它来自判定起点的关系扩展，不是另一种"决定者"。`origin` 描述的是**入口**，`direction` 描述的是**走法**。

### `ConceptFocusRecord`（`concepts[]`）

| 字段 | v1 | v2 |
|---|---|---|
| `source` | `'direct' \| 'upstream'` | **删除** |
| `origin` | — | 恒 `judged` |
| `direction` | — | `ConceptDirection` |

### `FocusCapabilityRecord`（`layers.capabilities[]`）

| 字段 | v1 | v2 |
|---|---|---|
| `source` | `'auto' \| 'concept_query' \| 'clarified'` | **删除** |
| `origin` | — | `FocusOrigin` |
| `direction` | — | 不写（该层只记"本轮参与的能力"，不表达跳数） |

## 数组顺序约束（MUST）

| 数组 | 顺序 |
|---|---|
| `behaviors[]` | 判定直接命中（判定序）→ 取数行为 → 澄清选中（勾选序）→ 上游发散 |
| `tool_tip_behaviors[]` | 判定直接命中（判定序）→ 澄清选中（勾选序）→ 下游发散 |
| `concepts[]` | 直接关联（判定序）→ 澄清对象（勾选序）→ 上游概念（跳序） |

顺序即为卡候选与提示渲染的既有顺序；改造 MUST NOT 改变任何一条。

## 去重规则

- 澄清条目补入 `behaviors[]` / `concepts[]` 前，按 `(ontology_id, name)` 去重，已存在者跳过（与 `mergeClarified` 的 `taken` 口径一致）。

## v1 → v2 读取归一化

| 输入 | 输出 |
|---|---|
| 行内无 `schema_version` | 视为 v1，执行归一化后返回 |
| 条目有 `source='direct'` | `origin='judged'` + `direction='self'` |
| 条目有 `source='auto'` | `origin='judged'` + `direction='self'` |
| 条目有 `source='concept_query'` | `origin='rule'` + `direction='self'` |
| 条目有 `source='upstream'` | `origin='judged'` + `direction='upstream'` |
| 条目有 `source='downstream'` | `origin='judged'` + `direction='downstream'` |
| 条目有 `source='clarified'` | `origin='user'` + `direction='self'` |
| 条目 `source` 为未知值 | warn 一条（含行号与原值），回退 `judged` + `self`，保留该行 |

## 校验规则

1. `origin='user'` 只允许出现在 `behaviors[]` / `tool_tip_behaviors[]` / `layers.capabilities[]`，不得出现在 `concepts[]`（概念无「澄清」来源）。
   - 注：概念条目的 `origin` 描述**概念自身**如何被选中（恒 `judged`），不描述触达它的行为由谁选中。澄清行为所关联的对象因此记为 `judged` + `self`，与 FR-005 不矛盾。
2. `direction='downstream'` 只允许出现在 `behaviors[]` / `tool_tip_behaviors[]`。
3. `schema_version` 为 `2` 的行 MUST NOT 再出现 `source` 键。
4. 一行写入失败不阻塞对话（既有 FR-054 口径不变）。
5. `schema_version` MUST 在所有写入分支补写，含无技能、降级、异常等早退行。

## 状态转移

无。留档为追加写，不修改既有行；归一化只作用于读取返回值，不回写磁盘。
