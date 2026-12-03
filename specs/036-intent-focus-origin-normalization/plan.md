# Implementation Plan: 意图聚焦来源词表归一（origin / direction）

**Branch**: `ncc-1124`（工作分支；特性目录与分支名不一致，脚本按分支推断会指向 034，故本特性目录由人工按编号落位） | **Date**: 2026-12-03 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/036-intent-focus-origin-normalization/spec.md`

## Summary

把 `intent-focus.jsonl` 的 4 套来源词表（`auto` / `direct` / `concept_query` / `clarified` 及混入的方向 `upstream` / `downstream`）收敛为两套正交枚举：`origin`（`judged` | `rule` | `user`）与 `direction`（`self` | `upstream` | `downstream`）。同时把澄清条目补进 `behaviors[]` / `tool_tip_behaviors[]` / `concepts[]`，新增 `schema_version=2`，读取旧行时归一化。

技术路径：只改业务层（`domain/intent-focus/`）的类型、映射与一处裁剪标记，不动路由、不新增端点、不新增依赖。提示词文本与各数组顺序 MUST 逐字节保持，等价性由现有快照测试与新增断言共同锁定。

## Technical Context

**Language/Version**: TypeScript 5.x（ESM）/ Node.js 20+

**Primary Dependencies**: Fastify 5、Vitest（均为既有依赖，本特性不新增）

**Storage**: 文件系统 JSONL（`agent-backend/.opt-agent/users/{uid}/agent-data/{agent}/threads/{tid}/intent-focus.jsonl`），无数据库参与

**Testing**: Vitest；后端单测 + 集成测试；全部在宿主机本地执行（宪章原则三）

**Target Platform**: 交付 Linux 容器运行；本地测试 Windows 宿主机

**Project Type**: web-service（仅 `agent-backend` 业务层；`frontend` 与 `admin-*` 零改动）

**Performance Goals**: 不新增端点；留档写入仍为单行追加，复杂度不变；不涉及 P95 口径

**Constraints**: 提示词文本逐字节不变；`behaviors[]` / `tool_tip_behaviors[]` / `concepts[]` 元素顺序不变；历史行必须可读

**Scale/Scope**: 生产代码 8 个文件、测试 9 个文件（约 56 处断言）、规格文档约 10 个

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 判定 | 依据 |
|---|---|---|
| 一 中文文档与规格驱动 | PASS | 三件套已建（`spec.md` → 本文件 → `tasks.md`）；016 / 019 / 031 取值表在本特性内回写，并登记破坏性变更 |
| 二 代码质量与模块化 | PASS | 单一职责：枚举与映射集中在一处；预估新增/修改文件均 < 500 行（最大 `record.ts` 260 行 → 约 280 行）；改动同步清理旧注释 |
| 三 测试完备性 | PASS | 新增枚举映射、澄清入档、归一化均有单测；集成测试覆盖一轮真实留档写入；无新端点 |
| 四 无障碍 | N/A | 无任何 UI 改动（前端零引用，已实测） |
| 五 性能与数据一致性 | PASS | 留档为行追加，不引入事务需求；无 N+1；写入顺序与现状一致 |
| 六 技术治理与依赖 | PASS | 零新增依赖；不引入新基础设施 |
| 七 接口契约与一致性 | PASS | 变更限于内部留档契约（非 HTTP 端点）；前端 / admin / laya / bom 实测零引用；契约文档（`contracts/`）同步更新 |
| 八 测试与部署简单可控 | PASS | 沿用既有单条门禁（后端 `npm test` / `npm run gate`），不新增步骤 |
| 九 优雅降级与可观测 | PASS（需实现约束） | 旧行值为未知时 MUST 记 warn 并回退为 `judged` + `self`，不得静默丢弃整行 |

**存量补测待办结论（宪章待办 1）**：宪章登记的前端 20 个 0% 模块（实际剩余 api 8 / composables 8）**不在本特性范围内发起补测**，理由是本特性不触碰 `frontend`，在此处补测会把无关范围卷入一次破坏性落盘变更。顺序与范围结论：维持宪章 2.0.2 登记，留待首个真正牵涉前端 `api` / `composables` 行为的特性在其 `plan.md` 内执行。

## Project Structure

### Documentation (this feature)

```text
specs/036-intent-focus-origin-normalization/
├── spec.md              # 已完成
├── plan.md              # 本文件
├── research.md          # Phase 0 输出
├── data-model.md        # Phase 1 输出
├── contracts/           # Phase 1 输出
│   ├── README.md
│   └── intent-focus-record.md
├── quickstart.md        # Phase 1 输出
└── tasks.md             # /speckit.tasks 输出（本命令不创建）
```

### Source Code (repository root)

```text
agent-backend/
├── src/domain/intent-focus/
│   ├── types.ts            # 枚举定义（FocusOrigin / BehaviorDirection）
│   ├── store.ts            # 落盘记录类型 + readAll 归一化 + schema_version
│   ├── record.ts           # 留档映射（origin / direction 组装，补澄清条目）
│   ├── run-record.ts       # RecordFields 透传（新增澄清条目入参）
│   ├── run-outcomes.ts     # 早期返回分支的默认字段
│   ├── layers.ts           # 三处来源写入
│   ├── expansion-stage.ts  # 发散起点筛选与顺序
│   ├── prompt.ts           # 裁剪优先级标记（与来源解耦）
│   ├── ontology-index.ts   # 概念来源写入
│   └── runner.ts           # concepts 组装 + 澄清合并后的留档调用
└── tests/
    ├── unit/intent-focus-{record,layers,prompt,paths,ontology-index,runner,store}.spec.ts
    └── integration/chat-intent-focus.spec.ts
```

**Structure Decision**: 单项目（`agent-backend`）内的一个业务子域改造，沿用现有 `domain/intent-focus/` 分层；不新增目录，不新增跨层调用。新增的枚举与映射放在 `types.ts`（类型）与 `record.ts`（映射），避免为两个常量单独建文件。

## Phase 0 研究结论（详见 [research.md](./research.md)）

1. 枚举命名取 `judged` / `rule` / `user`，弃用 `auto`（歧义：自动 vs 人工）与 `direct`（只表达 hop=0）。
2. 方向与跳数并存：`direction` 表达相对位置，`hop` 保留原值，不做冗余校验。
3. 澄清入档**不回写 `capabilitySelection`**，在留档组装处从 `layers.capabilities` 取 `origin='user'` 补入，避免与 `expansionStartBehaviors` 已有起点重复发散。
4. 兼容策略：写新值 + 顶层 `schema_version=2`，读时归一化旧值；不双写。

## Phase 1 设计产物

- [data-model.md](./data-model.md)：`FocusOrigin` / `BehaviorDirection` / 记录 v2 字段表与 v1→v2 映射。
- [contracts/intent-focus-record.md](./contracts/intent-focus-record.md)：留档 JSONL 的 v2 契约（字段、取值域、顺序、兼容规则）。
- [quickstart.md](./quickstart.md)：本地验证场景（单测断言、留档对比、旧行读回）。

## Complexity Tracking

无宪章违规项。下表是**实现期风险登记**；上方 Constitution Check 只作原则判定，不复述细节，避免两处口径漂移。

| 风险登记 | 说明 | 处置 |
|---|---|---|
| 破坏性落盘变更 | 旧行 `source` 字段在新代码下不再写入；依赖旧字段的下游分析会失效 | 读取归一化 + `schema_version` 断代；本特性内回写 031「既有字段一字不改」的解禁说明 |
| 提示词等价性 | 裁剪标记若误与来源耦合，`origin='user'` 的行可能永远不被裁剪 | FR-007/008 明确解耦；新增「rule 先丢、user 最后丢」断言 |
| 数组顺序 | 澄清条目补入位置若变化，卡片候选顺序随之变化 | FR-009 固定拼接顺序；新增顺序断言 |
