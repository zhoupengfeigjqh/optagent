# Quickstart：验证 `origin` / `direction` 归一

**前置**：仓库根已 `npm ci`（`agent-backend`）；全部命令在 `agent-backend` 目录执行；测试仅宿主机本地运行（宪章原则三）。

## 场景 A：静态词表核验

**目的**：确认源码里不再有「以旧值表达来源」的分支。

```powershell
cd agent-backend
Select-String -Path src/**/*.ts -Pattern "source === '(auto|direct|concept_query|clarified|upstream|downstream)'"
```

**通过标准**：零命中。旧值字符串比较只允许出现在读取归一化的**单一函数**（`normalizeSource()`）内，可用 `Select-String -Pattern 'normalizeSource'` 定位确认其不存在于其他文件。

```powershell
Select-String -Path src/domain/intent-focus/*.ts -Pattern "'auto'|'concept_query'|'clarified'"
```

**通过标准**：零命中（`'direct'` / `'upstream'` / `'downstream'` 允许出现在方向相关代码，但 MUST NOT 出现在来源字段赋值处）。

## 场景 B：单元测试

```powershell
npx vitest run tests/unit/intent-focus-record.spec.ts tests/unit/intent-focus-layers.spec.ts `
  tests/unit/intent-focus-prompt.spec.ts tests/unit/intent-focus-store.spec.ts `
  tests/unit/intent-focus-runner.spec.ts tests/unit/intent-focus-paths.spec.ts `
  tests/unit/intent-focus-ontology-index.spec.ts
```

**通过标准**：全绿，且以下四条新断言存在并通过：

| 断言 | 位置 |
|---|---|
| 判定命中条目为 `judged` + `self` | `intent-focus-record.spec.ts` |
| 澄清条目出现在 `behaviors[]` 末尾段（`user` + `self`），且不重复 | `intent-focus-record.spec.ts` |
| 澄清对象出现在 `concepts[]`（`judged` + `self`） | `intent-focus-record.spec.ts` |
| 裁剪顺序：`rule` 先丢、`user` 最后丢 | `intent-focus-prompt.spec.ts` |

## 场景 C：集成测试（真实一轮聚焦）

```powershell
npx vitest run tests/integration/chat-intent-focus.spec.ts
```

**通过标准**：全绿。该文件原有断言 SHOULD 零改动——因为它不断言 `source` 取值；若必须改动，说明改造触碰了行为而非仅改形状，需回查 `plan.md` 的等价性约束。

## 场景 D：留档人工核对

**步骤**：

1. 起后端（`npm run dev`，约 1 分钟监听 3000）。
2. 在工作台发起一轮命中本体的对话（意图聚焦开启）。
   > 本场景只验证**结构正确性**。等价性比对（SC-002）MUST 用固定输入 fixture 复现，不得以两次真实对话结果对比——判定结果本身不确定（见 [spec.md](./spec.md) SC-006）。
3. 打开对应 JSONL：

```powershell
Get-ChildItem -Recurse .opt-agent -Filter intent-focus.jsonl |
  Sort-Object LastWriteTime | Select-Object -Last 1 |
  ForEach-Object { Get-Content $_.FullName -Tail 1 }
```

**通过标准**：

| 检查点 | 期望 |
|---|---|
| 顶层有 `schema_version` | 值为 `2` |
| 条目无 `source` 键 | 全文搜索 `"source"` 在该行为 0 次 |
| `behaviors[]` / `tool_tip_behaviors[]` / `concepts[]` 每条带 `origin` | 取值 ∈ `judged` / `rule` / `user` |
| `behaviors[]` 带 `direction` | 取值 ∈ `self` / `upstream` / `downstream` |
| `concepts[].direction` | 不含 `downstream` |
| `prompt` 字段 | 与改造前的同一输入对比逐字节一致 |

## 场景 E：旧行读回

**目的**：历史 JSONL 不被改名破坏。

**步骤**：任取一条改造前写入的旧行（`source` 旧值、无 `schema_version`），通过读取接口或测试读取该会话留档。

**通过标准**：

| 检查点 | 期望 |
|---|---|
| 不抛异常、整行保留 | 是 |
| 旧 `source='direct'` | 归一化为 `origin='judged'` + `direction='self'` |
| 旧 `source='clarified'` | 归一化为 `origin='user'` + `direction='self'` |
| 旧 `source='upstream'` | 归一化为 `origin='judged'` + `direction='upstream'` |
| 未知值 | 出现一条 warn 日志（含行号与原值），该行仍返回 |

## 场景 F：全量门禁

```powershell
npm run gate
```

**通过标准**：

- `typecheck` / `lint` 无错误；
- 覆盖率不低于宪章地板（后端核心逻辑 ≥ 80%）；
- `build` 成功；
- 用例总数不低于改造前基线（173 files / 2214 用例）。

## 验收对照

| spec 条目 | 验证场景 |
|---|---|
| FR-001 / FR-002 | A + D |
| FR-003 | D |
| FR-004 | B（澄清入档断言） |
| FR-005 | B（concepts 断言）+ D |
| FR-006 | E |
| FR-007 / FR-008 | B（裁剪顺序断言）+ D（prompt 逐字节） |
| FR-009 | B（顺序断言） |
| FR-010 | 人工检查 `specs/0{16,19,31}/` 取值表是否含旧值 |
| FR-011 | 确认 `git status` 中 frontend / admin-* / laya / bom 零改动 |

## 回滚

本特性只改变留档形状与一处裁剪标记，回滚即 `git revert`。已写入的 v2 行在回滚后会被旧代码按未知字段忽略（顶层多一个 `schema_version` 键、条目多 `origin` / `direction` 键，旧读取方不校验），不会阻塞对话。
