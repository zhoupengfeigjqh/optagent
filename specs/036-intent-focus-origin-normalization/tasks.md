# Tasks: 意图聚焦来源词表归一（origin / direction）

**Input**: Design documents from `specs/036-intent-focus-origin-normalization/`

**Prerequisites**: [plan.md](./plan.md)、[spec.md](./spec.md)、[research.md](./research.md)、[data-model.md](./data-model.md)、[contracts/](./contracts/)、[quickstart.md](./quickstart.md)

**Tests**: 包含。宪章原则三为 NON-NEGOTIABLE：`domain/` 核心逻辑必须有单测，故每个用户故事都配测试任务。

**Organization**: 按用户故事分阶段，每个故事可独立实现与验证。

## Format: `[ID] [P?] [Story] Description`

- **[P]**：可与同阶段其他任务并行（不同文件、无未完成依赖）
- **[Story]**：`US1` / `US2` / `US3`；Setup / Foundational / Polish 阶段不带故事标签
- 路径均相对仓库根

## Phase 1: Setup

**Purpose**：建立等价性对比基线，避免"改完无法证明没变"。

- [x] T001 采集改造基线：记录 `agent-backend` 当前门禁用例数（173 files / 2214 用例），并构造**固定输入 fixture**（同一本体、同一 `depth`、同一 `hop`，分别覆盖「无澄清」与「含澄清」两种输入的改造前留档快照）到仓库外临时目录，供 SC-002 / SC-006 对比 — 目标：改造前留档样本
- [x] T002 [P] 通读并确认 8 个生产文件的改造点位与 [data-model.md](./data-model.md) 一致，无待确认项（本任务只读不改） — 文件 `agent-backend/src/domain/intent-focus/{types,store,record,run-record,run-outcomes,layers,expansion-stage,prompt,ontology-index,runner}.ts`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**：唯一枚举源。所有故事都引用它，故必须先落地。

**⚠️ CRITICAL**：本阶段完成前，任何故事都不能开始。

- [x] T003 在 `types.ts` 定义 `FocusOrigin = 'judged' | 'rule' | 'user'`、`BehaviorDirection = 'self' | 'upstream' | 'downstream'`、`ConceptDirection = Extract<BehaviorDirection, 'self' | 'upstream'>`，删除 `FocusCapabilitySource` 与 `BehaviorSource` 旧别名，并同步 `FocusCapability` / `ExpandedBehavior` 的 `source` 字段为 `origin`（`ExpandedBehavior` 另加 `direction`） — 文件 `agent-backend/src/domain/intent-focus/types.ts`

**Checkpoint**：`npx tsc --noEmit` 应报出全部待改点位（预期红），作为后续任务的清单。该红态仅限任务内中间状态，禁止以红态提交或交付；Phase 3 结束时必须恢复全绿（宪章原则八）。

---

## Phase 3: User Story 1 - 统一来源词表 (Priority: P1) 🎯 MVP

**Goal**：留档中不再出现 `auto` / `direct` / `concept_query` / `clarified` 作为来源值，方向与来源分离。

**Independent Test**：跑 `npx vitest run tests/unit/intent-focus-{record,layers,prompt,paths}.spec.ts` 全绿，且 `Select-String -Path agent-backend/src/**/*.ts -Pattern "'auto'|'concept_query'|'clarified'"` 零命中；提示词快照零改动。

### Implementation for User Story 1

- [x] T004 [P] [US1] 改造落盘类型：`CapabilityFocusRecord.source` → `origin` + `direction`；`ConceptFocusRecord.source` → `origin` + `direction`；`FocusCapabilityRecord.source` → `origin`（该层不写 direction） — 文件 `agent-backend/src/domain/intent-focus/store.ts`
- [x] T005 [US1] 三处来源写入改新枚举：行为 `'judged'`、函数 `'judged'`、取数行为 `'rule'`、澄清 `'user'`，字段名同步 `origin` — 文件 `agent-backend/src/domain/intent-focus/layers.ts`
- [x] T006 [US1] 改造映射函数：`toDirectRecord` → `origin='judged'` + `direction='self'`；`toExpandedRecord(direction)` → `origin='judged'` + 对应 `direction`；`toConceptQueryRecord` → `origin='rule'` + `direction='self'`；同步清理与改动相关的旧注释（宪章原则二：只留代码无法表达的"为什么"） — 文件 `agent-backend/src/domain/intent-focus/record.ts`
- [x] T007 [US1] 改造数组组装：`behaviors[]` 与 `tool_tip_behaviors[]` 按 `origin` + `direction` 生成，拼接顺序保持「直接命中 → 取数行为 → 上游/下游发散」 — 文件 `agent-backend/src/domain/intent-focus/record.ts`
- [x] T008 [P] [US1] 概念条目改双字段：直接关联 `origin='judged'` + `direction='self'`；上游概念 `origin='judged'` + `direction='upstream'` — 文件 `agent-backend/src/domain/intent-focus/ontology-index.ts`、`agent-backend/src/domain/intent-focus/runner.ts`
- [x] T009 [US1] 发散起点筛选改按 `origin`（`Exclude<FocusOrigin,'judged'>`），两次调用顺序保持 `rule` 在前、`user` 在后 — 文件 `agent-backend/src/domain/intent-focus/expansion-stage.ts`
- [x] T010 [US1] 裁剪标记与来源解耦：`BehaviorKind` → `TrimKind = 'rule' | 'other'`，四处 `findIndex` 与渲染映射同步（`user` 必须归入 `other` 侧）；同步清理与改动相关的旧注释（宪章原则二） — 文件 `agent-backend/src/domain/intent-focus/prompt.ts`

### Tests for User Story 1

- [x] T011 [P] [US1] 单测：判定命中为 `judged`+`self`、取数行为为 `rule`+`self`、发散项带正确 `direction`，且 `behaviors[]` / `tool_tip_behaviors[]` 元素顺序与改造前一致 — 文件 `agent-backend/tests/unit/intent-focus-record.spec.ts`
- [x] T012 [P] [US1] 单测：三层能力来源为 `judged`/`rule`/`user`，不再出现 `source` 键 — 文件 `agent-backend/tests/unit/intent-focus-layers.spec.ts`
- [x] T013 [P] [US1] 单测：裁剪优先级——`rule` 行先被丢弃、`other` 行最后丢弃，且 `user` 行可被丢弃 — 文件 `agent-backend/tests/unit/intent-focus-prompt.spec.ts`
- [x] T014 [P] [US1] 单测：概念条目方向只出现 `self`/`upstream`，不含 `downstream` — 文件 `agent-backend/tests/unit/intent-focus-ontology-index.spec.ts`、`agent-backend/tests/unit/intent-focus-paths.spec.ts`

- [x] T031 [P] [US1] 单测：发散起点集合顺序为「判定命中 → `rule` 起点 → `user` 起点」，直接在起点数组上断言，不靠 `behaviors[]` 顺序间接验证 — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`
- [x] T032 [US1] 快照零改动核对：`git diff` 确认 `intent-focus-prompt.spec.ts` 既有快照断言零改动且用例全绿；若必须改快照，回查提示词是否被意外改动 — 文件 `agent-backend/tests/unit/intent-focus-prompt.spec.ts`

**Checkpoint**：US1 完成即可独立验收（词表统一、提示词不变），无需 US2/US3。

---

## Phase 4: User Story 2 - 澄清条目在留档中完整可见 (Priority: P1)

**Goal**：澄清选中的行为与其关联对象在 `behaviors[]` / `tool_tip_behaviors[]` / `concepts[]` 可见，`origin='user'` 可区分，且不重复。

**Independent Test**：构造一次触发澄清并提交选择的聚焦，断言三个数组都含该条目且无重复；`concepts[]` 中能反查 `via_concept`。

### Implementation for User Story 2

- [x] T015 [US2] 留档组装时补入澄清行为：从 `layers.capabilities` 取 `origin='user'` 的行为，按 `(ontology_id, name)` 去重后追加到 `behaviors[]` 与 `tool_tip_behaviors[]` 的「澄清段」位置 — 文件 `agent-backend/src/domain/intent-focus/record.ts`
- [x] T016 [US2] 留档组装时补入澄清对象：从 `layers.objects` 取澄清行为关联的对象，去重后追加到 `concepts[]`（`origin='judged'`、`direction='self'`） — 文件 `agent-backend/src/domain/intent-focus/record.ts`
- [x] T017 [US2] 打通透传链路：`RecordFields` 与 `buildRecordDraft` 入参新增澄清条目/对象的可选字段，早退分支保持缺省为空 — 文件 `agent-backend/src/domain/intent-focus/run-record.ts`、`agent-backend/src/domain/intent-focus/run-outcomes.ts`、`agent-backend/src/domain/intent-focus/runner.ts`

### Tests for User Story 2

- [x] T018 [P] [US2] 单测：澄清提交后 `behaviors[]` 与 `tool_tip_behaviors[]` 均含 `origin='user'` 条目、位置在澄清段、与判定命中同名条目去重 — 文件 `agent-backend/tests/unit/intent-focus-record.spec.ts`
- [x] T019 [P] [US2] 单测：澄清对象进入 `concepts[]`，且发散条目的 `via_concept` / `from_concept` 都能在 `concepts[]` 中找到；澄清被跳过/超时时零 `user` 条目 — 文件 `agent-backend/tests/unit/intent-focus-runner.spec.ts`

**Checkpoint**：US1 与 US2 均独立可测；两条故事都完成后，一轮含澄清的对话留档自洽。

---

## Phase 5: User Story 3 - 历史 JSONL 仍可读 (Priority: P2)

**Goal**：旧行（`source` 旧值、无版本号）读取后归一化为新形状，未知值告警但不丢行。

**Independent Test**：`npx vitest run tests/unit/intent-focus-store.spec.ts` 全绿，覆盖六种旧值映射与未知值分支。

### Implementation for User Story 3

- [x] T020 [US3] `readAll` 增加归一化：无 `schema_version` 或条目含 `source` 时按 [data-model.md](./data-model.md) 的六条映射改写为 `origin`/`direction`，未知值记 warn（含行号与原值）并回退 `judged`+`self` — 文件 `agent-backend/src/domain/intent-focus/store.ts`
- [x] T021 [US3] 写入侧补齐版本号：`append` 时每行写 `schema_version: 2`，且不再输出 `source` 键 — 文件 `agent-backend/src/domain/intent-focus/store.ts`

### Tests for User Story 3

- [x] T022 [P] [US3] 单测：六种旧值（`direct`/`auto`/`concept_query`/`upstream`/`downstream`/`clarified`）逐一映射正确 — 文件 `agent-backend/tests/unit/intent-focus-store.spec.ts`
- [x] T023 [P] [US3] 单测：未知 `source` 值触发一次 warn 且整行仍返回；v2 行读回不含 `source` 键、`schema_version` 为 2 — 文件 `agent-backend/tests/unit/intent-focus-store.spec.ts`

**Checkpoint**：三个故事各自独立可验；All done 后留档新旧同构。

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**：规格回写与全量回归（宪章原则一 MUST 回写；原则一还要求登记破坏性变更）。

- [x] T024 [P] 回写 016 取值表：`concept_query` 作为来源值的描述改为 `origin='rule'`，并注明新字段 — 文件 `specs/016-ontology-skill-focus/spec.md`、`specs/016-ontology-skill-focus/data-model.md`
- [x] T025 [P] 回写 019 记录章节：`behaviors[]` / `tool_tip_behaviors[]` / `concepts[]` 的 `source` 描述改为 `origin` + `direction`，`upstream`/`downstream` 明确定义为方向 — 文件 `specs/019-intent-focus-expansion/spec.md`
- [x] T026 [P] 回写 031 并登记解禁：`data-model.md` 来源表、`quickstart.md` 断言口径、`contracts/focus-layers.md` 字段名同步，并在 `spec.md` 修订记录中登记「既有字段一字不改」在本特性范围内解除 — 文件 `specs/031-intent-focus-layered/{spec,data-model,quickstart}.md`、`specs/031-intent-focus-layered/contracts/focus-layers.md`
- [x] T027 静态残留检查：确认 `agent-backend/src` 内不再以旧值表达来源（仅允许读取归一化映射表内的字符串比较），并核对 `prompt.ts` 不再引用来源枚举做裁剪 — 文件 `agent-backend/src/domain/intent-focus/`
- [x] T028 跑全量门禁：`cd agent-backend && npm run gate`，要求 typecheck / lint / 覆盖率（≥80%）/ build 全通过，用例总数不低于 173 files / 2214 用例 — 文件 `agent-backend/package.json`
- [ ] T029 执行 [quickstart.md](./quickstart.md) 场景 D：起后端并发起一轮命中本体的对话，核对留档 `schema_version` / `origin` / `direction` / 无 `source`（结构正确性）；等价性比对改用 T001 的固定 fixture 复现并逐字段比对 `prompt`，MUST NOT 用两次真实对话对比（SC-006） — 文件 `specs/036-intent-focus-origin-normalization/quickstart.md`
- [x] T030 跨侧零改动核对：`git status` 中 `frontend/`、`admin-backend/`、`admin-frontend/`、`laya-service/`、`bom-service/` 无改动；若出现改动须回查是否越界 — 文件 `specs/036-intent-focus-origin-normalization/plan.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup（Phase 1）**：无依赖，立即开始
- **Foundational（Phase 2，T003）**：依赖 Setup；**阻塞全部故事**
- **US1（Phase 3）**：依赖 T003；MVP
- **US2（Phase 4）**：依赖 T003 与 US1 的 `record.ts` 组装（T006/T007）
- **US3（Phase 5）**：依赖 T003 与 T004（落盘类型）
- **Polish（Phase 6）**：依赖三故事完成

### 文件冲突提示（不可并行）

| 文件 | 涉及任务 |
|---|---|
| `record.ts` | T006、T007、T015、T016（顺序执行） |
| `store.ts` | T004、T020、T021（顺序执行） |
| `runner.ts` | T008、T017（顺序执行） |
| `tests/unit/intent-focus-runner.spec.ts` | T019、T031（顺序执行） |

### 可并行组

- T002 与 T001 并行（不同动作）
- T004 与 T008 可并行（不同文件）
- T011 / T012 / T013 / T014 / T031 全并行（不同测试文件；T031 与 T019 同为 `runner.spec.ts`，二者需串行）
- T024 / T025 / T026 全并行（不同规格文件）
- T018 / T019 可并行；T022 / T023 可并行

---

## Parallel Example: User Story 1

```bash
# 实现阶段后半段可并行（不同文件）
Task: "概念条目双字段 — ontology-index.ts / runner.ts (T008)"
Task: "发散起点按 origin 筛选 — expansion-stage.ts (T009)"

# 测试阶段全并行
Task: "record 映射单测 (T011)"
Task: "layers 来源单测 (T012)"
Task: "prompt 裁剪优先级单测 (T013)"
Task: "概念方向单测 (T014)"
```

---

## Implementation Strategy

### MVP First（仅 US1）

1. T001 ~ T003（基线 + 枚举源）
2. T004 ~ T010（实现）
3. T011 ~ T014、T031、T032（测试与快照核对）
4. **STOP & VALIDATE**：词表统一、提示词快照零改动 → 可独立交付

### Incremental Delivery

1. Setup + Foundational → 枚举源就绪
2. US1 → 词表归一（MVP，留档可读性改善）
3. US2 → 澄清条目补全（留档自洽）
4. US3 → 旧行兼容（历史数据可用）
5. Polish → 规格回写 + 全量回归

### 风险控制顺序

T010（裁剪解耦）必须在 T013（裁剪测试）之前完成并独立验证；否则裁剪逻辑与来源耦合会导致提示词超长且难以定位。

---

## Notes

- [P] 仅表示**不同文件**可并行；同一文件的多个任务必须串行
- 等价性验证只认三条：`prompt` 逐字节一致、数组顺序一致、`chat-intent-focus.spec.ts` 断言零改动
- 每个故事结束时跑该故事范围内的测试，Polish 阶段才跑全量
- 等价性只认固定 fixture（SC-006）：真实对话仅用于结构核对，不做前后比对
- 本次为破坏性落盘变更，提交信息 MUST 标注 `schema_version: 2`

---

## 实现记录（2026-12-03）

**已改生产代码**：`types.ts`（三套枚举）、`store.ts`（记录类型 + `normalizeRecord` + `schema_version`）、`record.ts`（映射 + 澄清入档 + 概念补全）、`layers.ts`（三处写入）、`expansion-stage.ts`（按 `origin` 筛选）、`prompt.ts`（`TrimKind` 解耦）、`ontology-index.ts` / `runner.ts`（概念 `direction`）。

**T017 结论：无需改动**。澄清数据已随 `RecordInput.layers` 传入（031 既有通道），组装侧直接从 `layers.capabilities` / `layers.objects` 取用即可，`RecordFields` 与早退分支保持不变。

**T003 的 `ExpandedBehavior.direction` 定案**：不加该字段。发散方向由所在数组（`upstreamBehaviors` / `downstreamBehaviors`）决定，加字段会产生第二真源；`toExpandedRecord(direction)` 继续由调用方传入。

**T032 结果：提示词零改动，快照有 1 处预期变更**。`027 输入重写` 快照新增顶层 `schema_version: 2`（其余逐字节不变），已用 `vitest -u` 更新；`prompt` 字段本身未变，符合 SC-003 本意。

**新增测试文件（3 个 / 23 用例）**：
- `tests/unit/intent-focus-store-normalize.spec.ts`（13）：六种旧值映射、v2 原样返回、概念 `downstream` 回退、未知值告警且保留整行、缺键不抛。
- `tests/unit/intent-focus-record-clarified.spec.ts`（6）：澄清行为与对象入档、去重、顺序、无澄清时零 `user`。
- `tests/unit/intent-focus-expansion-start.spec.ts`（4）：起点顺序「判定命中 → rule → user」、无对象不起点、函数不入行为起点。

**门禁结果**：`typecheck` / `lint` / `build` 通过；`npm run test:all` **176 files / 2237 用例全绿**（基线 173 / 2214）。

**规格回写（T024–T026）**：
- 016 `data-model.md`：行为条目注释、`behaviors` 口径、新增 036 覆盖条目；`spec.md`：Q&A 段、FR-070、FR-051 的来源语义、发散行为属性。
- 019 `spec.md`：FR-004 验收口径改为 `direction`；记录字段说明改为 `origin` + `direction`。
- 031 `data-model.md`：`source` 三态表改为 `origin` 三态 + `direction` 说明、示例 JSON；`quickstart.md`：断言取值；`contracts/focus-layers.md`、`contracts/intent-clarification.md`、`contracts/README.md`：`clarified` → `user`；`spec.md`：新增 **v1.3** 修订行，显式登记「既有字段一字不改」（R-010）在本版范围内解除。

**覆盖率（T028）**：All files 语句 88.91% / 分支 82.33% / 函数 90.23% / 行 90.56%，均 ≥ 80%；176 files / 2237 用例全绿。

**仅剩 T029**：真实对话核对，需运行环境与登录态，留给人工执行。
