# Feature Specification: 意图聚焦来源词表归一（origin / direction）

**Feature Branch**: `036-intent-focus-origin-normalization`

**Created**: 2026-12-03

**Status**: Draft（待评审）

**Input**: 用户确认对意图聚焦留档的 `source` 语义做正交化重构，四项拍板：① 澄清条目接收进 `behaviors[]`；② `direction` 与既有 `hop` 并存；③ 旧 JSONL 值做读取归一化；④ 澄清行为关联的对象一并补进 `concepts[]`。

## 背景

意图聚焦留档（`intent-focus.jsonl`）当前存在 **4 套来源词表**，且混用了两个正交维度：

| 结构 | 字段 | 取值 |
|---|---|---|
| `layers.capabilities[]` | `source` | `auto` / `concept_query` / `clarified` |
| `behaviors[]`、`tool_tip_behaviors[]` | `source` | `direct` / `concept_query` / `upstream` / `downstream` |
| `concepts[]` | `source` | `direct` / `upstream` |
| `prompt.ts` 内部 | `BehaviorKind` | `auto` / `concept_query`（裁剪优先级标记） |

问题：① 同一事实两个词（`auto` ↔ `direct`）；② `upstream` / `downstream` 是**方向**而非来源，与 `direct`（hop=0）不在同一坐标轴；③ 澄清条目只进 `layers`，不进 `behaviors[]` / `concepts[]`，导致留档内部引用悬空。

## User Scenarios & Testing *(mandatory)*

### User Story 1 - 统一来源词表，留档不再需要「翻译」 (Priority: P1)

维护者排查一轮对话时，读 `intent-focus.jsonl` 的任一处来源字段，语义一致、不需要在 `auto`/`direct`/`clarified` 之间做心算翻译。

**Why this priority**：这是本特性的唯一目的。词表不统一，后续任何留档分析都要额外维护一份映射表。

**Independent Test**：全仓 `grep` 旧词（`'auto'` / `'direct'` / `'concept_query'` / `'clarified'` 作为来源值出现）在 `agent-backend/src` 与 `specs` 中归零；新增留档行的来源字段只出现新词。

**Acceptance Scenarios**：

1. **Given** 一轮判定直接命中的对话，**When** 读 `behaviors[0]`，**Then** 得到 `origin='judged'`、`direction='self'`，不再出现 `source='direct'`。
2. **Given** 一轮由概念解析出取数行为的对话，**When** 读该条目，**Then** 得到 `origin='rule'`（不再有 `concept_query` 作为来源值）。
3. **Given** 一轮发生 depth≥1 发散的对话，**When** 读 `behaviors[]` 中的发散项，**Then** `direction` 为 `upstream` / `downstream`，`origin` 不再承载方向。

---

### User Story 2 - 澄清条目在留档中完整可见 (Priority: P1)

用户通过澄清弹窗勾选了能力后，该能力及其关联对象在留档的 `behaviors[]` / `tool_tip_behaviors[]` / `concepts[]` 中都能找到，`origin='user'` 可区分。

**Why this priority**：当前澄清条目只在 `layers.capabilities` 可见，`behaviors[]` 缺席，与其「等同直接命中」的既有口径（031 FR-022）矛盾。

**Independent Test**：构造一次触发澄清并提交选择的对话，断言 `behaviors[]` 中存在 `origin='user'` 条目，且其关联对象出现在 `concepts[]`。

**Acceptance Scenarios**：

1. **Given** 澄清提交选中行为 B，**When** 读留档，**Then** `behaviors[]` 含 B（`origin='user'`、`direction='self'`），位置在该数组末尾段。
2. **Given** 澄清提交选中行为 B 且 B 关联对象 C，**When** 读留档，**Then** `concepts[]` 含 C，且 `behaviors[]` 中 B 的 `via_concept='C'`。
3. **Given** 澄清被跳过 / 超时，**When** 读留档，**Then** 无 `origin='user'` 条目（行为与现状一致）。

---

### User Story 3 - 历史 JSONL 仍可读 (Priority: P2)

库里既有的旧行（含 `source` 旧值）被读取时自动归一化为新形状，不因字段改名而失效。

**Why this priority**：留档是运维排障依据，旧数据不能变成「读不出来」。

**Independent Test**：准备含旧值的 JSONL 行，调用读取接口，断言返回的每条记录同时具备 `origin` 与 `direction`。

**Acceptance Scenarios**：

1. **Given** 一行含 `source='direct'` 的旧记录，**When** 读取，**Then** 归一化为 `origin='judged'`、`direction='self'`。
2. **Given** 一行含 `source='clarified'` 的旧记录，**When** 读取，**Then** 归一化为 `origin='user'`、`direction='self'`。
3. **Given** 新写入的行，**When** 读取，**Then** 不做二次变换，原样返回，且带 `schema_version=2`。

---

### Edge Cases

- `prompt.ts` 的裁剪标记若被误当作来源改名，会导致 `origin='user'` 的行永远无法被裁剪丢弃 → 提示词超长。
- 发散起点拼接顺序若在改造中变化，`tool_tip_behaviors[]` 的候选顺序会变，进而影响卡片顺序。
- 澄清条目补入 `behaviors[]` 时若不去重，可能与已判定命中的同名行为重复。
- `concepts[]` 的 `direction` 若复用三值枚举，会出现永远不产生的 `downstream` 死值。

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: 来源枚举 MUST 收敛为一套 `FocusOrigin = 'judged' | 'rule' | 'user'`，替代现有 `auto` / `concept_query` / `clarified`；`judged` 对应判定命中，`rule` 对应概念解析，`user` 对应澄清勾选。
- **FR-002**: 方向 MUST 从来源中拆出，独立为 `BehaviorDirection = 'self' | 'upstream' | 'downstream'`；`concepts[]` 的方向 MUST 只取 `'self' | 'upstream'`（不产生 `downstream`）。
- **FR-003**: 留档字段 MUST 改名：`layers.capabilities[].source` → `origin`；`behaviors[].source` / `tool_tip_behaviors[].source` → `origin` + `direction`；`concepts[].source` → `origin` + `direction`。
- **FR-004**: 澄清选中的行为 MUST 进入 `behaviors[]` 与 `tool_tip_behaviors[]`，`origin='user'`、`direction='self'`，且 MUST NOT 与已存在的同名行为重复。
- **FR-005**: 澄清行为关联的对象 MUST 进入 `concepts[]`（`origin='judged'`、`direction='self'`），以保证 `via_concept` / `from_concept` 不出现无法反查的引用。
- **FR-006**: 读取历史行时 MUST 做一次归一化映射（旧值 → 新旧双字段），且新写入行 MUST 携带 `schema_version=2`。
- **FR-007**: 提示词渲染与裁剪优先级 MUST 保持等价：`rule` 归入「取数行为」侧先行裁剪，`judged` / `user` 归入「其余」侧最后裁剪。
- **FR-008**: `prompt.ts` 内部的裁剪标记 MUST 与来源词表解耦（改为与来源无关的优先级枚举），MUST NOT 复用 `origin` 取值。
- **FR-009**: 发散起点集合 MUST 保持「判定命中 → rule 起点 → user 起点」的拼接顺序。
- **FR-010**: 016 / 019 / 031 的规格与契约 MUST 回写取值表，并显式登记本次为**破坏性落盘变更**（031「既有字段一字不改」约束在本特性范围内解除）。
- **FR-011**: 改动范围 MUST 限于 `agent-backend` 业务层；`frontend`、`admin-backend`、`admin-frontend`、`laya-service`、`bom-service` 的零改动为实测结论，实现完成后 MUST 以 `git status` 核对仍为零。

### Key Entities

- **FocusOrigin**：能力条目的来源归属，三值，正交于方向。
- **BehaviorDirection**：条目相对判定起点的位置（自身 / 上游 / 下游）。
- **IntentFocusRecord（v2）**：`intent-focus.jsonl` 的单行结构，新增 `schema_version`，来源字段改为 `origin`（+ `direction`）。
- **历史行（v1）**：无 `schema_version`、来源字段为旧值的行，读取时归一化。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 后端全量门禁通过，用例总数不低于基线（173 files / 2214 用例）。
- **SC-002**: 以固定输入 fixture（同一本体、同一 `depth`、同一澄清选择、同一 `hop` 配置）复现，改造前后留档逐字段比对：无澄清场景的差异**仅为** `source` → `origin`/`direction` 的机械映射；含澄清场景额外允许 `behaviors[]` / `tool_tip_behaviors[]` / `concepts[]` 新增澄清条目，其位置与去重须符合契约。两种场景下各数组**既有元素**的顺序必须完全一致。
- **SC-003**: 提示词快照测试零改动而全绿（证明模型输入未变）。
- **SC-004**: `agent-backend/src` 与 `specs/0{16,19,31,36}` 中不再存在以旧值作为来源语义的出现（可用 grep 验证）。
- **SC-005**: 历史 JSONL 行读取后具备新字段，且不抛异常（含坏行容忍）。
- **SC-006**: 等价性比对 MUST 使用可重复的固定输入 fixture，MUST NOT 以真实对话的两次运行结果为准（判定结果本身不确定）。

## Assumptions

- 留档无生产读取方（`IntentFocusStore.readAll` 在 `src` 中零调用，仅测试使用），因此改名不构成线上回归风险。
- `hop` 字段保留不动，与新增 `direction` 并存；二者关系（`direction='self'` ⟺ `hop=0`）在契约中写明即可，不做冗余校验。
- 现存 `FocusPath.direction`（`upstream`/`downstream`）与本次 `BehaviorDirection` 语义同源，保持同名同义，不引入第二套方向词。
- 本次不改动判定逻辑、发散算法与卡片铸造规则，只改留档形状与一处裁剪标记。

## 039 口径同步（2026-12-22）

- 记录顶层新增 `intent_focus_mode: 'non_llm' | 'llm'`（新写入的 `skipped` / `unconfigured` / `focused` / `empty` / `degraded` 行全部携带；旧行缺键读取按 `non_llm` 兼容，不回写，`schema_version` 保持 2）。
- `functions[].score` 放宽为 `number | null`（LLM 模式 `score = null`）；非 LLM 模式数值行为不变。
- `origin` 词表不变（`judged | rule | user`）：LLM 语义选中的技能/概念/行为/函数记 `judged`，由函数派生的取数行为记 `rule`；模式通过顶层 `intent_focus_mode` 区分，不修改 `origin` 枚举。
