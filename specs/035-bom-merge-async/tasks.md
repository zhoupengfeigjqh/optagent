# 035 任务清单

> 状态：**已实现**。门禁结果见文末「实现记录」；任务勾选与代码同步更新。

## 第 0 批：门槛

- [x] T00 基线：改动前未单独留档；改动后以同一条 `docker compose exec -T bom python smoke_test.py` 全绿代替（覆盖范围是旧脚本的超集）

## 第 1 批：异步受理与队列

- [x] T01 新增 `bom-service-v2/job_queue.py`（容量、`JobBusyError`、单 worker、`log`）与 `bom-service-v2/merge_job.py`（`new_job_id` / `owner_of` / `run_merge_job` / `summary_text` / `counts_of` / `review_count`）
- [x] T02 `mcp_server.py`：`bom_merge` 改 `async def` 受理，去 `@background_job` 与 `worker` 锁；返回 `{job_id,status:'accepted',message}`
- [x] T03 `mcp_server.py`：删除 `pending` 状态判定（`completed/partial/needs_review/no_changes` 不再出现在工具响应）
- [x] T04 `file_space.py`：`deliver` 改为「字节 + 文件名 + 摘要」，单次 POST，5 MiB 前置判定
- [x] T05 `merge_job.py` / `job_queue.py`：结构化 stderr 五行（accepted/start/done/failed/delivered），含 `job_id`/`uid`/`sid`/耗时/计数

## 第 2 批：工作簿问题清单

- [x] T06 新增 `bom-service-v2/workbook_issues.py`：`issue_rows`（7 列、级别映射、位置组合、详情 JSON、空态行、截断）
- [x] T07 `office_writer.py`：`write_excel(..., issue_rows=None)`，plan 增 `issues` / `issue_sheet`
- [x] T08 `calc_writer.py`（Linux/UNO）：插入 `问题清单`（重名追加序号、数值/字符串分派、表头加粗、列宽）
- [x] T09 `engine/excel_write.ps1`（Windows/COM）：同语义实现（`Worksheets.Add(Before, After)` + `Move` 语义对齐）
- [x] T10 `merge_job.py`：有行 → `write_excel(..., issue_rows(records))` 交付 `.xlsx`；无行 → 交付 `.json`

## 第 3 批：待确认列级跳过

- [x] T11 `service.py::map_child`：pending 先记 `REVIEW_COLUMNS` 再判关键列；非关键列跳过并继续写行；关键列待确认返回空行不记错
- [x] T12 `service.py::map_child`：关键列缺失且无 pending 仍 `raise`（保留硬错语义）

## 第 4 批：测试与文档

- [x] T13 `smoke_test.py`：桩服务改为记录 `filename/summary/body`，`wait_post` 轮询；成功/失败各断言 1 次 POST
- [x] T14 `smoke_test.py`：断言 xlsx 表头 7 列、`CHILD_HEADER` 位置、`FIELD_MAPPING` 不进表、主表名与插入行
- [x] T15 `smoke_test.py`：待确认两例（非关键列写行 / 关键列不写行不记错）+ 带 `confirmed_columns` 重调
- [x] T16 `smoke_test.py`：`check_queue()` 覆盖队列满拒绝；`named_master` 覆盖重名 sheet
- [x] T17 本地自检：`python -m py_compile` 全部改动文件；`python workbook_issues.py` 四组投影断言
- [x] T18 `异步MCP服务接入约定.md`：新增 §4.8「文件型异步产出：一次任务只回写一次」，并在 §4.7.1 标注 bom 已改单工作簿
- [x] T19 `bom-service-v2/README.md`：受理语义、交付物表、待确认口径、冒烟覆盖说明
- [x] T20 受理耗时 10 次实测并写入 `plan.md` §8（P95 = 0.082ms）

## 实现记录（2026-12-02）

| 检查 | 命令 | 结果 |
|---|---|---|
| 语法 | `python -m py_compile mcp_server.py merge_job.py job_queue.py workbook_issues.py service.py office_writer.py file_space.py calc_writer.py smoke_test.py` | 退出码 0 |
| 投影自检 | `python workbook_issues.py` | 5 组用例全过（空态/普通/映射不进表/不可序列化/超长） |
| 队列容量 | 本地 `JobQueue(capacity=1)` 三连提交 | 第三次 `JobBusyError` |
| 端到端 | `docker compose up -d --build bom` + `docker compose exec -T bom python smoke_test.py` | `PASS: accepted immediately, one upload per job, workbook carries total BOM and issue list.` / `PASS: pending columns are per-column, confirmation retries and single public tool.` |
| 受理性能 | 容器内 10 次 `new_job_id` + `submit` | P95 = 0.082ms |

未覆盖/待后续：MCP 层的「队列满」拒绝未做端到端用例（仅有 `JobQueue` 级断言）；Windows COM 引擎未在本机跑（容器内只验证 UNO 引擎）；映射缓存（Q6）未实现。
