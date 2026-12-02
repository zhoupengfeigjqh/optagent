# 035 BOM 合并异步化与单工作簿交付

- 状态：已评审（2026-12-02 用户确认「方案 A + 可选增量」）｜**待澄清项：无**
- 创建：2026-12-02 ｜ 最后更新：2026-12-02
- 关联：`异步MCP服务接入约定.md`（§1 原理、§4.3 结果形状、§4.7.1 文件空间字段）、`bom-service-v2/README.md`、002-conversation-runtime（后台产出落盘与「后台记录」）、宪章 §7 接口契约
- 交付侧：仅 `bom-service-v2`。`agent-backend` / `frontend` / `admin-backend` / `admin-frontend` **无代码改动**（结论与证据见 `plan.md` §3）

## 0. 原始输入（用户需求，逐字保留）

> 接下来，有个新需求，，L5，走异步，并且返回一个excel表，里面包含合并后的总bom和其他合并中的问题，一并放在一个excel里，，请分析如何做？先不要改代码

> 1 needs_review是啥？
> 2 铃铛出现一次，，不是说只返回一个excel文件，但里面存放多张表吗？
> 3 接受
> 4 可以

> 按照你的方案A+可选增量的推荐来做，，

## Clarifications

| 编号 | 问题 | 结论 |
|---|---|---|
| Q1 | 「L5」指什么？ | 未再澄清，按**需求编号**理解。技术口径与层级编号无关：合并范围由输入（主表 + 子 BOM ZIP）决定。若实为「第 5 层展开」，另立修订，不在本规格内 |
| Q2 | `needs_review` 在异步链路里怎么用？ | **不再作为异步结果状态**。它本就不是开关，而是「无插入行 + 有 pending」派生的状态值；异步后改由 `summary` 表达 + Excel「问题清单」承载 |
| Q3 | 交付形态 | **一次回写、铃铛恰一条**。成功/部分成功交付一个 `.xlsx`（主表 + 问题清单）；硬失败交付一份 `.json` |
| Q4 | 进程重启 | **接受任务丢失**：受理后的任务不跨进程恢复，也不落持久队列 |
| Q5 | 并发 | 单 worker 串行；队列上限默认 8；满则在**受理前**直接以工具错误拒绝 |
| Q6 | 可选增量（映射缓存） | **本次不做**，登记为后续 P2。用户确认后重调仍为全量重算 |

## 1. 背景与问题

| 编号 | 问题 | 代码事实 | 后果 |
|---|---|---|---|
| P1 | 合并是同步阻塞 | `bom_merge` 内下载 → 识别 → 展开 → 写盘 → 回写全部跑完才返回（`bom-service-v2/mcp_server.py:37-70`）；平台 MCP 调用超时默认 60s，写盘子进程超时 240s（`office_writer.py:25`） | 大表必然超时；平台超时后重试 1 次 → 同一输入算两遍、落两套文件 |
| P2 | 问题不在文件里 | `write_excel` 只按 `operations` 插入行（`office_writer.py:15-31`）；`records` 只进工具响应，且 v2 无截断 | 用户拿到的 Excel 看不出哪些行是跳过的、为什么；问题清单挤占模型上下文 |
| P3 | 待确认整份丢弃 | `map_child` 发现 pending 直接 `raise`（`service.py:200-203`）；异常被 `source()` 缓存后在每个父行引用处重抛，`expand` 记为 error 级 `SOURCE_FAILED`（`planner.py:105-109`） | 一份子 BOM 只要有 1 列待确认，已映射好的列也不写；并产生 N 条重复 error 记录 |
| P4 | `needs_review` 无消费方 | 平台侧全仓无 `REVIEW_COLUMNS` / `requires_user_confirmation` / `confirmed_columns` 实现；README 所述「平台先展示待确认项」并不存在 | 待确认只能靠模型念给用户听，无法在界面形成可核对的结构 |

## 2. 目标

- **G1 不用等**：工具调用只做校验与入队，毫秒级返回受理。
- **G2 一条记录**：一次任务恰好产生一条「后台记录」，点开就是一个 Excel。
- **G3 问题进表**：合并过程中的问题与待确认项全部写进同一个工作簿，不截断、不另发文件。
- **G4 待确认不陪葬**：非关键列待确认只跳过该列；关键列待确认只跳过该子表，不判错、不产生重复错误记录。
- **G5 失败可见**：任何失败都有终态交付（JSON 记录 + 结论前置的 summary），静默失败视为违规。

## 3. 非目标

- 不做断点续跑 / 持久任务队列 / 跨进程恢复（Q4）。
- 不做映射结果缓存（Q6，后续 P2）。
- 不改 `bom_validate` 的同步语义（本仓库 v2 无该工具，口径保留给未来）。
- 不改合并算法（表头定位、列匹配、Harrier 候选、在线复核、展开与冲突判据）。
- 不新增平台端点、错误码、前端组件；不改 `resultUrl` 注入机制。
- 不产出第二个文件（不做 HTML 报告、不做与 Excel 分离的问题清单）。
- 不改「一个 `resultUrl` 可多次 POST」的平台能力（本特性只是**不用**它）。
- 不改重调语义：用户带 `confirmed_columns` 再次调用仍是完整新任务。

## 4. 需求

### 4.1 异步受理

| 编号 | 需求 | 验收 |
|---|---|---|
| FR-001 | `bom_merge` 的 `inputSchema.properties` MUST 保留 `resultUrl`，MUST NOT 放进 `required`；平台注入值 MUST 覆盖模型填写的任何值 | 单测/冒烟：schema 含 `resultUrl`；模型传值被覆盖 |
| FR-002 | 校验通过后 MUST 立即返回 `{"job_id","status":"accepted","message"}`；返回前 MUST NOT 下载、解析、写盘或回写 | 冒烟：受理耗时不含计算；桩服务在受理响应时未收到任何 POST |
| FR-003 | `job_id` MUST 形如 `bom_<毫秒>_<8位十六进制>`，跨服务唯一 | 单测：格式与唯一性 |
| FR-004 | 入队失败（队列满）MUST 以工具错误拒绝，文案可读；MUST NOT 返回 accepted 后静默丢弃 | 冒烟：队列占满时调用得到 isError |

### 4.2 执行与并发

| 编号 | 需求 | 验收 |
|---|---|---|
| FR-005 | 同一进程内 MUST 串行执行合并任务（与 LibreOffice/COM 单实例一致）；任务之间 MUST NOT 并发 | 冒烟：两个任务先后完成，第二个的开始晚于第一个的结束 |
| FR-006 | 队列容量 MUST 可配置（默认 8），并发控制与容量判定 MUST 被测试覆盖 | 冒烟：容量 1 + 在途任务时第二次调用被拒 |
| FR-007 | 任务内异常 MUST 被收敛为一次失败交付，MUST NOT 让后台线程静默退出 | 冒烟：注入下载失败 → 收到 `status:"failed"` 的 JSON |

### 4.3 单次交付

| 编号 | 需求 | 验收 |
|---|---|---|
| FR-008 | 一次任务 MUST 只产生一条记录；正常路径只向 `resultUrl` POST 一次（交付自身失败时允许补一条失败记录，见 plan §9 风险） | 冒烟：成功、失败各场景 POST 计数恰为 1 |
| FR-009 | 有插入行时 MUST 交付 `.xlsx`，`filename = {job_id}_总BOM.xlsx`；`summary` MUST ≤200 字符且结论前置 | 冒烟：文件名与 summary 格式断言 |
| FR-010 | 无插入行时 MUST 交付 `.json`，body 为 `{status:"success"\|"failed", message, counts}`，`filename = {job_id}.json` | 冒烟：两种 status 各一例 |
| FR-011 | 回写失败 MUST 记一行结构化 stderr（含 `job_id`、`status_code` 或异常类型），MUST NOT 无限重试 | 冒烟：桩返回 500 → 日志可见、进程不崩 |
| FR-012 | 交付前 MUST 判大小；超过平台单次上限（5 MiB）MUST 直接转失败交付并说明 | 单测：超限判定 |
| FR-013 | `summary` 的取值 MUST 由本次结果生成：`completed` 报行数与问题数；`partial` 报行数与待确认列数；失败报原因 | 冒烟：三种文案各一例 |

### 4.4 工作簿内容

| 编号 | 需求 | 验收 |
|---|---|---|
| FR-014 | 主工作表 MUST 保持原表名与原格式（沿用现有插入行实现），MUST NOT 重建工作簿 | 冒烟：主表名不变、插入行数正确 |
| FR-015 | MUST 新增 `问题清单` sheet，表头为：级别 / 错误码 / 文件 / 对象·编号 / 位置 / 说明 / 详情 | 冒烟：读回 sheet 表头 |
| FR-016 | 记录范围 MUST 为 `level ∈ {error,warning,notice}`；`mapping` 级 `FIELD_MAPPING` MUST NOT 写入（行数可达数百，且已体现在主表列值中） | 冒烟：映射记录数 > 0 时问题清单不含 `FIELD_MAPPING` |
| FR-017 | 无问题 MUST 仍写表头 + 一行「本次合并没有需要处理的问题」 | 冒烟：干净输入 |
| FR-018 | `问题清单` 已存在时 MUST 追加序号（`问题清单 (2)`），MUST NOT 覆盖或报错 | 冒烟：主表自带同名 sheet |
| FR-019 | 详情列 MUST 为 JSON 文本；超长 MUST 截断并注明；不可序列化对象 MUST 转字符串 | 单测：三种输入 |
| FR-020 | Linux（LibreOffice/UNO）与 Windows（Excel COM）两个写出引擎 MUST 产出同一结构（同表头、同行数、同顺序） | 冒烟：容器内跑 Linux 引擎并读回校验 |

### 4.5 待确认（原 `needs_review`）

| 编号 | 需求 | 验收 |
|---|---|---|
| FR-021 | 非关键列待确认 MUST 跳过该列并继续写行，MUST NOT 阻断整份子表 | 单测：其余列值正确落入结果行 |
| FR-022 | 关键列（物料编号/位置号）待确认 MUST 使该子表本次不产行，但 MUST NOT 记 error、MUST NOT 影响其它子表 | 单测：`records` 只有一条 `REVIEW_COLUMNS`，无 `SOURCE_FAILED` |
| FR-023 | 待确认项 MUST 出现在 `问题清单`，详情含 `source_location` / `target_candidates` / `related_source_columns` / `reason` | 冒烟：字段齐全 |
| FR-024 | `summary` MUST 体现待确认列数（有行时「部分完成」，无行时「失败 · 待确认」） | 冒烟：两种文案 |
| FR-025 | 用户确认后带 `confirmed_columns` 重调 MUST 能补齐这些列（全量重算，行为与现状一致） | 冒烟：第二次调用完成且无待确认 |

### 4.6 观测

| 编号 | 需求 | 验收 |
|---|---|---|
| FR-026 | 受理、开始、完成、失败、回写 MUST 各记一行结构化 stderr，含 `job_id` / `uid` / `sid` / 耗时 / 计数 | 冒烟：日志行可按 `job_id` 串起 |
| FR-027 | 受理 P95 MUST ≤ 500ms（口径与实测见 `plan.md` §8） | 本地实测 10 次取 P95 |
| FR-028 | 任务状态 MUST 只存在于进程内（日志 + 队列），MUST NOT 落盘 | 代码评审 |

## 5. 状态口径（与现状的关系）

| 现状值 | 产生方式 | 本特性后 |
|---|---|---|
| `completed` | 有行、无 pending | 只体现在 `summary`（「合并完成」）与 xlsx |
| `partial` | 有行、有 pending | `summary`（「部分完成」）+ 问题清单 |
| `needs_review` | 无行、有 pending | 失败交付的 `message`（「失败 · N 列待确认」）+ 问题清单 |
| `no_changes` | 无行、无 pending | 成功交付的 JSON（`status:"success"`） |
| `accepted` | — | 工具响应（新增） |

工具响应**只有** `accepted`；4 个业务状态不再出现在工具响应里，避免模型误把「算完了」当成「已受理」。

## 6. 边界情况

1. 主表工作簿自带名为 `问题清单` 的 sheet → 新 sheet 命名 `问题清单 (2)`。
2. 记录里出现无法 JSON 序列化的值 → `default=str`，不中断写表。
3. 一条记录都没有（干净输入）→ 问题清单写表头 + 无问题行。
4. 队列满 → 受理阶段工具错误，用户可直接重试。
5. 进程在任务执行中被重启 → 该任务无任何记录；日志留下「已受理」行，作为唯一线索（Q4 已接受）。
6. LibreOffice/COM 写盘失败 → 失败交付 JSON，`message` 以「失败 · 」开头。
7. 回写 403（签名过期，>12h 的任务）→ 日志记录状态码；无记录可写。
8. 主表里没有任何可展开行 → 无插入行、无错误 → 成功交付 JSON（`no_changes`）。
9. 待确认列同时包含物料编号 → 该子表不产行（FR-022），其余子表照常。

## 7. 成功标准

- **SC-1**：受理响应 P95 ≤ 500ms，且不含任何下载/写盘动作。
- **SC-2**：一次任务在「后台记录」中恰好 1 条；点开后 `.xlsx` 可切换查看主表与问题清单。
- **SC-3**：问题清单包含本次全部 error/warning/notice 记录，条数与日志中的计数一致。
- **SC-4**：存在非关键列待确认时，同一子表的其余列仍正常写入，且不产生 `SOURCE_FAILED`。
- **SC-5**：失败场景（下载失败、写盘失败、超限）都能在后台记录中看到一条结论前置的记录。
- **SC-6**：两个写出引擎的表头与行数一致（容器内 Linux 引擎 + 本地 Windows 引擎各跑一次）。

## 8. 影响面与风险

- 影响文件：`bom-service-v2/mcp_server.py`、`service.py`、`office_writer.py`、`calc_writer.py`、`engine/excel_write.ps1`、`file_space.py`、`smoke_test.py`、`README.md`、新增 `merge_job.py`、`workbook_issues.py`；仓库根 `异步MCP服务接入约定.md` 补一节。
- 平台侧零改动，依据：`frontend/src/components/chat/ProducedBell.vue:134-155`（文件产出有「打开 / 下载文件」分支）、`agent-backend/src/routes/files.ts:157-168`（`临时空间/后台产出` 只读放行且 `.xlsx` 返回多 sheet）、`agent-backend/src/domain/produced.ts:96-109`（meta 记录 summary）。
- 已知代价：业务成败只体现在 `summary`（meta `status` 恒为 `done`）；模型只能从 summary 得知结论。
- 已知代价：`McpCallEvent` 的耗时与成功率不再代表任务成败（失败发生在请求结束之后），观测改由服务日志承担。

## 9. 修订记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 初稿：依据用户「异步 + 单 Excel 含总 BOM 与问题」需求与四轮问答，确定方案 A（一次跑完 + 列级跳过 + 单次回写）、`needs_review` 退出状态位、Q4/Q5 取舍与 Q6 延后 |
