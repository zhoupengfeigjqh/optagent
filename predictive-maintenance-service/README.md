# 预测性维护分析 MCP 服务

以立库堆垛机驱动电机为例：输入**振动 + 温度 + 电流 + 工况标签**的多源时序数据（一个 Excel 工作簿），
通过确定性规则模型（模糊推理健康指数 + 三路退化外推）同步计算，输出**剩余使用寿命（RUL）区间与维护建议**，
并把结果 Excel 回写平台注入的 `resultUrl`。

规则模型不使用大模型、不使用随机数；同一输入重复运行结果完全一致。

---

## 一、目录结构

```
predictive-maintenance-service/
├── mcp_server.py        # MCP 服务入口：单工具 predictive_maintenance（streamable-http）
├── service.py           # 编排层：下载→计算→Excel 字节→回写 resultUrl（不依赖 MCP SDK）
├── file_io.py           # Excel URL 回源与结果回写的可测核心（网络边界）
├── pipeline.py          # 纯函数主流程：逐设备串联评估→RUL→诊断→建议
├── data.py              # 读输入工作簿（多 sheet）+ 结构与引用校验
├── config.py            # 默认阈值、权重、枚举与策略解析（唯一事实源）
├── signal_features.py   # 振动特征：RMS/峭度/峰值因子、轴承特征频率包络谱、轴频
├── health.py            # 工况对齐、三源偏差、模糊推理健康指数 HI
├── rul.py               # 线性/指数/磨损三路退化外推 + 置信区间 + 运行小时/周期折算
├── diagnose.py          # 故障类型与位置诊断（轴承特征频率、温度、电流、不对中）
├── recommend.py         # 预警分级、维护时间窗口（避开生产高峰）、维护建议
├── output.py            # 结果工作簿组织 + 内存直出
├── make_input.py        # 生成“最小走查”输入工作簿（合成数据，含退化设备与健康对照）
├── main.py              # 命令行直跑入口（输出 data/output 的 xlsx + json）
├── requirements.txt     # mcp / openpyxl / httpx / numpy（版本锁定）
├── Dockerfile / .dockerignore
├── platform.example.json
└── tests/               # test_file_io / test_pipeline / test_server_e2e
```

---

## 二、输入工作簿契约（单文件、多 sheet）

必需 sheet：`设备台账`、`传感器清单`、`振动波形`、`温度电流`、`工况标签`
可选 sheet：`生产排班`、`策略配置`

### 1. 设备台账

| 列 | 含义 | 缺省 |
|---|---|---|
| 设备编号 / 设备名称 | 设备标识 | 必填 / 同编号 |
| 额定转速_rpm | 用于计算轴频与轴承特征频率 | 1500 |
| 轴承滚珠数 Z / 轴承节径_mm D / 滚珠直径_mm d / 接触角_deg α | 轴承几何参数，计算 BPFO/BPFI/BSF/FTF | 9 / 40 / 8 / 15 |
| 额定电流_A | 电流偏差归一化上限 | 10 |
| 轴承温度上限_C / 绕组温度上限_C | 温度偏差归一化上限 | 80 / 120 |
| 振动报警阈值_mm_s | RMS 超过即至少记为偏差 1.0 | 7.1 |
| 失效阈值HI | HI 低于该值判定失效 | 25 |

### 2. 传感器清单

`传感器编号, 设备编号, 类型(振动/温度/电流), 测点位置, 采样率Hz, 单位`

### 3. 振动波形（长表，用于频谱/包络分析）

`窗口编号, 设备编号, 传感器编号, 采样率Hz, 起始时间, 采样序号, X, Y, Z`

- 每行 = 1 个采样时间点（三轴各一列），按 `采样序号` 拼接为分析窗口；
- 单窗口至少 256 点；建议每设备/每工况保留 1~2 秒分析窗口（采样率 2~25.6kHz）；
- Excel 单 sheet 上限约 104.8 万行，单文件上限 32MB（`PM_MAX_INPUT_BYTES`）。

### 4. 温度电流

`时间, 设备编号, 传感器编号, 指标(轴承温度/绕组温度/电流), 数值`

### 5. 工况标签

`开始时间, 结束时间, 设备编号, 动作(水平运行/升降/货叉伸缩/待机), 负载档位`

- 传感器数据按时间对齐到工况，不同工况分别建立基线；
- 未覆盖时段记为 `未知工况` 并写入校验报告。

### 6. 生产排班（可选）

`日期, 是否高峰` —— 提供后，维护窗口自动避开高峰日。

### 7. 策略配置（可选）

`参数名, 参数值`，可覆盖 `config.py` 默认值，例如：
振动/温度/电流权重、振动RMS/峭度/故障特征幅值报警倍数、故障诊断报警倍数、基线天数、
失效阈值HI、二级预警/三级严重/紧急阈值（天）、维护安全余量天数、维护窗口天数、RUL上限天数。

---

## 三、计算逻辑（规则模型）

1. **工况对齐 + 基线**：按工况分组，默认取最早 `基线天数`（3 天）计算振动 RMS/峭度/故障特征幅值、
   温度、电流基线；某工况基线缺失时回退全局基线并在校验报告说明。
2. **三源偏差**（0 正常 ~ 1 达报警 ~ >1 超限）：
   - 振动偏差 = 0.35×RMS偏差 + 0.25×峭度偏差 + 0.40×故障特征幅值偏差；
   - 温度偏差 / 电流偏差：相对同工况基线的残差 ÷（上限 − 基线）。
3. **健康指数 HI（模糊推理）**：三路偏差各用 低/中/高/极高 四个隶属度集合（左肩/三角/右肩），
   4×4×4 条规则按乘积 t-norm 聚合，Takagi-Sugeno 型输出经重心法去模糊化，得到 HI ∈ [5, 95]。
4. **RUL**：
   - 线性外推（HI 对天线性拟合）；
   - 指数退化（ln(HI) 对天线性拟合）；
   - 磨损模型（严重度 100−HI 按二次多项式外推）；
   - 三路分别外推至 `失效阈值HI`，综合 RUL = 中位数，置信区间 = [最小值, 最大值]，
     置信度按模型数量、区间离散度、评估天数判定；均未触及阈值时按 `RUL上限天数` 计并标注；
   - 按工况标签折算日均运行小时与水平运行循环数，给出剩余运行小时/周期区间。
5. **故障诊断**：包络解调带通（200Hz~8kHz、不超过奈奎斯特×0.95）后取包络谱，
   BPFO/BPFI/BSF/FTF（含 2x 谐波）幅值相对基线达到 `故障诊断报警倍数`（2）即命中对应故障；
   另判润滑失效（温度偏差）、电机过载（电流偏差）、不对中（轴频 2x 幅值）。
6. **预警分级与维护窗口**：按 RUL 下限分级（≤3 天四级紧急/立即停机，≤10 天三级严重，
   ≤30 天二级预警，其余正常或一级关注）；维护窗口 = [RUL下限 − 安全余量 − 窗口天数 +1, RUL下限 − 安全余量]，
   若命中生产排班高峰则挪到低峰日，全为高峰时向前搜索低峰日。

---

## 四、输出工作簿（单次 POST 到 resultUrl）

| Sheet | 内容 |
|---|---|
| 设备健康总览 | HI、预警等级、RUL 区间、剩余运行小时/周期、主故障、维护窗口与建议 |
| RUL预测 | 三路模型点估计、综合 RUL、置信区间、置信度、折算参数、说明 |
| 维护建议 | 预警等级、维护动作、目标部件、时间窗口（含日期）、是否避开高峰、依据 |
| 故障诊断 | 候选故障类型/位置、置信度、证据、各特征频率幅值比 |
| 工况偏差统计 | 各工况的评估天数、窗口数、三源偏差均值、最新 HI |
| 特征明细 | 逐日窗口数、RMS、峭度、三源偏差、HI |
| validation_report | 输入校验、缺失/跳过/基线回退记录 |
| metrics | 设备数、窗口数、评估总天数、告警设备数、最高等级、最短 RUL 区间 |

MCP 返回：`status`（success/failed）、`message`（摘要，≤200 字）、`filePath`（取平台回写响应 `path`）、`filePathName`（`pm_<毫秒>_<8位hex>.xlsx`）。

---

## 五、本地运行与测试

```bash
cd predictive-maintenance-service
python make_input.py              # 生成样例输入 data/input/预测性维护_输入_最小走查.xlsx
python main.py                    # 生成 data/output 的 xlsx 与 json
python -m pytest tests -q         # 单测 + 端到端（外部网络打桩/本地 HTTP）
python mcp_server.py              # 启动 MCP 服务：http://127.0.0.1:8000/mcp
```

---

## 六、Docker 与平台登记

仓库根 `docker-compose.yml` 已登记服务 `predictive-maintenance`（宿主机端口 `8107:8000`，
容器 `optagent-predictive-maintenance`，只读根文件系统 + `tmpfs /tmp`）：

```bash
cd d:/公司项目/智能体/optagent
docker compose build predictive-maintenance
docker compose up -d predictive-maintenance
```

平台登记照 `platform.example.json`（无需修改 agent-backend/admin-backend 代码）：
在管理端 MCP 服务注册表新增条目或写入 `admin-backend/.platform-data/mcp-services.json`：

- `name`: `predictive-maintenance`
- `transport`: `http`
- `url`: `http://predictive-maintenance:8000/mcp`
- `allowed_tools`: `["predictive_maintenance"]`
- `tool_labels`: `{"predictive_maintenance": "预测性维护分析"}`
- `file_args`: `{"predictive_maintenance": {"excel_url": "url"}}`
- `confirmation`: `never`（同步工具，不加入 `async_tools`）

并在数字人配置的 `mcp_services` 中绑定该服务、按需开放数据准备目录（`.xlsx`）。

---

## 七、边界说明

1. 振动输入为“分析窗口抽样进 Excel”的契约；若需长时间高频原始波形，应另行改为对象存储直链 + 二进制格式。
2. 失效阈值以 HI 为口径；`诊断报警倍数` 与 `故障特征幅值报警倍数` 相互独立，前者用于故障识别，后者用于 HI 偏差归一化。
3. 运行小时/周期折算依赖工况标签中的非待机时长与水平运行段数；标签缺失时为 0。
4. 全链路仅在内存与临时目录处理，只读根文件系统下可运行；单次同步调用可能超过常规接口 200ms 目标，超限输入在校验阶段直接拒收。
