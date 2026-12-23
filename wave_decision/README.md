# 智能波次决策 POC —— 代码说明

本目录实现了《智能波次预切分设计方案_02.docx》第 3 章的最小可运行版：
**六份输入（合并为一个工作簿）→ 校验 → 分时段预切分 → 动态排序 → 拥堵调控 → 组装输出**。

代码全部为确定性规则计算，不使用大模型/随机数；同一输入、同一策略、同一事件顺序，重复运行结果完全一致。

---

## 一、目录结构

```
wave_decision_poc/
├── main.py                     # 直接运行入口
├── mcp_server.py               # MCP 服务入口：wave（streamable-http，单工具 wave_decision）
├── service.py                  # 编排层：下载→计算→Excel→回写（不依赖 MCP SDK，可单测）
├── file_io.py                  # Excel URL 回源与结果回写的可测核心（网络边界）
├── tests/test_file_io.py       # file_io 单测（外部网络用 MockTransport 打桩）
├── platform.example.json       # 平台登记示例（file_args 把相对路径铸成下载直链）
├── pipeline.py                 # 决策流程纯函数实现（main.py 直接运行仍复用）
├── make_input.py               # 生成“最小走查”输入工作簿
├── config.py                   # 枚举、默认权重/阈值、策略解析
├── common.py                   # 跨模块共用小工具（索引、时段、几何）
├── data.py                     # 读取输入 + 校验
├── pre_split.py                # wave_pre_split
├── ranking.py                  # task_priority_rank
├── congestion.py               # congestion_regulate + recommend_route_workstation
├── package.py                  # build_execution_package
├── output.py                   # 写 Excel/JSON 与结果 sheet 组织
├── requirements.txt            # Python 依赖：mcp、openpyxl
├── Dockerfile                  # 打包为 wave-decision-mcp 镜像
├── .dockerignore
├── data/
│   ├── input/
│   │   └── 智能波次决策_输入_最小走查.xlsx   # 一个文件、六个 sheet
│   └── output/
│       ├── execution_package.json          # 最终执行包（唯一事实源）
│       └── 智能波次决策_输出_最小走查.xlsx   # 人读视图（3 结果 + 日志 + 指标 + 校验）
└── README.md
```

---

## 二、如何运行

依赖：Python 3.10+。直接运行 `main.py` 只需 `openpyxl`；MCP 服务还需安装 `requirements.txt` 中的 `mcp`。

```bash
pip install -r requirements.txt
```

```bash
cd wave_decision_poc
python make_input.py          # 生成输入（已存在可跳过）
python main.py                # 运行并生成输出
```

`main.py` 也接受参数：

```bash
python main.py --input data/input/智能波次决策_输入_最小走查.xlsx --output-dir data/output
```

---

## 三、输入文件说明

输入是**一个 Excel 工作簿**，用 6 个 sheet 对应方案的“六份 Excel 输入文档”：

| Sheet | 对应输入文档 | 最小走查内容 |
|---|---|---|
| 出库订单 | 出库订单.xlsx | 5 张已审批容器出库订单 |
| 硬件任务 | 硬件任务.xlsx | 5 个待执行硬件任务（每单 1 任务） |
| 库位库区 | 库位库区.xlsx | A/B 两区、A-01/B-01 两巷道及两个工位交接位 |
| 设备工位状态 | 设备工位状态.xlsx | WS-A01、WS-B01 两个工位 |
| 策略配置 | 策略配置.xlsx | 启用“全局效率最大化”，权重/阈值全部落表 |
| 拥堵事件 | 拥堵事件.xlsx | CE-001 告警、CE-002 恢复 |

字段名与方案第 2 章一致；带 `*` 的为模拟补充字段。

---

## 四、默认阈值与权重（方案默认值）

以下默认值已固化在 `config.py`，同时写进输入文件的“策略配置” sheet。若策略配置中缺某项，代码自动回退到这里的默认值。

### 4.1 五种策略权重（方案 3.3.2，合计恒为 1）

| 策略编码 | 策略名 | w_u | w_p | w_b | w_d | w_y | 特殊参数 |
|---|---|---|---|---|---|---|---|
| GLOBAL_EFFICIENCY | 全局效率最大化 | 0.25 | 0.20 | 0.20 | 0.25 | 0.10 | 无 |
| EQUIPMENT_UTILIZATION | 设备利用率最高 | 0.20 | 0.15 | 0.10 | 0.45 | 0.10 | 无 |
| AISLE_BALANCE | 巷道均衡 | 0.20 | 0.15 | 0.45 | 0.10 | 0.10 | 无 |
| TARGET_ORDER_FIRST | 指定订单优先 | 0.25 | 0.20 | 0.20 | 0.25 | 0.10 | target_order_ids |
| TARGET_AISLE_FIRST | 指定巷道优先 | 0.25 | 0.20 | 0.20 | 0.25 | 0.10 | target_aisle |

最小走查默认启用 `GLOBAL_EFFICIENCY`。

### 4.2 类型偏好（方案 3.3.1，因子 Y）

| 出库单类型 | 默认值 |
|---|---|
| 容器出库 | 1.0 |
| 拣货出库 | 0.8 |
| 盘点出库 | 0.5 |

### 4.3 公共运行参数与阈值（方案 3.4.1）

| 参数 | 默认值 | 含义 |
|---|---|---|
| wave_max_orders | 20 | 每波最大订单数 |
| wave_max_details | 100 | 每波最大物料明细数 |
| release_window_min | 180 | 实时产能折算的单批释放观察窗（分钟） |
| max_reroutes_per_event | 1 | 单次告警最多推荐的备选工位数 |
| trigger_station_occupancy | 0.85 | 工位/输送线占用率告警阈值 |
| trigger_aisle_occupancy | 0.85 | 巷道占用率告警阈值 |
| trigger_backlog_tasks | 10 | 积压任务数告警阈值 |
| trigger_wait_sec | 180 | 等待时长告警阈值（秒） |
| trigger_severity | 高 | 直接触发告警的严重等级 |
| recovery_factor | 0.8 | 恢复阈值 = 告警阈值 × 该系数 |

### 4.4 其它枚举映射

- 时段：上午 08:00—12:00、下午 12:00—18:00、夜班 18:00—次日 08:00；编码 `AM/PM/NIGHT`。
- 订单紧急度：高=1.0、中=0.5、低=0。
- 优先级：整数 1—5，1 最高；归一化 `P=(5−优先级)/4`。
- 出库单类型编码：`CONTAINER_OUT/PICK_OUT/COUNT_OUT`。
- 严重等级编码：高=`HIGH`、中=`MEDIUM`、低=`LOW`。

> 以上全部来自方案，没有需要额外“按项目背景补查”的缺省值；若后续新增参数，缺省值应回填到 `config.py` 并在此表记录。

---

## 五、输出文件说明

### 5.1 `execution_package.json`（方案输出④，唯一事实源）

包含：`package_id`、`generated_at`、`mode`、`strategy_*`、`policy_snapshot`、`wave_plan`、`task_sequence`、`commands`、`regulation_log`、`metrics`。

### 5.2 `智能波次决策_输出_最小走查.xlsx`

| Sheet | 对应 |
|---|---|
| wave_pre_split_plan | 输出① 初始波次预切分方案 |
| task_priority_rank | 输出② 最终动态排序清单 |
| congestion_regulation_commands | 输出③ 调控指令集 |
| regulation_log | 每个事件的前后状态与指令清单 |
| metrics | 运行监控指标 |
| validation_report | 输入校验与业务过滤记录 |

---

## 六、最小走查结果摘要（与方案附录 B 一致）

- 初始波次：`W01`（24 明细，29 分钟）、`W02`（22 明细，33 分钟）。
- 基础得分：T0001=73.83，T0004=58.75，T0002=56.33，T0003=53.83，T0005=51.25。
- 事件 CE-001（工位 WS-A01 告警）→ 截流 T0001/T0002/T0003 → 重排 → W01 拆为 W01-1/W01-2 → 推荐 T0001 改派 WS-B01（待确认）。
- 事件 CE-002（工位 WS-A01 恢复）→ 合并回 W01-M1 → 释放 3 任务 → 再次重排回基础顺序。
- 指令序列：`HOLD → RERANK → SPLIT → REROUTE_WORKSTATION → MERGE → RELEASE → RERANK`。

代码内置自检（`main.py` 的 `_self_check`）会核对上述得分、顺序与波次，验证通过才会正常结束。

---

## 七、MCP 服务：wave

`mcp_server.py` 把算法封装为 **streamable-http** MCP 服务，只暴露一个工具 `wave_decision`：
**输入 Excel 直链 → 同步完成下载/校验/预切分/排序/调控/组装 → Excel 结果回写 `resultUrl` → 同步返回摘要与 `filePath`**。无后台线程、无受理 JSON。

| 参数 | 来源 | 说明 |
|---|---|---|
| `excel_url` | 模型填文件空间相对路径，平台 `file_args` 铸成签名下载直链（`platform.example.json` 的 `{"excel_url": "url"}`） | 输入工作簿须含六个 sheet |
| `resultUrl` | 平台自动注入，模型不可见 | 结果 Excel 回写到该地址 |

同步返回与回写正文的成败形状一致：`status` 只有 `success` / `failed`，`message` 结论前置；成功时带 `filePath` / `filePathName`，取自平台回写响应的 `path`。失败也照常回写 JSON（无工作簿可交时）。

本地直连调试（不接平台时 `resultUrl` 留空会返回失败说明）：

```bash
python mcp_server.py                 # MCP_HOST=0.0.0.0 MCP_PORT=8000，地址 http://127.0.0.1:8000/mcp
python -m pytest tests -q            # 单测（在 wave_decision 目录执行，python -m 把当前目录加入 sys.path）
```

## 八、Docker 与编排

仓库根 `docker-compose.yml` 已登记服务 `wave`（宿主机端口 `8106:8000`，容器 `optagent-wave`，只读根文件系统 + `tmpfs /tmp`）：

```bash
cd d:/公司项目/智能体/optagent
docker compose build wave
docker compose up -d wave
```

平台登记照 `platform.example.json`：服务地址 `http://wave:8000/mcp`，`allowed_tools: ["wave_decision"]`，`file_args` 把 `excel_url` 铸成下载直链；`resultUrl` 由平台自动注入，无需手工配置。

## 九、口径与边界说明

1. **性能指标仅在本 5 订单/5 任务走查上做正确性验证。** `wave_strategy_gen_ms`、`wave_calc_ms`、`control_response_ms` 是本次实测耗时（最小数据集，通常为 0ms）。方案 §5.1 的“≥300 订单、≥3000 明细、≤30 秒、≤5 秒、周期缩短≥20%”需在对应规模与基线对照实验后另行验收。
2. **`cycle_reduction_pct` 为 `null`**：方案要求与“按任务编号 FIFO、不调控”的基线做对照后才能计算，本走查未运行对照基线。
3. **`REROUTE_WORKSTATION` 只是推荐**，不自动改变任务目标与释放状态；告警恢复后未确认的推荐自动置 `EXPIRED`。
4. **“实时反馈”在 POC 中为按事件时间顺序回放**，不包含真实传感器采集与网络传输时延。
5. **拆单/合并均以订单为最小单位**，不拆订单、不拆物料明细。
