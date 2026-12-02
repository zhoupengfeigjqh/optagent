# `hd_scheduling_submit` 异步 MCP 服务约定

> 服务：`hd`（单工序排产）｜工具：`hd_scheduling_submit`
> 结构范本：`ocr-service`（已跑通）。本文所有平台侧规则均取自其实际实现。
> 更新日期：2026-09-28（§4 结果形状**去掉业务细分码 `code`**：只保留 `status` + `message` + 业务字段，
> 与范本 `ocr-service` 的 `{status, message, text}` 对齐；`status` 仍只有 `success` / `failed`）

---

## 1. 原理（三步）

```
① 输入     工具 inputSchema 里声明 resultUrl      → 平台自动注入（模型看不到）
② 提交     立即返回受理 JSON（含 job_id）           → 模型据此回复"已受理"
③ 回写     算法算完后 POST 回 resultUrl           → 平台落盘 → "后台记录"出现条目
```

`resultUrl` 就是**开关**：有值走异步，缺省/不可信走同步。

**改造的收益**：当前同步模式下，工具会阻塞等算法回调（上限 `求解时间 + 60 秒`），而平台单次 MCP 调用超时由
`MCP_TIMEOUT_MS` 决定（本仓库默认 **60s**）—— 只要求解时长超过该上限就必然超时，且**超时后平台会重试 1 次，
算法侧收到两次提交**。异步化后调用毫秒级返回，不再有这个问题。

---

## 2. 输入结构

### 2.1 平台要求（三条硬规则）

| # | 规则 |
|---|---|
| 1 | `properties` 里**必须有 `resultUrl`**（名字逐字一致），类型 `string` 即可 |
| 2 | **不要放进 `required`**（有默认值即不在 required，平台照样注入） |
| 3 | 声明后平台会**从给模型的 schema 中删掉它** —— 模型看不到、填不了；注入时**覆盖**模型填的任何值 |

### 2.2 完整 `inputSchema`（在你现有结构上只加 `resultUrl`）

```json
{
  "name": "hd_scheduling_submit",
  "description": "提交单工序排产任务。本工具**立即返回受理**（含 job_id），求解在算法侧后台进行，完成后结果自动出现在后台记录里、并可在后续对话中读取，无需重复提交。排产输入配置共 7 个属性：capacityVersion（产能信息数据版本）、lineVersion（产线信息数据版本）、electricityVersion（产线电价信息数据版本）、planVersion（排产计划数据版本）、switchVersion（工单切换时间数据版本）、solvingTime（求解时间，单位秒）、targetPriorities（目标优先级配置列表）。5 个数据版本均为 realRelativePath，即 Excel 解析入库时的 source_value，每一类必须指定且只能指定一个版本，5 类缺一不可。目标优先级规则编码固定为 PR001~PR009，只设置优先级数字，数字越小优先级越高，不设置（留空）表示该规则不参与本次求解。受理后算法侧求解上限为「求解时间 + 60 秒兜底缓冲」：按时完成、超时撤销、求解失败都会产出结果。结果均可在后台记录中查看。",
  "inputSchema": {
    "type": "object",
    "properties": {
      "uid": { "type": "string", "description": "用户ID，用于标记任务归属" },
      "sid": { "type": "string", "description": "会话ID，用于标记任务归属" },
      "input": {
        "type": "object",
        "description": "排产输入配置，包含 7 个属性",
        "properties": {
          "capacityVersion": { "type": "string", "description": "产能信息的数据版本（businessType=1），aps_production_capacity.source_value" },
          "lineVersion": { "type": "string", "description": "产线信息的数据版本（businessType=2），aps_production_line.source_value" },
          "electricityVersion": { "type": "string", "description": "产线电价信息的数据版本（businessType=3），aps_production_line_electricity.source_value" },
          "planVersion": { "type": "string", "description": "排产计划的数据版本（businessType=4），aps_production_plan.source_value" },
          "switchVersion": { "type": "string", "description": "工单切换时间的数据版本（businessType=5），aps_switch_time.source_value" },
          "solvingTime": { "type": "integer", "description": "求解时间（秒）。限制算法侧求解时长；算法侧等待上限为「求解时间 + 60 秒兜底缓冲」，超出即判为超时，不产出可用排产结果" },
          "targetPriorities": {
            "type": "array",
            "description": "目标优先级配置列表，ruleId 固定取 PR001~PR009，rulePriority 越小优先级越高，留空表示该规则不参与本次求解",
            "items": {
              "type": "object",
              "properties": {
                "ruleId": { "type": "string", "enum": ["PR001","PR002","PR003","PR004","PR005","PR006","PR007","PR008","PR009"], "description": "规则编码，固定为 PR001~PR009" },
                "rulePriority": { "type": "integer", "description": "规则优先级，数字越小优先级越高；为空则不考虑该规则" }
              },
              "required": ["ruleId"]
            }
          }
        },
        "required": ["capacityVersion","lineVersion","electricityVersion","planVersion","switchVersion","solvingTime","targetPriorities"]
      },
      "resultUrl": {
        "type": "string",
        "description": "结果回写地址，由运行环境自动注入，模型无需填写"
      }
    },
    "required": ["uid", "sid", "input"]
  }
}
```

**相比现状，只改三处**：① 新增 `resultUrl`；② `description` 把"同步等待结果"改成"立即返回受理"（这段文本**直接给模型看**，不改会让模型以为一调用就阻塞几分钟而不敢用）；③ `solvingTime` 说明里去掉"决定本工具最长等待时间"。

---

## 3. 提交后的返回（立即返回给模型）

```json
{
  "job_id": "hd_1790328130074_4005b4b0",
  "status": "accepted",
  "message": "已受理，正在后台求解；完成后结果会自动出现在后台记录与后续对话里，无需重复提交。"
}
```

| 字段 | 说明 |
|---|---|
| `job_id` | `hd_<毫秒时间戳>_<随机8位>`；模型会复述给用户，也是回写 `filename` 的主干 |
| `status` | 固定 `"accepted"` |
| `message` | 含"无需重复提交" —— 否则模型常会再调一次，白排一遍 |

**同步降级**（`resultUrl` 缺失，或其协议不是 http/https）：直接返回原来的同步结果，并在前面说明原因：

```
错误：仅支持 http/https URL
（回写地址不可用，已改为同步返回）
{算法返回的完整结果}
```

---

## 4. 后台完成后的回写

### 4.1 请求形状

```http
POST {resultUrl}&filename=hd_1790328130074_4005b4b0.json&summary=排产完成，12 条工单
Content-Type: application/json; charset=utf-8

{统一结果 JSON，见 4.3}
```

| 项 | 规定 |
|---|---|
| **必须保留** `resultUrl` 原有 query | `u/d/exp/sig/sid/call_id/tool` 一个不丢；否则 403 或写错目录 |
| 追加参数方式 | **用 URL 解析器**追加，不能字符串拼 `&filename=`（URL 可能已有 query / 带 fragment） |
| `filename` | `{job_id}.json`；不含路径分隔符、不含 `..`、非空 |
| `summary` | **MUST 提供**（界面标题的唯一来源），一行 ≤200 字符，且**失败结论前置**（见 4.4） |
| body | **统一结果 JSON**（UTF-8），非空；形状见 4.3 |
| 成功判据 | HTTP `200` 或 `202` |

### 4.2 取值一览

| 项 | 取值 | 说明 |
|---|---|---|
| `job_id` | `hd_<毫秒>_<8位随机>` | 前缀 `hd_` 必须保留：多服务共存时 job_id 全局唯一，否则落盘互相覆盖 |
| `filename` | `{job_id}.json` | 结果是结构化 JSON，用 `.json` |
| `summary` | 由服务按本次业务结果生成（见 4.4） | 界面上那一行标题；**必须提供** |
| body | 统一结果 JSON（见 4.3） | 平台**不解析**，原样存、原样读（模型用 `read_file` 取） |

### 4.3 结果形状（**统一**，2026-09-28）

回写的 body **MUST** 是**标准 JSON**，且**成功与失败同一形状**：

```jsonc
{
  "status": "success" | "failed",   // ★ 统一取值域：平台与界面**只**按它判成败
  "message": "排产完成，12 条工单",  // 一行给人看的说明；失败时是**原因**
  ...                               // 其余业务字段（如 orderCount / orders）
}
```

| 字段 | 必填 | 规定 |
|---|---|---|
| `status` | ✅ | **只能是 `"success"` 或 `"failed"`**。MUST NOT 用数字或其它字符串——平台与界面**不做任何映射**，直接据此判成败 |
| `message` | 建议 | 一行可读说明；失败时是原因。同时作为 `summary` 的取值来源（见 4.4） |
| 其他业务字段 | 可选 | 如 `orderCount` / `orders`；平台不解析，只是原样存给人和模型读 |
| `viewUrl` / `viewUrlName` | 可选 | **唯一例外**：平台会做**形态卫生**并抽成 sidecar 随工具记录下发（见 §4.7），但**不改写值、不拼前缀、不校验 scheme** |
| `filePath` / `filePathName` | 可选 | 同上，同一套 sidecar 机制（`kind: 'file'`，见 §4.7.1）：值是**文件空间相对路径**，取自回写响应的 `path` |

- **MUST NOT** 再放业务细分码（`code` 之类）：成败只由 `status` 表达，细分信息写进 `message` 或自定义业务字段
  （范本 `ocr-service` 的返回就是 `{status, message, text}`，没有 `code`）；
- **MUST NOT** 用自然语言纯文本作结果；
- **失败 MUST 照常回写**（否则界面上什么都不出现，用户无法区分"还在算 / 失败了 / 挂了"）；
- **同步路径同样适用**：`resultUrl` 缺省时的**同步返回** MUST 是**同一形状**（`status: success|failed`）——
  不得只在异步回写时统一，否则模型在同步/异步两条路径上会看到两套形状；
- 平台对本 JSON **仍不解析**（原样存、原样读）；`status` 的**取值域由服务保证**。

### 4.4 摘要生成（决定界面标题；**硬规则**）

`summary` 参数 **MUST 提供**——它是界面标题的**唯一**来源；且 **MUST 表达业务成败**，
**失败结论 MUST 前置**（标题是**单行省略号**，结论写在末尾会被截掉）。

结果里不再有业务细分码（§4.3），故**没有码表**：由服务按自己的内部结果生成一行，
成功说结果、失败说原因。示例：

| 本次结果 | 建议 `summary` |
|---|---|
| 排产成功 | `排产完成，{N} 条工单` |
| 排产超时（提交已撤销） | `失败 · 排产超时，本次提交已撤销，可调大 solvingTime 后重试` |
| 排产失败 | `失败 · 排产失败：{一行原因}` |

> 实现上通常直接复用正文的 `message`（本文件 §5 Demo 即 `summary = payload["message"]`）：
> 两者面向同一个人，取同一个值时不会出现"标题与正文说法不一"。

### 4.5 回写示例（成功 / 失败**同一形状**）

**成功（`status=success`）**：

```json
{
  "status": "success",
  "message": "排产完成，12 条工单",
  "orderCount": 12,
  "orders": [
    { "orderNo": "WO-1001", "line": "L1", "start": "2026-09-26T08:00:00", "end": "2026-09-26T12:00:00" }
  ]
}
```

**超时 / 失败（`status=failed`）** —— **也要回写**：

```json
{
  "status": "failed",
  "message": "求解超时，本次提交已撤销"
}
```

> 失败不回写的话，界面上什么都不出现，用户无法区分"还在算 / 超时了 / 挂了"。
> 注意：平台 sidecar 里的 `status` 恒为 `done`（回写即完成），业务成败只体现在**正文的 `status`** 和 **`summary`** 里。

### 4.6 平台响应

| 响应 | 含义 |
|---|---|
| `202 {"path":"临时空间/后台产出/…","size":1234}` | 落盘成功 |
| `403 FILE_SIGN_INVALID` | 签名无效/过期（回写地址默认 **12 小时**有效，`DEFAULT_PUT_TTL_MS`） |
| `400 VALIDATION_FAILED` | `filename` 非法 / body 为空 |
| `413` | body 超过 5MB —— 结果可能很大时，请先判大小、超限则降级为只回写状态 |

### 4.7 视图链接字段 `viewUrl` / `viewUrlName`（可选；2026-10-10）

若本次结果有一个**能跳转查看的页面地址**（如数据源的表格预览页），就在正文里多给一个 `viewUrl`，
可选再给一个**同层的** `viewUrlName` 作显示名（位置见 §4.3 的"其他业务字段"）：

```json
{
  "status": "success",
  "message": "产能表解析完成",
  "viewUrl": "/datasource/dsdasds/dstsd/abc/xlsx",
  "viewUrlName": "一车间产能明细"
}
```

| 项 | 规定 |
|---|---|
| 字段名 | `viewUrl`（判定**大小写不敏感**）。界面**只按字段名**识别，MUST NOT 依赖"值看起来像不像地址" |
| 名称字段（可选） | `viewUrlName`：MUST 与它命名的 `viewUrl` **同层**（大小写不敏感），界面用它作入口的**显示名**。**不给就显示地址**（界面会做中段省略）——平台与界面**都不推断名称**（不从 URL 末段取名、不用"视图 1/2"之类占位） |
| 值的形态 | **二选一**：① 根相对路径（**单个** `/` 开头，如 `/datasource/…/xlsx`）；② 完整 `http(s)://` 地址 |
| **MUST NOT** | 协议相对（`//host/…`）、缺协议只给 `host:port/…`、`javascript:` / `data:` 等其它 scheme、含反斜杠或控制字符。以上形态**不会被链接化**（不产生入口） |
| 前缀归属 | 根相对路径的前缀**由界面补**（= 用户当前访问的入口）。服务 MUST NOT 自行拼接平台入口地址 |
| 说明文案 | 界面**标题**沿用 `summary`（§4.4 是标题的唯一来源）；`viewUrlName` 只是**链接自身的显示名**，两者用途不同、不互相替代 |
| 缺失语义 | 不带 `viewUrl` = 本次没有可跳转的页面（界面上入口行**整行不渲染**，其余展示不变）；失败结果（`status: "failed"`）通常不带 |
| 平台行为 | 平台对本字段**不改写值、不拼前缀、不校验 scheme**，只做**形态卫生**（字符串、trim 后非空、无控制字符与反斜杠、长度上限内），并把它**抽成 sidecar**（记录行里的 `view_links`）**随工具调用记录下发**。两个直接后果：① **结果正文被外置时入口照样在**（外部来源超内联阈值落临时空间；内置工具不落盘），界面不必先加载正文就能给出入口；② sidecar **不占用模型上下文回灌预算**。是否**可点**（根相对路径补当前入口）仍由**前端展示层**判定 |
| 可达性 | 该路径必须能在用户访问的入口上打开（否则点开是 404 / 空白页）——这属于**部署路由**配置，不是平台职责 |

### 4.7.1 本地文件空间字段 `filePath` / `filePathName`（可选；2026-10-15，2026-10-21 起 BOM 服务采用）

若本次结果**自己产出了文件**（如合并出的 xlsx），就别编下载地址，改给**文件空间相对路径**：

```json
{
  "status": "success",
  "message": "合并完成：327 行",
  "filePath": "临时空间/后台产出/th_1_总BOM_WCCMT-00000B0570_bom_1792_ab391a00_报告.html",
  "filePathName": "总BOM_WCCMT-00000B0570_bom_1792_ab391a00_报告.html",
  "mergedFile": {
    "filePath": "临时空间/后台产出/th_1_总BOM_WCCMT-00000B0570_bom_1792_ab391a00.xlsx",
    "filePathName": "总BOM_WCCMT-00000B0570_bom_1792_ab391a00.xlsx"
  }
}
```

（这是 `bom-service` 2026-10-22 起的**双产出**历史形状：顶层是报告、`mergedFile` 是数据文件。
只产一个文件时，就只给顶层 `filePath` / `filePathName`。**2026-12-02 起 `bom_merge` 改为单工作簿
单次回写（§4.8），不再产出报告 + 数据两条记录。**）

| 项 | 规定 |
|---|---|
| 值从哪来 | **回写响应里的 `path`**（§4.6 的 `202 {"path": …}`）——原样回传即可。它由平台铸造，是**权威路径**；服务 MUST NOT 自己拼（拼出来的多半点不开） |
| 形态 | 相对**数字人数据根**的 posix 路径、单段文件名、无 `..` / 反斜杠 / 控制字符。当前唯一落点是 `临时空间/后台产出/{会话}_{产出名}` |
| 与 `viewUrl` 的关系 | **二选一**：产文件就用 `filePath`，外部页面地址才用 `viewUrl`。两者都给也不会冲突（各成一条入口），但通常没有意义 |
| 名称 | `filePathName`（可选，MUST 同层）：入口显示名，不给就显示路径（中段省略） |
| 平台行为 | 与 `viewUrl` **同一套**：不改写值、不补前缀、只做形态卫生，抽成同一个 sidecar（`view_links`，条目带 `kind: 'file'`）随工具记录下发；正文外置时入口照样在 |
| 点开行为 | 前端把相对路径转成"按扩展名预览"的那条路（与**在文件空间里点文件**完全一致）：文本进面板、`.html` 进**沙箱 iframe**、`.xlsx` 等走**下载引导**。因此该路径必须落在**可读**的白名单目录内（`临时空间/后台产出/` 已于 2026-10-21 放开**只读**访问；上传/删除/列目录仍不给） |
| 生命周期 | 与临时空间一致：**30 天未访问**清理，过期后入口点开 404 |
| **一次多个产出** | **允许**：同一个 `resultUrl` 可以 POST **多次**（签名不消费），每次换 `filename` 即多一条产出记录；返回值里给一条顶层 `filePath`（第一入口），其余放进**任意**对象/数组字段里（抽取只看字段名 `filePath`，不看容器名，**默认最多 50 条**）。顶层那条 MUST 是你最想让用户先看到的那个 |
| 反面用法 | MUST NOT 新建与 `artifact` / `filePath` 语义相近的字段名（如 `artifacts`）：平台不认，人也会读混。范本见 `bom-service`：报告在顶层 `filePath`，xlsx 在 `mergedFile: {filePath, filePathName}` |

### 4.8 文件型异步产出：一次任务只回写一次（2026-12-02）

当一个工具的结果**全部在一个文件里**（如合并后的工作簿：总 BOM + 问题清单），允许 body 直接是文件本体，
结论只放 query 的 `summary`——**不再另发一份统一结果 JSON**：

```http
POST {resultUrl}&filename=bom_1790328130074_4005b4b0_总BOM.xlsx&summary=合并完成：327 行，问题 13 条（错误 1 / 警告 12），详见问题清单
Content-Type: application/octet-stream

<工作簿字节>
```

| 项 | 规定 |
|---|---|
| 适用前提 | 结果需要人打开文件才有意义，且文件已包含全部业务信息（含问题/待确认明细） |
| **只 POST 一次** | 一次任务 MUST 只回写一次；`filename` 一次定死。多次 POST 会在「后台记录」里出现多条，与「一个结果」冲突 |
| 成功判据 | 与 §4.6 相同（200/202 且响应含 `path`） |
| 无文件可交 | 没有产出（无变化）或执行失败时，MUST 回退到 §4.3 的统一结果 JSON（`{status, message, counts}`），仍只 POST 一次 |
| `summary` | ≤200 字符、单行、**结论前置**；成功说行数与问题数，失败以 `失败 · ` 开头（§4.4 同口径） |
| 业务成败 | 只体现在 `summary`：产出的 `.meta.json` 里 `status` 恒为 `done`（回写即完成） |
| 模型可见性 | 结果正文不落盘为文本；模型在后续对话里从「后台记录」清单拿到 `summary` 与路径，明细需打开文件 |

**代价（需知情）**：这条路径放弃了「机器可读的业务状态」。若某类任务需要按 `status` 统计成败，
就仍按 §4.3 发 JSON（但那会产生第二条记录），或在文件型路径下另行落日志。

> 参考实现：`bom-service-v2` 的 `bom_merge`（规格 `specs/035-bom-merge-async/`）。它同时是 §4.7.1
> 双产出的反例修正：不再产出 HTML 报告 + xlsx 两条记录，而是**一个工作簿承载全部信息**。

---

> 说明：**同步工具结果**里的 `viewUrl` 由平台抽成 sidecar（`view_links`），界面在**回答正文之后**渲染为入口行
> （显示名 = `viewUrlName`，缺省为地址，新窗口打开）；**异步产出（铃铛）** 正文里的 `viewUrl` 由界面在"结构化查看"里
> 渲染为链接（文本 = 值本身）。两条链路共用同一份值归一化实现。
> 规格依据：`specs/002-conversation-runtime/spec.md` §4.7（`TR-40`~`TR-43`，字段判定与值归一化）
> 与 §4.8（`TR-44`~`TR-48`，sidecar 抽取、下发与入口行）。
>
> **2026-10-12 补充（平台侧口径修正，服务的写法不变）**：平台下发给模型与落盘的结果文本 = 服务返回的
> **`content` 文本本身**（不再把整个 MCP 结果对象整体序列化成"字符串里的 JSON"），因此正文第一层的
> `viewUrl` 即可被抽取；`type:'image'` 块转 `[图片 mime ~体积]` 占位（base64 不入结果文本）。
> 服务侧无需任何改动——返回 dict / list 或 JSON 文本都仍然可以。
> 平台侧实现与验收见 `specs/002-conversation-runtime/spec.md` §4.9（`TR-49`~`TR-52`）。

---

## 5. Demo（`hd` 服务，可直接跑）

```python
"""排产 MCP 服务：hd_scheduling_submit（异步）。结构对齐 ocr-service。"""
import json
import os
import sys
import threading
import time
import uuid
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlencode, urlparse, urlsplit, urlunsplit

import httpx
from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, Field

mcp = FastMCP("hd", host="0.0.0.0", port=8002)          # 端口按你的部署改

# ── 常量 ──────────────────────────────────────────────────────
JOB_PREFIX = "hd"                                       # ★ 必须保留：跨服务唯一
RESULT_SUFFIX = ".json"
SUMMARY_MAX_CHARS = 200
MAX_BODY_BYTES = 5 * 1024 * 1024                        # 平台上限 5MB，超出回写会 413
UPLOAD_TIMEOUT = float(os.environ.get("HD_UPLOAD_TIMEOUT_S", "10"))


# ── 输入结构（pydantic → FastMCP 自动生成 inputSchema）──────────
class TargetPriority(BaseModel):
    ruleId: Literal["PR001", "PR002", "PR003", "PR004", "PR005", "PR006", "PR007", "PR008", "PR009"] = Field(
        description="规则编码，固定为 PR001~PR009"
    )
    rulePriority: int | None = Field(
        default=None, description="规则优先级，数字越小优先级越高；为空则不考虑该规则"
    )


class SchedulingInput(BaseModel):
    capacityVersion: str = Field(description="产能信息的数据版本（businessType=1），aps_production_capacity.source_value")
    lineVersion: str = Field(description="产线信息的数据版本（businessType=2），aps_production_line.source_value")
    electricityVersion: str = Field(description="产线电价信息的数据版本（businessType=3），aps_production_line_electricity.source_value")
    planVersion: str = Field(description="排产计划的数据版本（businessType=4），aps_production_plan.source_value")
    switchVersion: str = Field(description="工单切换时间的数据版本（businessType=5），aps_switch_time.source_value")
    solvingTime: int = Field(description="求解时间（秒）。算法侧等待上限为「求解时间 + 60 秒兜底缓冲」，超出即判为超时，不产出可用排产结果")
    targetPriorities: list[TargetPriority] = Field(
        description="目标优先级配置列表，ruleId 固定取 PR001~PR009，rulePriority 越小越高，留空表示不参与"
    )


# ── 工具入口：立即受理 ─────────────────────────────────────────
@mcp.tool()
def hd_scheduling_submit(
    uid: Annotated[str, Field(description="用户ID，用于标记任务归属")],
    sid: Annotated[str, Field(description="会话ID，用于标记任务归属")],
    input: SchedulingInput,  # noqa: A002  参数名与既有 schema 一致
    resultUrl: Annotated[
        str | None,
        Field(
            description=(
                "结果回写地址。**由平台自动注入，请勿自行填写**；"
                "留空（默认）时按同步方式阻塞返回统一结果 JSON（§4.3）"
            )
        ),
    ] = None,
) -> str:
    """提交单工序排产任务。

    本工具**立即返回受理**（含 job_id），求解在算法侧后台进行；完成后结果自动出现在
    后台记录里、并可在后续对话中读取，无需重复提交。留空 resultUrl 时按同步方式返回
    **统一结果 JSON**（§4.3，`status` 同样是 success/failed）。
    """
    if resultUrl:
        err = check_http_url(resultUrl)
        if err:
            # 回写地址的协议不可用：忽略它并降级为同步。
            # 不能照样 POST（等于向任意目标发请求）；也不能静默丢弃（调用方会一直等不到结果）。
            return f"{err}\n（回写地址不可用，已改为同步返回）\n" + json.dumps(
                result_payload(submit_and_wait(uid, sid, input)), ensure_ascii=False
            )
        job_id = make_job_id()
        threading.Thread(
            target=_submit_and_post, args=(job_id, uid, sid, input, resultUrl), daemon=True
        ).start()
        return accepted_payload(job_id)
    # 无 resultUrl = 同步：同样返回**统一结果形状**（平台/模型看到的形状与异步路径一致）
    return json.dumps(result_payload(submit_and_wait(uid, sid, input)), ensure_ascii=False)


# ── 后台线程体：求解 → 回写 ────────────────────────────────────
def _submit_and_post(
    job_id: str, uid: str, sid: str, cfg: SchedulingInput, resultUrl: str
) -> None:
    """失败**只记 stderr**：受理早就返回了，这里没有第二条通道可回话。"""
    result = submit_and_wait(uid, sid, cfg)          # 原阻塞逻辑，现在跑在后台线程里
    payload = result_payload(result)                 # ★ 统一结果形状（§4.3）
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(body) > MAX_BODY_BYTES:                   # 超限会 413（产出丢失）→ 降级为只回状态
        body = json.dumps(
            {"status": payload["status"],
             "message": f"结果过大（{len(body)} 字节），未回写正文"},
            ensure_ascii=False,
        ).encode("utf-8")
    err = post_result(
        with_filename(resultUrl, result_filename(job_id), payload["message"]), body
    )
    if err:
        print(f"异步任务 {job_id} {err}", file=sys.stderr)


# ── ★ 你的算法调用（原有同步逻辑原样复用）──────────────────────
def submit_and_wait(uid: str, sid: str, cfg: SchedulingInput) -> dict:
    """提交算法 + 阻塞等回调（上限 solvingTime + 60 秒）；返回**算法结果** dict。

    算法结果须含 `status` 作为**业务细分码**：80 完成 / 2 超时 / 90 失败。
    `result_payload` 用它判成败并生成摘要，转成统一的 `{status: success|failed, message, ...}`
    形状（§4.3）——即平台看到的从来不是 80/2/90，而是 success/failed；细分码**不外传**。
    """
    raise NotImplementedError("替换为现有的算法提交逻辑")


# ── 通用工具函数（可从 ocr-service/ocr_core.py 整段照抄）─────────
def check_http_url(url: str) -> str | None:
    """校验回写地址的协议；返回错误文案，None 表示放行。

    只接受 http/https：`resultUrl` 由平台按 `PUBLIC_BASE_URL` 铸造后注入，服务侧无需
    （也不应）再维护一份 host 白名单——它要求"直链基址 + 每个服务各一份"三处写同一个
    主机名，IP 一变就漏（2026-09-28 起移除）。想自行加固的话，加白名单属**可选**。
    """
    try:
        u = urlparse(url)
    except Exception:
        return "错误：无效的 URL"
    if u.scheme not in ("http", "https"):
        return "错误：仅支持 http/https URL"
    return None


def make_job_id(now: float | None = None) -> str:
    """`hd_<毫秒时间戳>_<随机8位>`：时间戳便于人眼排序，随机后缀防同毫秒碰撞。"""
    stamp = int((now if now is not None else time.time()) * 1000)
    return f"{JOB_PREFIX}_{stamp}_{uuid.uuid4().hex[:8]}"


def result_filename(job_id: str) -> str:
    """回写正文的文件名（平台会再补 `{prefix}_` 前缀）。"""
    return f"{job_id}{RESULT_SUFFIX}"


def result_payload(algorithm_result: dict) -> dict:
    """算法结果 → **统一结果形状**（§4.3）。

    - `status` 只有 `success` / `failed`（平台与界面据此**统一**判成败）
    - 算法侧内部码（80 完成 / 2 超时 / 90 失败）**只用于本函数判成败与生成摘要，不写进返回值**
    - `message` 即界面标题用的那行摘要（**失败结论前置**）
    - 其余业务字段原样带上（平台不解析，供人和模型读）
    """
    business_code = algorithm_result.get("status")
    payload: dict = {
        "status": "success" if business_code == 80 else "failed",
        "message": summary_of(business_code, algorithm_result),
    }
    payload.update(
        {k: v for k, v in algorithm_result.items() if k not in ("status", "message")}
    )
    return payload


def summary_of(business_code: object, algorithm_result: dict) -> str:
    """业务细分码 → 一行摘要（≤200 字符）：成功说结果、失败说原因，**失败结论前置**。

    细分码只服务于本函数的文案分叉，**不写进结果 JSON**（§4.3）。
    """
    if business_code == 80:
        count = algorithm_result.get("orderCount")
        text = f"排产完成，{count} 条工单" if count is not None else "排产完成"
        return text[:SUMMARY_MAX_CHARS]
    if business_code == 2:
        return "失败 · 排产超时，本次提交已撤销，可调大 solvingTime 后重试"
    if business_code == 90:
        return "失败 · 排产失败"
    return "排产结束"


def with_filename(url: str, filename: str, summary: str | None = None) -> str:
    """追加 filename / summary，**保留原有 query**（u/d/exp/sig/sid/call_id/tool 一个不丢）。"""
    parts = urlsplit(url)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    query["filename"] = filename
    if summary:
        query["summary"] = summary
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def accepted_payload(job_id: str) -> str:
    """受理响应（立即返回给模型）。"""
    return json.dumps(
        {
            "job_id": job_id,
            "status": "accepted",
            "message": "已受理，正在后台求解；完成后结果会自动出现在后台记录与后续对话里，无需重复提交。",
        },
        ensure_ascii=False,
    )


def post_result(url: str, body: bytes) -> str | None:
    """POST 结果；200/202 视为成功，失败返回错误文案（不抛异常）。"""
    try:
        with httpx.Client(timeout=UPLOAD_TIMEOUT, follow_redirects=False) as client:
            r = client.post(
                url,
                content=body,
                headers={"content-type": "application/json; charset=utf-8"},
            )
            return None if r.status_code in (200, 202) else f"回写失败（HTTP {r.status_code}）"
    except httpx.HTTPError as e:
        return f"回写失败（{e.__class__.__name__}）"


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
```

---

## 6. 部署与配置

| # | 事项 | 取值 |
|---|---|---|
| 1 | 异步声明位置（唯一开关） | **只在服务的 `inputSchema.properties` 里声明 `resultUrl`**（见 §2.1）；平台侧**无需任何配置**——2026-10-17 起 `async_tools` 已移除，运行环境按 schema 自动判定 |
| 2 | 服务侧校验（MUST） | `resultUrl` 只接受 **http/https**（其余忽略并降级为同步）；注入的地址由平台保证是 `PUBLIC_BASE_URL` 下的直链，**有效期 12h** |
| 3 | 服务侧加固（可选） | 如你的服务想再加一道 host 白名单（`HD_URL_ALLOW_HOSTS`）属**可选**——地址已由平台**单点铸造**，不再要求逐个服务维护同值清单（2026-09-28 起） |
| 4 | 改过 `.env.local` 后 | **重建**容器：`docker compose up -d hd --force-recreate`（`restart` 不更新 env） |
| 5 | 平台侧保存后 | 无需重启后端 —— 配置物化后按指纹自动重建实例 |

---

## 附：全链路时序

```
模型 hd_scheduling_submit(uid, sid, input, resultUrl=<平台注入>)
  → 平台注入 resultUrl（覆盖模型填的任何值；HITL 确认窗里看不到它）
  → 服务：check_url 通过 → 返回受理 JSON（含 job_id）→ 模型复述给用户
  → 后台线程：submit_and_wait(…)（阻塞至算法回调，上限 solvingTime+60s）
             → 算法结果 → 统一形状（status=success|failed）→ 生成 summary
             → POST 回写（filename + summary + 统一结果 JSON）
  → 平台落盘（正文 .json + sidecar）→ 推 SSE 信号 → 铃铛"后台记录"出现新条目
  → 模型在后续对话中可 read_file 读取该产出的正文
```
