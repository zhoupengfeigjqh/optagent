# 035 实施计划：BOM 合并异步化与单工作簿交付

**Branch**: `035-bom-merge-async` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md) | **Contract**: [contracts/bom-merge-async.md](./contracts/bom-merge-async.md)

**Input**：6 条澄清全部收敛（Q1 口径、Q2 `needs_review` 处置、Q3 交付形态、Q4 重启、Q5 并发、Q6 缓存延后），无待澄清项。

## 1. 摘要

三件事，按依赖顺序：

1. **受理与排队**：`bom_merge` 只做 `resultUrl` 校验 + 入队，立即返回 `{job_id, status:"accepted"}`；单 worker 串行消费，队列容量 8，满则受理前拒绝（`merge_job.py` 新增，承担 job_id、队列、任务编排与回写）。
2. **单次交付**：任务结束只 POST 一次——有插入行、或虽无插入行但有记录时给 `.xlsx`（主表 + 问题清单），既无插入行也无记录时给 `.json`（`status: success|failed` + 计数）。`file_space.deliver` 由「只传文件路径」泛化为「字节 + 文件名 + 摘要」。
3. **问题进表与列级跳过**：`workbook_issues.issue_rows` 把 `records` 投影成问题清单行，`office_writer` 把行交给两个写出引擎；`service.map_child` 的 pending 分支不再 `raise`，非关键列跳过、关键列跳过整份子表且不记 error。

不引入依赖、不改平台代码、不新增端点。

## 2. Technical Context

**Language/Version**：Python 3.12（容器 `python:3.12-slim-bookworm`）

**Primary Dependencies**：`mcp`（FastMCP）、`httpx`、`anyio`、LibreOffice UNO（Linux）/ Excel COM（Windows）。**零新增依赖**

**Storage**：进程内队列与日志；不落盘（与 v2「服务不写本地磁盘」一致）

**Testing**：`bom-service-v2/smoke_test.py`（容器内、桩模型 + 桩文件服务，唯一的既有门禁）+ 本地 `python -m py_compile` + `workbook_issues` 纯函数自检

**Target Platform**：Linux 容器（单进程、单 worker）；开发机 Windows（COM 写出引擎）

**Project Type**：MCP 服务（streamable-http）

**Performance Goals**：受理 P95 ≤ 500ms（口径见 §8）；单任务耗时不设上限（异步设计的目的）

**Constraints**：单文件 ≤ 500 行；任务串行；回写单次；`summary` ≤ 200 字符

**Scale/Scope**：改动 7 个既有文件 + 新增 2 个模块；平台侧 0 文件

## 3. Constitution Check

*GATE：Phase 0 前通过；实现后复核。*

| 原则 | 判定 | 依据 |
|---|---|---|
| 一、中文文档与规格驱动 | PASS | 本目录 5 份产物（spec / plan / tasks / contracts / quickstart）全中文；实现与规格同批提交；`异步MCP服务接入约定.md` 同批补条文 |
| 二、代码质量与模块化 | PASS | 队列/编排落 `merge_job.py`，记录投影落 `workbook_issues.py`，写出引擎保持「只渲染 plan」；新增文件均 < 200 行；注释只留平台约束与协议怪癖 |
| 三、测试完备性 | PASS（口径调整） | 主体位于 `bom-service-v2`，**不在宪章受约束四侧内**（宪章文首待确认项未含 bom），沿用其唯一门禁 `smoke_test.py` 并扩充覆盖 FR-002/004/005/007/008/010/012/015-020/022-025；纯函数投影另做本地自检 |
| 四、无障碍 | N/A | 无界面改动 |
| 五、性能与一致性 | PASS | §8 记录 P95 口径与实测；队列 + 单 worker 提供并发控制；任务内无共享可变状态；xlsx 写临时目录、交付后随 `TemporaryDirectory` 清理 |
| 六、依赖治理 | PASS | 零新增依赖；`queue` / `threading` / `json` 均为标准库 |
| 七、接口契约一致性 | PASS | MCP 工具响应与回写形状写入 `contracts/bom-merge-async.md`；平台侧无类型/端點变更（证据见 §5） |
| 八、测试部署简单可控 | PASS | `docker compose exec -T bom python smoke_test.py` 单条命令；本地 `py_compile` 一条命令；失败均非零退出 |
| 九、优雅降级与可观测 | PASS | 队列满受理前拒绝；任务异常转失败交付；回写失败记结构化日志不重试；待确认不阻断其余列 |

**存量补测待办结论（宪章文首第 1 条，MUST 给出）**：本次**不发起**前端存量补测专项，也不因本特性改变其范围。剩余清单（`src/api` 8 个、`src/composables` 8 个）继续挂账；建议仍按「下一次实际改动到该模块时同批补齐」执行，若要集中补齐则另立特性并单独立项，不并入 035。

**Phase 1 复核**：无新增违规；无 Complexity 例外。

## 4. 技术决策

| 编号 | 决策 | 关键理由 |
|---|---|---|
| D1 | 队列用 `queue.Queue(maxsize=8)` + 单个 daemon 线程消费 | 标准库即可；容量判定在 `put_nowait` 的 `Full` 上，天然是原子操作 |
| D2 | 任务体仍是同步函数，跑在 worker 线程里 | 计算与写盘都是阻塞调用；不占事件循环，也不与 `anyio` 线程池互相挤占 |
| D3 | 受理阶段只做 `checked_url` + 入队 | 满足 FR-002；把下载留给任务体，避免受理耗时随文件大小漂移 |
| D4 | 有行 → xlsx，无行 → JSON；不区分 `completed/partial/needs_review` 的交付形态 | 用户要「一个 Excel」；无行时没有文件可给，只能 JSON |
| D5 | `file_space.deliver` 改收字节 | 成功与失败共用一条回写路径，避免两份 POST 实现 |
| D6 | 问题清单只收 `error/warning/notice` | `FIELD_MAPPING` 可达数百条且已在主表列值中体现，写进去只会淹没信号 |
| D7 | 记录投影（`workbook_issues`）与写出引擎（UNO / COM）分离 | 两端只渲染同一份行数组，结构一致性由投影单点保证（FR-020） |
| D8 | pending 不再 `raise`：先记 `REVIEW_COLUMNS`，再判关键列 | 消除「每个父行一条 SOURCE_FAILED」的噪音；关键列未知时返回空行而非错误 |
| D9 | 关键列缺失且无 pending 时仍 `raise` | 那是真正的映射错误（用户没提供、模型也没识别），必须让任务失败可见 |
| D10 | `summary` 统一由 `merge_job.summary_text` 生成并裁剪到 200 字符 | 铃铛标题是单行省略号，结论必须在最前 |
| D11 | 不实现映射缓存 | 需要按输入指纹缓存 `recognize()` 结果并与 `confirmed_columns` 关联；本次收益不明，列为 P2 |
| D12 | 编号为空的行照写，且从「可展开行」的判定里摘出去 | 它多为编号合并单元格的续行；写入才符合业务预期，但不能当父件、不能参与重复/冲突判定，否则整份子表会被误杀 |
| D13 | 风险跟着**行对象**走（`PlanRow.risk`），到写盘时才降级成 `risks` 并行数组 | 行数组是唯一能穿过 `expand` / `operations` 的载体；用 `list` 子类不改变既有取值与序列化语义 |
| D14 | 主表以**可写**方式打开，只 `storeToURL` 到输出副本 | 实测只读加载时 `setString` 有效但 `CharColor`/列宽/加粗被静默忽略；原文件仍不会被改 |

## 5. 文件级设计

### 5.1 新增 `bom-service-v2/merge_job.py`

- `new_job_id(now=None) -> str`：`bom_<毫秒>_<8hex>`。
- `JobQueue`：`submit(fn)` / `qsize()`；容量满抛 `JobBusyError`（`ValueError` 子类），受理方转成可读工具错误。
- `run_merge_job(...)`：下载 → `plan_merge` → 计数与待确认数 → 有行则 `write_excel` + `deliver`；无行则交付 JSON；任一异常转失败交付。
- `summary_text(rows, counts, review)` / `counts_of(records)` / `review_count(records)`。
- 结构化日志一行一条：`bom.job.accepted|start|done|failed|delivered`。

### 5.2 `bom-service-v2/mcp_server.py`

- `bom_merge` 改 `async def`，去掉 `@background_job`（受理是纯计算，不需要线程）；保留 schema 与 `resultUrl`。
- 返回 `{"job_id","status":"accepted","message":"已受理，正在后台合并；完成后结果出现在后台记录里，无需重复提交。"}`。
- 删除 `pending` 判定与 `worker` 锁（串行由队列负责）。

### 5.3 `bom-service-v2/service.py`

`map_child` 的 pending 段改为：

1. 收集 pending 与 pairs 后，若有 pending → 记一条 `REVIEW_COLUMNS`（含 `requires_user_confirmation` / `columns`）。
2. 计算 `missing = [item, position] - 已映射主表列`。
3. `missing` 非空：有 pending → `return []`（该子表本次不产行）；无 pending → `raise`（真映射错误）。
4. `missing` 为空：继续按 pairs 产行（待确认列留空）。

### 5.4 新增 `bom-service-v2/workbook_issues.py`

`issue_rows(records) -> list[list[str]]`：表头 7 列；级别中文映射；位置由 `sheet/header_row/row/column/cell` 组合；详情为剩余字段的 JSON（截断 8000 字符，`default=str`）；无记录时返回表头 + 一行「本次合并没有需要处理的问题」。

### 5.5 `bom-service-v2/office_writer.py`

`write_excel(master, sheet, operations, output, issue_rows=None)`：plan 增 `issues` / `issue_sheet`；其余不变。

### 5.6 `bom-service-v2/calc_writer.py`（Linux）

插入行后，若 plan 有 `issues`：`Sheets.insertNewByName` 建表（重名追加 ` (2)`）→ 逐格写值（数值走 `setValue`，其余 `setString`）→ 表头 `CharWeight=150` → 设列宽。

### 5.7 `bom-service-v2/engine/excel_write.ps1`（Windows）

同上语义：`Worksheets.Add()` → `Move` 到末尾 → 重名检测与追加 → 逐格 `Value2`（字符串先设 `NumberFormat='@'`）→ 首行加粗 → 列宽。

### 5.8 `bom-service-v2/file_space.py`

`deliver(data: bytes, filename, summary, result_url) -> {"filePath": str}`：单次 POST（`application/octet-stream`），5 MiB 前置判定，200/202 且响应含 `path` 才成功。

### 5.9 文档

- `异步MCP服务接入约定.md`：新增「§4.8 文件型异步产出（单次回写）」——允许 body 为文件本体、结论只放 `summary`，同类工具不再另发 JSON；明确「一条记录」的口径。
- `bom-service-v2/README.md`：工具语义改「立即受理」、状态表更新、Excel 结构说明。

## 6. 平台侧影响结论（无代码改动）

| 断言 | 证据 |
|---|---|
| `resultUrl` 仍由平台按 schema 自动注入 | `agent-backend/src/infra/mcp/async-result-url.ts:9-25` |
| 后台记录对文件产出有「打开 / 下载文件」分支 | `frontend/src/components/chat/ProducedBell.vue:134-155` |
| `临时空间/后台产出` 只读放行，`.xlsx` 返回多 sheet | `agent-backend/src/routes/files.ts:157-168` |
| 记录标题取自 POST 的 `summary` | `agent-backend/src/routes/files-put.ts:116`、`produced.ts:96-109` |
| 只 POST 一次即一条记录 | `produced.ts:81-116`（每次 POST 写一个文件 + 一个 meta） |

需要人工在平台侧完成、但不属代码改动的事项：`bom` 服务的工具描述重新同步（模型需要知道「立即受理、无需重复提交」），以及确认该工具仍在数字人的授权清单内。

## 7. 测试计划

| 层级 | 用例 | 覆盖 |
|---|---|---|
| 冒烟（容器内） | 受理后轮询桩服务直到 1 次 POST；断言 xlsx 存在、可被 `xlsxToSheets` 等价解析、含 `问题清单` | FR-008/009/014/015/017 |
| 冒烟 | 失败注入（下载 404）→ 1 次 JSON POST，`status:"failed"` | FR-007/010/013 |
| 冒烟 | `JobQueue(capacity=1)`：在途任务占位后第三个入队抛 `JobBusyError`（MCP 层拒绝未做端到端用例，见 §9） | FR-004/006 |
| 冒烟 | 待确认输入：非关键列 → 有行且问题清单含 `REVIEW_COLUMNS`；关键列 → 无行、无 `SOURCE_FAILED` | FR-021/022/023/024 |
| 冒烟 | 带 `confirmed_columns` 重调 → 完成且无待确认 | FR-025 |
| 冒烟 | 子表中间行编号为空、其余有值 → 三行全部写入、无重复判定、问题清单「提示」第 3 行 | FR-029~032 |
| 冒烟 | 风险行红字：空编号行 `B4` 红、待确认行 `A3` 红、正常行不红、确认后 `A3` 不红 | FR-033~036 |
| 冒烟 | 主表自带 `问题清单` sheet → 新表名 `问题清单 (2)` | FR-018 |
| 本地 | `python -m py_compile` 全部改动文件 | 语法 |
| 本地 | `workbook_issues` 自检（脚本内的 `__main__`）：无记录 / 普通记录 / 不可序列化 / 超长 | FR-019 |

## 8. 性能与一致性

- **受理 P95 口径**：`new_job_id()` + `JobQueue.submit()`（受理体的全部工作，不含 MCP 传输与参数校验）连续 10 次，取第 95 百分位。
  **实测（2026-12-02，容器内）**：0.003 / 0.004 / 0.005 / 0.007 / 0.008 / 0.009 / 0.009 / 0.04 / 0.082 / 0.666 ms，
  **P95 = 0.082ms**（远低于 500ms 门限）。线上以服务日志的 `bom.job.accepted` 行为准。
- **并发控制**：单 worker 串行 + 有界队列；并发场景由冒烟（容量 1）覆盖。
- **原子性**：任务内所有产出写在 `TemporaryDirectory`，交付成功后才随目录清理；不存在「半个文件落进用户空间」的路径。
- **有界重试**：回写失败不重试；平台侧也不再因超时重试（受理即成功）。

## 9. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 进程重启丢任务 | 该任务无记录 | 已接受（Q4）；日志留「已受理」行；后续如需可靠性另立特性 |
| 单 worker 导致排队 | 高峰受理后等待变长 | 容量满即拒绝并提示稍后重试；不静默排队到无限 |
| `summary` 只有 200 字符 | 结论信息量受限 | 结论前置 + 指向问题清单；明细一律进 Excel |
| 平台「状态」恒 done | 用户可能误读为业务成功 | `summary` 以「失败 · 」开头；问题清单首行给结论 |
| LibreOffice 写盘失败 | 无 xlsx | 转 JSON 失败交付，日志含 stderr 尾部 |
| 首次交付「可能已落盘但响应丢失」 | 补发的失败 JSON 会成第二条记录 | 概率极低（同机回写）；宁可多一条也不静默无记录；日志两条 `delivered` 可按 `job_id` 对应 |
| MCP 层的队列满拒绝未做端到端用例 | 回归盲区 | `JobQueue` 级断言已覆盖判定逻辑；拒绝路径只是把异常交给 FastMCP |

## 10. Complexity Tracking

无违规项、无例外申请。
