# 智能波次决策 POC（04版）—— 代码说明

本目录实现了《智能波次预切分设计方案_04.docx》的代码版本：

> **1 个 Excel 输入 URL → 校验 → 双立库硬门禁 → 同域同窗预切分 → 五因子排序 → 拥堵调控 → 1 个 Excel（所有结果表分表存放）写入 `resultUrl`。**

与旧版相比，核心变化是：

1. 只对已通过业务硬门禁的任务调度；门禁、窗口、等待/阻断状态都有了明确承载；
2. 作业量改用**载具作业次数**（堆垛机托次、料箱箱次），不再用物料明细行折算工时；
3. 输出固定为 **1 个 Excel 工作簿，所有结果表各占一个工作表**；不再生成 `execution_package.json`，也不再拆成多个文件；
4. MCP 工具的 `excel_url` 填**文件空间相对路径**（平台经 `file_args` 铸成签名下载直链），`resultUrl` 由平台自动注入；不在工具参数里传文件内容；
5. 代码整理为 9 个根目录 Python 文件，原 `common.py`、`pipeline.py`、`pre_split.py`、`ranking.py`、`congestion.py`、`package.py` 已合并删除；主流程集中在 `engine.py`，配置、输入、输出保持独立；
6. 走查数据从 5 单扩展到 **21 张订单 / 24 个任务 / 95 条门禁证据**，覆盖两个立库、六类场景、多种门禁结论、窗口状态和拥堵事件。

全部计算为确定性规则计算，不使用大模型、随机数或外部服务推断。

---

## 一、目录结构

```text
wave_decision_04/
├── config.py                    # 场景字典、必需门禁、枚举、策略预设、默认阈值
├── data.py                      # 读取七个 sheet + 结构/引用/枚举校验
├── engine.py                    # 04版完整决策主流程（门禁→预切分→排序→调控→指标）
├── output.py                    # 输出一个 Excel，每个结果表独立一个工作表
├── file_io.py                   # URL 校验、Excel 下载、resultUrl 回写
├── service.py                   # MCP 编排：下载→计算→一份 Excel→一次回写
├── mcp_server.py                # FastMCP 服务，唯一平台工具 wave_decision
├── main.py                      # 本地直跑入口
├── make_input.py                # 生成全场景走查输入工作簿
├── platform.example.json        # 平台登记示例（file_args 只把 excel_url 铸成 URL）
├── requirements.txt             # mcp==1.30.0、openpyxl==3.1.5、httpx==0.28.1
├── Dockerfile
├── .dockerignore
├── data/
│   ├── input/
│   │   └── 智能波次决策_输入_全场景走查.xlsx
│   └── output/
│       └── 智能波次决策_结果.xlsx
├── tests/
│   ├── test_file_io.py          # URL 下载/回写核心
│   ├── test_engine.py           # 走查数据、门禁、调控、单工作簿分表回归
│   └── test_server_e2e.py       # 本地 HTTP：URL 下载 + 同一 resultUrl 一次回写
└── README.md
```

根目录 Python 文件由旧版 14 个收敛为 9 个。业务规则全部在 `engine.py` 内按四步分节，方便从流程图直接定位代码。

---

## 二、环境与本地运行

依赖 Python 3.10+。MCP 服务必须使用 `requirements.txt` 中锁定的 `mcp==1.30.0`（该版本提供 `mcp.server.fastmcp.FastMCP`）。

```bash
cd wave_decision_04
pip install -r requirements.txt

python make_input.py    # 生成走查输入（已存在时可重新生成覆盖）
python main.py          # 本地运行，生成一份 Excel（每个结果表独立工作表）
```

指定输入、输出目录：

```bash
python main.py --input data/input/智能波次决策_输入_全场景走查.xlsx --output-dir data/output
```

本地运行只写一份正式 Excel，不写 JSON。`main.py` 会做一个轻量自检：跨库混波数为 0，执行序列中的任务都同时满足 `GATE_PASS` 和 `RELEASABLE`。

测试：

```bash
python -m pytest tests -q
```

当前测试覆盖 12 项；`mcp_server.py` 的 MCP 工具 schema 建议在安装 `mcp==1.30.0` 的环境下单独验证：

```python
import asyncio
from mcp_server import mcp

async def main():
    tool = next(iter(await mcp.list_tools()))
    print(tool.name, tool.inputSchema)

asyncio.run(main())
```

该 schema 中 `excel_url` 在 `required` 中且描述为文件空间相对路径（平台经 `file_args` 铸成 http(s) 签名直链），`resultUrl` 带默认值并由平台自动注入；服务端仍会校验最终 URL 必须为 http(s)。

---

## 三、输入工作簿

输入是**一个 Excel 工作簿、七个 sheet**。前六个是业务输入，`门禁证据` 是方案第 2.7/3.2 节要求的硬门禁证据快照；七个 sheet 由同一个 URL 下载，不再额外下载证据文件。

| Sheet | 作用 | 走查数据量 | 关键字段 |
|---|---|---:|---|
| 出库订单 | 订单主数据 | 21 行 | 订单号、立库类型*、作业场景*、业务可释放窗口开始*/结束*、订单紧急度*、计划时段*、物料明细数*、下发工位 |
| 硬件任务 | 待执行载具任务 | 24 行 | 任务编号、容器号（托盘码/料箱码）、任务状态、起始/目标库位、硬件任务类型、关联订单号*、计划开始时间* |
| 库位库区 | 立库货位与分拣/接驳位 | 32 行 | 库位、库区、巷道、工位、库位类型、可用状态、立库类型、工艺/ESD* |
| 设备工位状态 | 堆垛机、箱式设备、分拣/接驳工位、输送线、AGV/叉车/推车 | 16 行 | 类型、占用率、可用状态、产能（托次/小时或箱次/小时）、关联工位*、备选工位*、立库类型、工艺/ESD*、运力就绪* |
| 策略配置 | 唯一启用策略及参数长表 | 21 行 | 策略编码、策略名、是否启用、参数名、参数值、版本号 |
| 拥堵事件 | 告警/恢复事件序列 | 7 行 | 事件ID、事件时间、事件动作、对象类型、对象ID、占用率、积压任务数、等待时长、来源、严重等级 |
| 门禁证据 | 逐任务、逐门禁的上游证据 | 95 行 | 证据ID、任务编号、门禁编码、门禁名称、判定、原因、来源、快照时间、有效至 |

### 3.1 业务窗口

`出库订单` 同时给出起止两列：

- `业务可释放窗口开始*`；
- `业务可释放窗口结束*`。

时间必须是带时区的 ISO 8601 字符串（例如 `2025-01-01T10:00:00+08:00`）。
`计划时段*` 仍保留为上午/下午/夜班，只作为窗口内的班次容量细分，不是业务放行依据。

### 3.2 门禁证据

每条证据对应一个任务的一个门禁编码：

- `判定` 只接受 `通过`、`等待`、`阻断`；
- `来源`、`快照时间`、`有效至` 必须完整；
- 证据缺失、来源/时间缺失、快照晚于任务计划时间、任务计划时间晚于有效至，均按**未通过**处理；
- 缺少任何一个必需门禁编码，按 `WAIT_GATE` 处理；
- 任一必需门禁为 `阻断`，整体按 `BLOCKED` 处理；
- 全部为 `通过` 且业务窗口为 `OPEN`，整体才是 `GATE_PASS`。

`config.py` 中六类场景的必需门禁编码如下：

| 场景 | 立库 | 必需门禁编码 |
|---|---|---|
| PLT-S3 | 堆垛机立库 | PLT_S3_ELIGIBLE、PLT_S3_PLAN、PLT_S3_LOCK、PLT_S3_STATION |
| PLT-S5 | 堆垛机立库 | PLT_S5_REBIND、PLT_S5_DOUBLE_CHECK、PLT_S5_NEW_PALLET、PLT_S5_RESERVE |
| PLT-S6 | 堆垛机立库 | PLT_S6_LOCKED、PLT_S6_ORDER_DRIVE、PLT_S6_T3_WINDOW、PLT_S6_TRANSPORT |
| TOTE-S3 | 料箱立库 | TOTE_S3_ELIGIBLE、TOTE_S3_PLAN、TOTE_S3_LOCK、TOTE_S3_STATION、TOTE_S3_SCAN |
| TOTE-S5A | 料箱立库 | TOTE_S5A_KITTING、TOTE_S5A_A_CONDITION |
| TOTE-S5B | 料箱立库 | TOTE_S5B_KITTING、TOTE_S5B_IMMEDIATE、TOTE_S5B_TRANSPORT |

`PLT-S6` 的窗口类型输出为 `T+3`；`TOTE-S5A/TOTE-S5B` 输出为 `PRODUCTION_ORDER`；其余场景输出为 `PRODUCTION_PLAN`。

参考时间规则：

- 初始门禁评估参考时间 = `min(事件时间, 任务计划开始时间)`；
- 输出窗口状态参考时间 = 最后一个事件时间 + 5 分钟（无事件时取最大计划开始时间）；
- 因而走查数据中可以看到 `NOT_OPEN`、`OPEN`、`EXPIRED` 三种窗口状态。

---

## 四、决策主流程

### 4.1 校验

`data.read_input()` 读取七个 sheet 并标准化；`validate()` 校验主键重复、枚举、时间、关联关系、库位/工位立库类型与工艺/ESD 一致性、设备备选工位兼容性、事件对象存在性、门禁证据编码等。

严重结构错误直接抛出，本地运行显示原因，MCP 运行返回 `status=failed`；非致命的业务状态不通过（例如订单未审批）会进入等待/阻断结果，不静默修补。

### 4.2 硬门禁

`engine.evaluate_gates()` 先判门禁，未通过任务不进入波次、不评分、不释放：

| 门禁结果 | 含义 | 后续去向 |
|---|---|---|
| `GATE_PASS` | 全部必需门禁通过且窗口开放 | 可进入波次候选 |
| `WAIT_GATE` | 等待计划、订单驱动、资源或窗口，证据缺失/过期也归入 | 不进入波次、不评分 |
| `BLOCKED` | 质量、盘点差异等阻断 | 不进入波次、交上游处理 |
| `WINDOW_MISSED` | 门禁通过但拥堵恢复时已错过业务窗口 | 不再释放，进入等待/阻断清单 |

最终调度状态：

- `RELEASABLE`：门禁通过且没有被有效截流；
- `HELD`：门禁通过但被当前告警截流；
- `WINDOW_MISSED`：恢复时窗口已过期；
- 门禁未过的任务保留 `WAIT_GATE` / `BLOCKED`。

### 4.3 预切分

`engine.wave_pre_split()` 只处理 `GATE_PASS` 的待执行任务，按以下顺序分组：

```text
立库类型 → 作业场景 → 业务可释放窗口 → 计划时段（容量子键）
→ 目标分拣/接驳工位 → 工艺/ESD → 主库区 → 主巷道
```

组内订单按“高→中→低紧急度、订单优先级数值小→大、订单号升序”装载。当前波次控制：

- `wave_max_orders`：最多订单数；
- `wave_max_details`：最多载具作业次数（默认 100 托次/箱次）；
- 单个不可拆订单的载具次数超过 `wave_max_details` 时独立成波并标记 `oversize`。

预计分钟：

```text
ceil(载具作业次数 ÷ 目标工位标准作业能力 × 60)
```

堆垛机立库工位产能单位为托次/小时，料箱立库为箱次/小时，两库产能不合并。

### 4.4 五因子排序

`engine.rank_tasks()` 只对 `GATE_PASS` 候选计算：

```text
U = 订单紧急度（高 1.0 / 中 0.5 / 低 0）
P = 0.5 × (5−订单优先级)/4 + 0.5 × (5−任务优先级)/4
B = 同立库内 min_巷道候选任务数 ÷ 当前任务所在巷道候选任务数
D = (1−目标分拣/接驳工位占用率) × 可用系数
Y = 作业场景偏好（scenario_preference）
S = 100 × (w_u×U + w_p×P + w_b×B + w_d×D + w_y×Y)
```

- `B` 按同一立库内的候选任务统计，不跨库借用负载；
- `D` 只看订单目标分拣/接驳资源，不用堆垛机利用率替代；
- `Y` 读取策略配置中的 `scenario_preference.<场景编码>`；
- 同一业务窗口内按 `priority_tier`、得分、计划开始时间、任务编号排序；不同窗口不混排，窗口开始时间靠前优先；
- 基础分只算一次；后续拥堵调控只改变截流、调度状态和序列，不重算分数。

### 4.5 拥堵调控

`engine.regulate()` 按事件时间、事件 ID 升序回放：

- **告警**：按对象阈值判断；命中后对受影响任务 `HOLD`，可重排的合格任务执行 `RERANK`，工位告警执行 `SPLIT`，并生成最多 `max_reroutes_per_event` 条 `REROUTE_WORKSTATION` 待确认建议；
- **恢复**：占用率、积压、等待时长三项同时小于等于“阈值×恢复系数”才恢复；恢复时执行 `MERGE`、`RELEASE`、`RERANK`；
- **恢复未达标**：记 `IGNORED_RECOVERY`，不释放、不合并；
- **告警未命中**：记 `NOT_TRIGGERED`，不生成指令。

拆分与合并单位均为托次/箱次，且只在同立库、同场景、同窗口、同工艺/ESD兼容资源内进行。`HOLD` 不改 WMS/MES 业务状态、库存锁定、换托绑定或订单归属；`RELEASE` 仅解除拥堵截流，不重开过期窗口。若恢复时任务已超过业务窗口结束时间，转 `WINDOW_MISSED`，不进入执行序列。

备选工位是**待确认建议**：保持 `PENDING_CONFIRMATION`，不自动改目标、不自动放行；对应对象恢复后未确认建议自动 `EXPIRED`。不能改 A/B 配盘路由、产线订单归属或库存位置。

---

## 五、策略与默认参数

### 5.1 五种策略权重

| 策略编码 | 策略名 | w_u | w_p | w_b | w_d | w_y |
|---|---|---:|---:|---:|---:|---:|
| GLOBAL_EFFICIENCY | 全局效率最大化 | 0.25 | 0.20 | 0.20 | 0.25 | 0.10 |
| EQUIPMENT_UTILIZATION | 设备利用率最高 | 0.20 | 0.15 | 0.10 | 0.45 | 0.10 |
| AISLE_BALANCE | 巷道均衡 | 0.20 | 0.15 | 0.45 | 0.10 | 0.10 |
| TARGET_ORDER_FIRST | 指定订单优先 | 0.25 | 0.20 | 0.20 | 0.25 | 0.10 |
| TARGET_AISLE_FIRST | 指定巷道优先 | 0.25 | 0.20 | 0.20 | 0.25 | 0.10 |

特殊参数仍为 `target_order_ids`、`target_aisle`；命中只作用于合格任务，不能越过硬门禁。

### 5.2 默认运行参数

| 参数 | 默认值 | 含义 |
|---|---:|---|
| wave_max_orders | 20 | 每波最多订单数 |
| wave_max_details | 100 | 每波最多载具作业次数（托次/箱次） |
| release_window_min | 180 | 单批释放观察窗（分钟） |
| max_reroutes_per_event | 1 | 单次告警最多备选工位建议数 |
| trigger_station_occupancy | 0.85 | 工位/输送线/箱式设备占用率阈值 |
| trigger_aisle_occupancy | 0.85 | 堆垛机/巷道占用率阈值 |
| trigger_backlog_tasks | 10 | 积压任务数阈值 |
| trigger_wait_sec | 180 | 等待时长阈值（秒） |
| trigger_severity | 高 | 可直接触发告警的严重等级 |
| recovery_factor | 0.8 | 恢复阈值 = 告警阈值 × 系数 |

走查策略启用 `GLOBAL_EFFICIENCY`，`scenario_preference` 为：PLT-S3=0.90、PLT-S5=0.80、PLT-S6=1.00、TOTE-S3=1.00、TOTE-S5A=0.80、TOTE-S5B=1.00。代码默认的 `scenario_preference` 全部为 1.0，输入工作簿可覆盖。

---

## 六、Excel 输出：一个工作簿、每张表独立一个工作表

`output.build_workbook()` / `output.write_result()` 只生成一个文件：

```text
data/output/智能波次决策_结果.xlsx
```

工作簿内每张表单独占一个工作表：A1 是表头，数据从 A2 开始，每个工作表只存在一张表，全部冻结首行。该形式与 `wave_decision_poc` 走查输出一致，只是 04 版按新规则增加了门禁、窗口、等待、运行信息等表。

| 工作表 | 内容 |
|---|---|
| `wave_pre_split_plan` | 初始波次：立库、场景、业务窗口、订单/载具清单、订单数、载具类型/作业次数、目标工位、库区/巷道、预计时长、释放状态 |
| `task_priority_rank` | 仅 GATE_PASS 候选：初始/最终排名、执行序号、得分及各因子、策略版本、调度状态、截流事件 |
| `congestion_regulation_commands` | HOLD、RERANK、SPLIT、MERGE、RELEASE、REROUTE_WORKSTATION 的全部指令字段 |
| `regulation_log` | 每个事件的 NOT_TRIGGERED / IGNORED_RECOVERY / TRIGGERED / RECOVERED 及前后顺序、波次 |
| `metrics` | 订单/任务/载具指标、门禁统计、波次统计、指令数、耗时、窗口错失、周期缩短率 |
| `gate_results` | 逐任务逐门禁的结论、原因、来源、快照时间、有效至、整体门禁结论 |
| `window_status` | 每个任务的业务窗口类型、起止、状态及当前调度状态 |
| `waiting_or_blocked` | WAIT_GATE、BLOCKED、WINDOW_MISSED 任务及原因、证据时间、窗口状态 |
| `run_info` | batch_id、generated_at、reference_at、mode=SIMULATION、validation |
| `policy_snapshot` | 策略编码/名称/版本、权重、场景偏好、阈值、波次参数 |
| `validation_report` | 结构、引用、枚举、值域校验记录（与参考走查工作簿的辅助表位置一致） |

工作表名称与顺序固定为：

```text
wave_pre_split_plan
task_priority_rank
congestion_regulation_commands
regulation_log
metrics
gate_results
window_status
waiting_or_blocked
run_info
policy_snapshot
validation_report
```

关键约定：

- `task_priority_rank` 工作表仅列 `GATE_PASS` 候选；`execution_rank` 只有最终 `RELEASABLE` 的任务才有值；
- `HELD` 任务在排序结果中显示调度状态和截流事件，不在“等待与阻断”清单中重复列出；
- 窗口状态在最终生成时间评估：本走查里早期 PLT-S6 任务为 `EXPIRED`，未来日订单为 `NOT_OPEN`；
- 本版不生成 `execution_package.json`，也不拆成多个 Excel 文件；`validation_report` 现在是同一结果工作簿中的一个独立工作表；
- 全部工作表都从同一个 `run_full` 内存结果生成，不各自重新计算。

---

## 七、全场景走查数据与结果

### 7.1 输入规模

| 内容 | 规模 |
|---|---:|
| 出库订单 | 21 |
| 待执行硬件任务 | 24 |
| 库位/接驳位 | 32 |
| 设备/工位 | 16 |
| 策略配置行 | 21 |
| 拥堵事件 | 7 |
| 门禁证据 | 95 |
| 场景覆盖 | PLT-S3/S5/S6、TOTE-S3/S5A/S5B |
| 立库覆盖 | 堆垛机立库、料箱立库 |

数据中特意设置了：

- 堆垛机立库 PLT-S6 的主工位 6 托次波次（3 单、每单 2 托）；
- 同工位更早窗口的 1 托任务，用于观察拥堵恢复后 `WINDOW_MISSED`；
- 料箱立库 4 箱次波次；
- 缺少门禁证据、门禁证据过期、订单驱动等待、搬运运力等待、盘点差异阻断、Kitting 双检阻断；
- 不存在的告警（未命中）、未达标恢复（忽略）、有效恢复、未恢复的持续截流；
- 提前窗口、正常窗口、未来日窗口三种业务窗口状态。

### 7.2 核心结果

- 门禁：`GATE_PASS=18`，`WAIT_GATE=4`，`BLOCKED=2`；
- 窗口：`OPEN=22`，`EXPIRED=1`，`NOT_OPEN=1`；
- 初始波次：9 个，最终波次：9 个；
- 指令：16 条，覆盖 `HOLD / RERANK / SPLIT / REROUTE_WORKSTATION / MERGE / RELEASE`；
- 最终调度：可释放 16、`HELD=1`、`WINDOW_MISSED=1`；
- 跨库混波：0；
- 18 条 `GATE_PASS` 候选中：16 条最终 `RELEASABLE`、1 条 `HELD`、1 条 `WINDOW_MISSED`（由早期窗口任务在前序告警中被截流、恢复时超窗产生）。

初始波次：

| 波次 | 立库/场景 | 工位 | 载具作业次数 | 说明 |
|---|---|---|---:|---|
| W01 | 堆垛机/PLT-S3 | WS-PLT-SORT-A01 | 2 托次 | 原料下架至分拣 |
| W02 | 堆垛机/PLT-S5 | WS-PLT-IN-A01 | 1 托次 | 齐套再入库 |
| W03 | 堆垛机/PLT-S6 | WS-PLT-OUT-A01 | 1 托次 | 09:40–10:10 早期窗口 |
| W04 | 堆垛机/PLT-S6 | WS-PLT-OUT-A01 | 6 托次 | 正常 T+3 窗口 |
| W05 | 堆垛机/PLT-S6 | WS-PLT-OUT-B01 | 1 托次 | B 工位 |
| W06 | 料箱/TOTE-S3 | WS-TOTE-KIT-A01 | 4 箱次 | 配盘下架 |
| W07 | 料箱/TOTE-S3 | WS-TOTE-KIT-B01 | 1 箱次 | B 工位 |
| W08 | 料箱/TOTE-S5A | WS-TOTE-STORE-A01 | 1 箱次 | 配盘再入库 |
| W09 | 料箱/TOTE-S5B | WS-TOTE-SHIP-A01 | 1 箱次 | 不入库直发 |

事件回放结果：

| 事件 | 动作/对象 | 结果 |
|---|---|---|
| CE-001 | 告警/WS-PLT-OUT-A01 | 截流 7 托、重排、W04 拆为 W04-1/W04-2、推荐 1 条改派 |
| CE-003 | 告警/WS-TOTE-KIT-A01 | 截流 4 箱、重排、W06 拆为 W06-1/W06-2、推荐 1 条改派 |
| CE-006 | 告警/WS-PLT-OUT-B01 | 未达阈值，NOT_TRIGGERED |
| CE-004 | 恢复/WS-TOTE-KIT-A01 | 占用率未恢复，IGNORED_RECOVERY |
| CE-007 | 告警/WS-TOTE-SHIP-A01 | 截流 T-TOTE-S5B-001-A，最终仍 HELD |
| CE-005 | 恢复/WS-TOTE-KIT-A01 | 合并 W06、释放 4 箱、重排 |
| CE-002 | 恢复/WS-PLT-OUT-A01 | 合并 W04、释放 6 托、重排；最早窗口任务转 WINDOW_MISSED |

最终波次编号中可见 `W04-M2`、`W06-M1`；这是拆并过程中的根波次合并命名，`W03` 未跨窗口合并。

### 7.3 复现

```bash
python make_input.py
python main.py
python -m pytest tests -q
```

程序默认写入：

```text
data/output/智能波次决策_结果.xlsx
```

---

## 八、MCP 服务

### 8.1 接口

服务：`mcp_server.py`，streamable-http，地址默认 `http://0.0.0.0:8000/mcp`。

唯一平台工具：`wave_decision(title="智能波次决策")`。

| 参数 | 是否必填 | 约束 | 说明 |
|---|---|---|---|
| `excel_url` | 是 | 文件空间相对路径（平台铸成 http(s) 签名直链） | 输入工作簿；填文件空间相对路径，请勿自行填写 http 地址 |
| `resultUrl` | 是（平台注入） | http(s) URL（由 `file_args`/平台注入） | 结果回写地址，模型留空 |

### 8.2 调用语义

```text
GET excel_url
  → 下载 xlsx
  → 校验七个 sheet
  → 门禁 → 预切分 → 排序 → 拥堵调控
  → 一个 Excel（全部结果表分表存放）
  → POST 到 resultUrl
  → 返回摘要 + 一个文件路径
```

一次调用只做一次 POST：

- URL 原有 query 参数（`u`、`d`、`exp`、`sig`、`s`、`call_id`、`tool`）全部保留；
- 追加 `filename` 与 `summary`；
- 文件名形如 `wd_<milliseconds>_<6位随机>_智能波次决策_结果.xlsx`；
- HTTP body 是 xlsx 字节，`Content-Type: application/octet-stream`；
- 结果小于 5MB。

同步返回结构：

```json
{
  "status": "success",
  "message": "智能波次决策完成：9 个波次、16 条指令、18 个候选任务；1个Excel（11张工作表）写入resultUrl",
  "filePath": "临时空间/后台产出/wd_..._智能波次决策_结果.xlsx",
  "filePathName": "wd_..._智能波次决策_结果.xlsx",
  "files": [
    {"fileName": "wd_..._智能波次决策_结果.xlsx", "filePath": "临时空间/..."}
  ],
  "sheetNames": [
    "wave_pre_split_plan",
    "task_priority_rank",
    "congestion_regulation_commands",
    "regulation_log",
    "metrics",
    "gate_results",
    "window_status",
    "waiting_or_blocked",
    "run_info",
    "policy_snapshot",
    "validation_report"
  ]
}
```

`filePath` / `filePathName` 为兼容旧平台入口保留，指向唯一的 Excel 结果；`files` 数组只有一个元素；`sheetNames` 固定列出 11 个工作表名称。

失败时统一返回 `{"status": "failed", "message": "失败 · 原因"}`。常见原因：URL 非法、下载失败、工作簿缺 sheet/校验失败、回写失败。

> 返回的 JSON 只是 MCP 协议响应元数据（摘要和路径），不是业务结果文件；业务结果固定为 1 个 Excel、11 个工作表。  
> 注意：一次调用只向 `resultUrl` 写一个对象；平台按 `filename` 保存这份 Excel 即可。

### 8.3 平台登记

`platform.example.json` 只把 `excel_url` 登记为 file arg：

```json
{
  "name": "wave",
  "transport": "http",
  "url": "http://wave:8000/mcp",
  "allowed_tools": ["wave_decision"],
  "tool_labels": {"wave_decision": "智能波次决策"},
  "file_args": {"wave_decision": {"excel_url": "url"}}
}
```

`resultUrl` 由平台按 `PUBLIC_BASE_URL` 自动注入，不放进 `file_args`。

### 8.4 本地调试

```bash
python mcp_server.py
# MCP_HOST=0.0.0.0 MCP_PORT=8000
```

直连服务函数（不启动 MCP HTTP）：

```python
from service import run_wave_decision
result = run_wave_decision("http://.../input.xlsx", "http://.../put?sig=...")
```

如果 `resultUrl` 为空或不是 http(s) URL，服务在计算前直接返回失败，不会先计算结果再丢弃。

---

## 九、测试与验收口径

| 测试 | 验证内容 |
|---|---|
| `tests/test_file_io.py` | 只接受 http(s)、拒绝凭据/片段、xlsx magic、大小限制、query 签名保留、回写响应 path |
| `tests/test_engine.py` | 21/24/95 门禁证据走查；18/4/2 门禁；窗口 22/1/1；指令 16 条；六种指令；HELD 1、WINDOW_MISSED 1；一个工作簿、每张表独立工作表、每表冻结首行 |
| `tests/test_server_e2e.py` | 本地 HTTP 下载 + 同一个 `resultUrl` 一次回写；文件名/摘要/签名参数/字节类型/`files` 和 `sheetNames`；本地路径和空参数拒绝 |

本次输出结构校验：

- `python -m py_compile` 全部通过；
- `python main.py` 生成一个 Excel（11 个工作表，每表一张表）；
- `python -m pytest tests -q` 12 项通过；
- `mcp==1.30.0` 环境下工具 schema 中 `excel_url` 描述为文件空间相对路径，`resultUrl` 由平台自动注入；
- 输出工作簿不含旧版 `execution_package.json`；工作表与 `RESULT_SHEETS` 一一对应，A1 为表头且只包含一张表。

### 已知边界

1. 性能指标只在 21 单 / 24 任务走查上验证正确性，`wave_strategy_gen_ms` 等字段是本次实测耗时，不能替代≥300 单、≥3000 明细的性能验收；
2. `cycle_reduction_pct` 为 `null`，尚未运行 FIFO 不调控基线；
3. 事件回放是离线模拟，不连接真实传感器、WMS/WCS；本地运行不修改任何上游业务系统；
4. 备选工位推荐是待确认建议，不自动执行，不保证路网最短路径；
5. 全场景走查是人工构造的模拟数据，门禁证据和窗口是快照语义，不代表生产数据质量；
6. 本次仅调整 `wave_decision_04` 项目代码与说明，未修改方案文档本身。

---

## 十、Docker

在 `AI_POC` 目录执行：

```bash
docker build -t wave-decision-mcp -f wave_decision_04/Dockerfile wave_decision_04
docker run --rm -p 8106:8000 wave-decision-mcp
```

镜像只复制运行服务所需文件：

```text
mcp_server.py service.py file_io.py config.py data.py engine.py output.py
```

`requirements.txt` 固定 `mcp==1.30.0`，避免 mcp 2.x 中 FastMCP API 变化导致启动失败。
