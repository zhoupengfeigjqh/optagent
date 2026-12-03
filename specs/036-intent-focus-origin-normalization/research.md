# Research: 意图聚焦来源词表归一

## 现状盘点（实测）

| 结构 | 现字段 | 现取值 | 语义 |
|---|---|---|---|
| `layers.capabilities[]` | `source` | `auto` / `concept_query` / `clarified` | 谁决定的 |
| `behaviors[]`、`tool_tip_behaviors[]` | `source` | `direct` / `concept_query` / `upstream` / `downstream` | 谁决定的 + 方向（压平） |
| `concepts[]` | `source` | `direct` / `upstream` | 谁决定的 + 方向（压平） |
| `prompt.ts` | `BehaviorKind` | `auto` / `concept_query` | 裁剪优先级（与来源无关） |

生产代码中读取来源做分支的只有两处：`expansion-stage.ts:107`（发散起点筛选）与 `prompt.ts:328`（渲染分类）。其余均为透传写入。

外部消费者实测为零：`frontend`、`admin-backend`、`admin-frontend`、`laya-service`、`bom-service/report.py` 均无引用；`IntentFocusStore.readAll` 在 `src` 中零调用。

---

## R-001 枚举命名：`judged` / `rule` / `user`

**决策**：来源枚举定为 `FocusOrigin = 'judged' | 'rule' | 'user'`，废弃 `auto` / `concept_query` / `clarified`。

**理由**：
1. 现名不同轴：`auto` 的对手是"人工"，`concept_query` 说的是"怎么算出来的"，`clarified` 说的又是"谁选的"。三者被放进同一枚举后只能靠记忆区分。
2. 新名统一回答同一问题——**谁的决定**：判定模型（judged）、概念关联规则（rule）、用户勾选（user）。
3. `concept_query` 作为来源值真实语义是"由概念解析派生"，用 `rule` 更准确，也避免与"取数行为"这一业务概念绑定。

**被否决的替代**：
- 保留 `auto`，仅把 `direct` 统一成 `auto`：解决不了"auto 与 clarified 不在同一维度"的问题。
- 用 `model` / `rule` / `user`：`model` 与 LLM 模型概念混淆，`judged` 指向判定阶段更精确。

---

## R-002 `direction` 与 `hop` 并存

**决策**：新增 `BehaviorDirection = 'self' | 'upstream' | 'downstream'`，`hop` 保留不动。

**理由**：
1. `direction='self'` 与 `hop=0` 语义等价，但二者服务不同读者：`direction` 面向"怎么来的"，`hop` 面向"走了几跳"，下游分析两者都会用到。
2. 保留 `hop` 可让旧行与新行在同名字段上继续可比，降低分析脚本迁移成本。

**被否决的替代**：
- 用 `hop` 推导 direction、不落字段：读取方需自己写推导逻辑，等于把命名债转成逻辑债。
- 删除 `hop` 只留 direction：丢失跳数，且属额外破坏。

---

## R-003 澄清条目入档：不回写 `capabilitySelection`

**决策**：澄清选中的行为在**留档组装处**从 `layers.capabilities` 取 `origin='user'` 的条目补入 `behaviors[]` / `tool_tip_behaviors[]`，`mergeClarified` 不改动 `capabilitySelection`。

**理由**：
1. `expansionStartBehaviors(behaviors, layers)` 已经把"判定命中 + 取数行为 + 澄清选中"三者都作为发散起点（`expansion-stage.ts:83-98`）。若把澄清条目再回写进 `capabilitySelection.behaviors`，发散起点集合会出现重复项，导致发散结果重复与顺序变化。
2. 澄清关联对象同理：在 `concepts[]` 组装时从 `layers.objects` 取补，而非改 `directConceptEntries` 的入参。

**被否决的替代**：
- 回写 `capabilitySelection`：实现更"干净"，但会改动发散起点与 `planEligible` 判据，把一次留档改造变成行为改造，超出本特性范围。

---

## R-004 裁剪标记与来源解耦

**决策**：`prompt.ts` 的 `BehaviorKind = 'auto' | 'concept_query'` 改为与来源无关的 `TrimKind = 'rule' | 'other'`。

**理由**：
1. 该标记只服务两件事：`dropQueryLine` 先丢、`dropDirectBehaviorLine` 后丢（FR-035），与"来源"无关。
2. 继续复用来源词会让第五套词表继续存在，且改名时容易误把 `user` 当成第三种裁剪类别，导致该行永远丢不掉。

**约束**：`origin='user'` MUST 归入 `other` 侧（最后丢），不得单列。

---

## R-005 兼容策略：写新值 + 读取归一化

**决策**：新行只写新字段与新值，并携带 `schema_version: 2`；`readAll` 对缺 `schema_version` 或存在 `source` 的行做一次归一化。

**理由**：
1. 生产代码不读留档，归一化的目的不是运行期兼容，而是保证测试、排障工具与将来分析脚本读到同构数据。
2. 双写（新旧字段都写）会产生两份真相，且旧字段永远无法删除。

**映射表**：

| 旧值 | 新字段 |
|---|---|
| `direct` | `origin='judged'` + `direction='self'` |
| `auto` | `origin='judged'` + `direction='self'` |
| `concept_query` | `origin='rule'` + `direction='self'` |
| `upstream` | `origin='judged'` + `direction='upstream'` |
| `downstream` | `origin='judged'` + `direction='downstream'` |
| `clarified` | `origin='user'` + `direction='self'` |

**未知值处置**：记一条 warn（含行号与原始值），回退为 `judged` + `self`，不丢弃整行——与既有坏行容忍口径一致。

---

## R-006 `concepts[]` 的 direction 收窄为两值

**决策**：`ConceptFocusRecord.direction` 只取 `'self' | 'upstream'`，不复用三值枚举。

**理由**：概念发散只取上游（019 FR-003：下游只进卡片候选），若复用三值会出现永远不产生的 `downstream` 死值，类型比数据宽。

**实现**：定义为 `Extract<BehaviorDirection, 'self' | 'upstream'>`，避免第二套字面量。
