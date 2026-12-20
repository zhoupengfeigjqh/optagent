# 齐套预测 MCP 3.1.0 部署与接入

传入生产订单备料表和库存表，一次调用返回四类 JSON 明细；当平台注入 `resultUrl` 时，
服务把同一份四表工作簿回写文件空间，并把平台响应里的 `path` 作为顶层 `filePath` /
`filePathName` 返回，聊天里直接出现可点入口。服务端**不接收 Base64、不读取客户端路径、
不产出 HTML 报告、不下发 WMS 指令**。

3.1.0 相对 3.0.0 的破坏性变更：
- 两个工具收敛为唯一工具 `kitting_preparation`；
- 入参由 `workbook_base64` / `inventory_base64` 改为 `workbook_path` / `inventory_path`
  （模型填文件空间相对路径，平台按 `file_args` 铸成签名直链）；
- 出参去掉 `excel_base64`，改为成功回写时的 `filePath` / `filePathName`，失败时给 `delivery_note`；
- Compose 镜像改为 `kitting-mcp:3.1.0`，可用同一 Compose 项目名与旧版并存（换端口即可）。

## 1. 工具契约

### 工具 `kitting_preparation`

| 入参 | 类型 | 说明 |
|---|---|---|
| `workbook_path` | string，必填 | 生产订单备料 xlsx 的文件空间相对路径（如 `临时空间/备料.xlsx`）。**模型填相对路径，请勿填 http 地址**；平台自动铸成下载直链 |
| `inventory_path` | string，必填 | 库存 xlsx 的文件空间相对路径（如 `临时空间/库存.xlsx`），同样由平台铸成下载直链 |
| `start_date` | string，可选 | `YYYY-MM-DD`；缺省用 `app/参数.json` 的 2027-01-01 |
| `days` | integer，可选 | 正整数，含起始日；缺省 7 天 |
| `resultUrl` | string，可选 | 产出回写地址。**由运行环境自动注入，请勿自行填写**；留空时只返回四表 JSON、不交付 xlsx |

返回值始终包含四张明细表：

- `齐套缺口清单`
- `同订单专用件共现关系表`
- `WMS库存理货任务`
- `带优先级的理货任务清单`

回写成功时额外包含：

```json
{
  "filePath": "临时空间/后台产出/th_1_备料_20261220_101500_ab12.xlsx",
  "filePathName": "备料_20261220_101500_ab12.xlsx"
}
```

回写失败时**不写** `filePath`，改为：

```json
{ "delivery_note": "四表工作簿未交付：回写被拒（HTTP 403）：..." }
```

已经算好的四表结果照常返回，不因文件交付失败而丢失。

## 2. 四步算法

1. `01_齐套缺口计算`：按计划开始日匹配库存（库存地点 / WBS / 批次），按托盘维护虚拟余额，输出齐套缺口清单。
2. `02_专用件共现分析`：按专用件构建订单集合，计算共现频次、支持度、提升度，筛候选组合。
3. `03_理货任务生成`：模拟单巷道整托移位，只保留净节省为正的任务。
4. `04_理货任务排序`：拓扑排序处理前置依赖，按最早开工日和净节省排序，并离线回放校验。

`app/verify.py` 在输出层前做库存守恒、依赖和库位回放检查，不通过则整轮失败。

## 3. 平台侧配置（必须）

在管理后台登记 MCP 服务，关键字段：

```json
{
  "name": "kitting",
  "title": "齐套理货",
  "transport": "http",
  "url": "http://127.0.0.1:8108/mcp",
  "allowed_tools": ["kitting_preparation"],
  "confirmation": "never",
  "tool_labels": { "kitting_preparation": "齐套理货" },
  "file_args": {
    "kitting_preparation": {
      "workbook_path": "url",
      "inventory_path": "url"
    }
  }
}
```

- `file_args` **必配**：漏配则服务收到相对路径并直接报错，提示指向 `file_args`。
- `resultUrl` **不要**写进 `file_args`：它是回写地址，由平台依据工具 schema 自动注入。
- 改完点「连接并获取工具」刷新工具清单，并对相关账户**重新部署**，下发新 `MCP.json`。
- 服务侧只校验协议 http/https；签名直链由平台铸造，模型填写的 http 地址会原样透传，
  若部署在不可信内网，请在网络层限制入口。

## 4. 本地启动与验收

```sh
docker compose up -d --build --wait
docker compose exec -T kitting python -m unittest -v
```

同宿主机 MCP 地址：`http://127.0.0.1:8108/mcp`，探活 `http://127.0.0.1:8108/healthz`
返回 `{"status":"ok","service":"kitting-mcp","version":"3.1.0"}`。

服务默认只绑定本机；跨主机访问需配置 `MCP_TOKEN` 并用 `Authorization: Bearer <token>`，
建议由内网 HTTPS 网关代理。

## 5. 配置与边界

环境变量（非必填）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `KITTING_MAX_CONCURRENT` | 4 | 并发分析上限，满员排队 |
| `KITTING_QUEUE_TIMEOUT_S` | 10 | 排队超时（秒） |
| `KITTING_DOWNLOAD_TIMEOUT_S` | 30 | 下载签名直链超时 |
| `KITTING_PUT_TIMEOUT_S` | 30 | `resultUrl` 回写超时 |
| `KITTING_RESULT_MAX_BYTES` | 5242880 | 单次回写上限，与平台 `UPLOAD_MAX_MB=5` 对齐 |
| `MCP_TOKEN` / `MCP_ALLOWED_ORIGINS` | 空 | 跨机访问时的令牌与浏览器 Origin 白名单 |

输入边界：单表最多 3,000 行，子件不超过 150 种，单份输入 Excel 最多 2 MiB（解压后 16 MiB），
数量为非负整数，单位为件，日期 `YYYY-MM-DD`，WBS 与库存地点严格匹配。
输出工作簿若超过 5 MiB，回写会被拒并在 `delivery_note` 说明原因。

内置 `app/参数.json` 与 `app/03_理货任务生成/模拟库位.json`（34 个模拟库位、单巷道成本）。
现场替换配置后需重建镜像或只读挂载到 `/app` 对应路径。

## 6. 目录

```text
kitting-service/
├── app/
│   ├── server.py          # MCP 工具 kitting_preparation
│   ├── adapter.py         # 参数校验 / 下载解析 / 四表结果
│   ├── file_space.py      # 签名直链下载 + resultUrl 回写
│   ├── excel_io.py        # 工作簿读写与读回比对
│   ├── services.py        # 四步计算串联
│   ├── verify.py          # 库存守恒 / 依赖 / 回放校验
│   ├── 01_齐套缺口计算/ 02_专用件共现分析/ 03_理货任务生成/ 04_理货任务排序/
│   └── test_*.py          # 宿主机单测
├── examples/              # 样例输入、期望输出与基准工作簿
├── compose.yaml
└── Dockerfile
```
