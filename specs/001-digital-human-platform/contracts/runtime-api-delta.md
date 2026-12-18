# 接口契约（运行环境侧改动）：runtime-api-delta

**特性**：`001-digital-human-platform` | **版本**：1.0 | **日期**：2026-09-15

本文件登记本特性对**既有运行环境**的全部改动，对应 `plan.md` § 对既有运行环境的改动（R1~R4）。按宪章「不追溯」与"不得借改动之机放大范围"，本特性对运行环境的改动**只做两件事**：内部把内置工具元数据收拢为单一来源，以及新增两个**只读**端点；**不改动任何既有端点的行为、响应结构与错误码**。

> **契约落点说明**：本特性新增的两个运行环境端点登记在**本文件**，而非 `contracts/backend-api.md`——因为**该文件并不存在**（`specs/` 下只有本特性目录，全仓库搜索命中 0）。该缺口已登记为 `plan.md` 待办 1。

> **⚠ 2026-11-18 起部分条款作废（`specs/025-remove-shared-space`）**：「共享空间」作为第三个文件空间已下线，本文以下位置**保留原文作为历史记录**，实际口径已变——
> - §1.4 工具表 `read_file` / `write_file` 的描述原文：空间枚举由"数据准备/共享空间/临时空间"变为"数据准备/临时空间"，只读范围由"数据准备与共享空间"变为"数据准备"；
> - §1.4.1 `read_skill` 的动机段中"用户三空间"的表述（历史背景，不是当值契约）；
> - 工具描述 JSON 示例里的 `"数据准备/共享空间/临时空间"`；
> - §…「可上传类型」段：共享空间已不存在，`SPACE_POLICIES` 只剩 `数据准备` 与 `临时空间` 两项；
> - §…「数据布局」表首行：迁移条目由三空间降为两空间，`共享空间` 不再被迁移与创建。
>
> 文件空间现为**两项**（数据准备 / 临时空间）；只读空间概念随之消失，`DELETE /api/files` 的 `403 FILE_READONLY` 已下线。

---

## §0 改动总览

| # | 改动 | 类型 | 影响既有行为 |
|---|---|---|---|
| R1 | 内置工具元数据收拢为**单一来源**（纯数据目录） | 内部重构 | 否 |
| R2 | 新增 `GET /api/builtin-tools`（只读） | 新增端点 | 否 |
| R3 | 场景读写位置＝数字人级（**已实现**，本特性仅消费） | 声明 | 已在既有特性中完成 |
| R4 | 新增 `GET /api/mcp-call-stats`（只读）+ MCP 工具调用计数点 | 新增端点 + 一处计数 | 否 |
| R5 | `gateway/nginx.conf`：新增 2 条 location，删除 3 段过时注释 | 配置 | 否 |
| R6 | `docker-compose.yml`：新增 2 个服务，清理 2 个过时 test profile | 编排 | 否 |
| R7 | 数字人配置**"变化即失效"**：取用池中实例前比对配置指纹 | 行为变更 | 否（端点契约不变，但**实例复用时机改变**） |
| R8 | MCP 工具调用**人工参数确认**（HITL）：`interaction_request` SSE 事件 + `POST /api/threads/{id}/interaction`，MCP 服务配置新增 `confirmation` 策略字段 | 新增事件/端点/配置字段 | 否（`confirmation` 缺省 `never`，存量行为零变化） |
| R9 | HITL 参数确认窗**算法规则选择**：MCP 服务配置新增 `rules_fields`（`{ 工具名: 字段名或对象路径 }`——2026-09-19 由 string 版 `rules_field` 升级、**2026-09-22 支持对象嵌套**），`interaction_request`/快照新增可选 `rules_field`（单次交互粒度投影），新增 `GET /api/files/rules`（只读） | 新增端点 + 配置字段 + 可选事件字段 | 否（`rules_fields` 缺省 `{}` 不启用，存量快照不写该键；历史 string 版存档读取收敛为 `{}`，存档里的**非法路径**读取时一并丢弃） |
| R10 | 新增内置工具 **`read_skill`**：补齐 SKILL 正文与 `references/` 附件的读取通道（此前只有 frontmatter 摘要进 System Prompt），内置工具目录由 5 项增至 6 项 | 新增工具 + 目录项 | 否（须在 `TOOL.json` 的 `enabled` 里显式声明；存量数字人不声明即零变化） |
| R11 | MCP **异步工具与后台产出**：工具的 `inputSchema` 声明 `resultUrl` 即视为异步（**2026-10-17 起不再有 `async_tools` 配置项**）；新增签名 `POST /api/files/put`（服务回写结果）、`GET /api/produced`（产出列表）、`GET /api/produced/events`（SSE 信号）；正文池组装时注入「后台计算结果」段 | 3 个端点 + 一处提示词段 | 否（未声明 `resultUrl` 的工具不注入、不落盘、不依赖新端点） |
| R12 | MCP **工具白名单**：服务配置新增 `allowed_tools`，创建时"先连上再勾选"（2026-10-03）；**2026-10-15 起可二次调整**（保存时缺省沿用、提供即全量替换且必须非空） | 新增配置字段 | 否（存量无该字段按"不限制"处理） |
| R13 | MCP **请求头**：配置新增 `headers`（存明文、响应只回掩码、部署物化后生效，2026-10-08） | 新增配置字段 + 物化 | 否（缺省不带请求头） |
| R14 | **物化契约版本化**：产物与只读端点响应新增 `schema_version`、SSE 事件新增 `v`（**2026-10-08 登记，未实施**） | 新增字段 | 否（无版本字段按 v0 解析） |
| R15 | **配置指纹与凭据硬化**：指纹改内容摘要（sha256）、物化文件权限 `0600`、签名密钥生产缺失即拒启动、清理判据不依赖 atime（**2026-10-08 登记，未实施**） | 行为变更 | 否（端点契约不变；指纹判据变严属**修正漏判**） |
| R16 | **跨服务可追溯标识**：`X-Trace-Id` 请求头 + SSE 事件字段 + 日志字段（**2026-10-08 登记，未实施**） | 新增可选字段/请求头 | 否（缺失不影响既有行为） |
| R17 | **下一步动作提示**（特性 `007-next-action-hints`）：SOUL.md frontmatter 新增 `next_action_hints` 开关；新增 `GET /api/threads/{id}/next-actions`（只读，会话级单快照） | 新增配置字段 + 新增端点 | 否（开关缺省**关闭**；轮末生成不落历史、不改详情接口） |
| R18 | **每轮注入当前时间**（2026-10-14）：`systemExtra` 新增 `【当前时间】` 段（`YYYY-MM-DD HH:mm:ss（周X，UTC±HH:MM）`，运行环境本地时区、**精确到秒**），位置在后台产出段之后、`guidance` 之前 | 一处提示词段 | 否（只增段、不改动端点/SSE/历史/气泡；唯一口径变化：因时间恒注入，`systemExtra` 不再可能是 `undefined`） |
| R19 | 新增内置工具 **`grep_skill`**：补齐 SKILL 内容的**检索**通道（`read_skill` 只解决"读得到"），内置工具目录由 6 项增至 7 项（2026-10-17） | 新增工具 + 目录项 | 否（须在 `TOOL.json` 的 `enabled` 里显式声明；存量数字人不声明即零变化） |
| R20 | **LLM 调用的有界重试与失败可诊断**（特性 `002-conversation-runtime` 增量，2026-10-15）：重试复用 `pi-ai`；`error` 对象新增三个可选诊断字段；新增流级错误码 | 新增可选字段 + 错误码 | 否（SSE 事件集合不变，旧前端忽略未知字段） |
| R22 | **显式技能**（2026-11-07）：`POST /api/threads/{id}/messages` 请求体新增**可选** `skill`（用户用输入区 `/技能名` 选中的技能名）；命中当前数字人 `skills/` 目录清单才接受（否则 `400 VALIDATION_FAILED`），命中后 System Prompt **只插入该技能**、本轮跳过意图聚焦，并随 `history.jsonl` 的 user 行落盘为可选 `skill`（`GET /api/threads/{id}` 回放） | 新增请求字段 + 历史可选字段 | 否（缺省不带 `skill`，存量行为零变化；旧前端忽略未知字段） |
| R21 | **MCP 预热与发送前就绪门**（2026-10-18）：新增 `POST /api/agents/current/mcp/warm`（幂等预热，返回与 `GET .../mcp` 同形快照）；建连新增有界超时 `MCP_CONNECT_TIMEOUT_MS`（10s）；发消息前有界等待建连落定 | 新增端点 + 新环境变量 + 时序变更 | 否（`GET .../mcp` 仍纯只读；稳态首字延迟零变化；超时降级继续） |
| R22 | **意图聚焦**（特性 `013-intent-focus`，2026-10-25）：SOUL.md frontmatter 新增 `intent_focus` 开关；`POST /api/threads/{id}/messages` 请求体新增 `skip_intent_focus`；线程目录新增 `intent-focus.jsonl`（只写、无运行期读取方）；主模型调用前新增一次有界判定（独立 Laya 服务，直连 HTTP） | 新增配置字段 + 请求字段 + 侧车文件 + 时序变更 | 否（开关缺省**关闭**；SSE 事件集合、会话详情、`next-actions` 端点、数字人详情、工具清单**零变更**） |
| R23 | **MCP 工具显示名**（2026-10-27）：MCP 服务配置新增 `tool_labels`（`{原始工具名: 人读名称}`）；部署物化进 `MCP.json`（非空才写、按白名单过滤孤儿键）；运行环境据此取 `AgentTool.label`（优先级：平台配置 > 服务端 `Tool.title` > `server: tool`），用于**意图聚焦命题**与平台工具清单展示 | 新增配置字段 + 物化键 + 展示名来源 | 否（缺省不写键：存量 `MCP.json` 字节不变、英文拼接行为零变化；工具调用名不变） |
| R24 | **MCP 工具入参 schema 的根标题**（2026-10-30，方案 A）：下发给模型 / HITL / 管理端工具清单的 `parameters`，根节点 `title`（SDK 生成的类名）改为 `x-title`，值取服务端 `Tool.title`（`@mcp.tool(title=...)`）；服务端未声明则**原样透传** | 数据形状变更（仅根节点键名） | 否（字段级 `title` 一字不动；未声明标题的工具 schema 逐字不变） |
| R25 | **聊天流首帧与心跳**（2026-11-06）：`POST /api/threads/{id}/messages` 建连即写注释帧 `: connected`，此后每 15s 写 `: ping`；响应头补 `x-accel-buffering: no`（详见 §24） | 连接层行为（新增注释帧 + 响应头） | 否（注释帧按 SSE 规范被客户端忽略；事件集合 / 载荷 / 终结语义零变更，前端零改动） |
| R26 | **意图聚焦一阶发散**（特性 `019-intent-focus-expansion`，2026-11-08）：SOUL.md frontmatter 新增 `intent_focus_depth`（0~2，仅开启且非 0 时写入）；聚焦提示升级为分行块（新增概念段与上游段）、长度上限按阶数分档 4000/5000/6000（2026-11-26 由 2000/3000/4000 上调，2026-11-20 曾由 1200/1600/2000 上调）；`tool_tips` 候选扩为「直接命中 + 下游发散」（wire 四字段不变） | 新增配置字段 + 提示格式/长度变更 + 候选来源扩展 | 否（阶数缺省 0 = 只聚焦本身，提示内容等于 016 口径；`tool_tips` 结构不变、前端零改动；判分调用数不变） |
| R27 | **本体行为权限闸门**（特性 `020-ontology-scope-guard`，2026-11-08）：工具执行前按「工具名 → 已部署本体行为 → `securities.yaml` 的 `action_name` / `scope`」判定；`scope` 含 `everyone` 放行、含 `disable` 拒绝（优先于 `everyone`）、否则按数字人归属用户名判定；新增 2 个工具失败错误码与 3 个结构化日志事件（详见 §25；2026-11-09 起 `disable` 并入未授权，且拒绝后本轮挂起、软收尾） | 行为变更（工具可能被拒绝执行，返回失败结果） | 否（无端点 / SSE 事件 / 持久化字段变更；非本体工具与"未部署本体"的数字人走原路径；前端零改动） |
| R28 | **本体行为规则闸门**（特性 `021-ontology-rule-gate`，2026-11-09）：本体行为执行前按 `ontology.yaml` 的 `rules`（`position: 前置`）做**确定性规则求值**（硬编码解析 `rule_design`，不经过 LLM）——所需函数未执行则暂停并反馈规则全文，求值 `false` 或规则不可用则拒绝并**中止整轮**（执行成功后的后置规则提示已于 2026-11-24 移除，见 R32）。新增 1 个工具失败错误码、1 个失败轮错误码（`ONTOLOGY_RULE_DENIED`）、`error` 对象新增可选 `details` / `reason`、6 个结构化日志事件（详见 §26） | 行为变更（工具可能被暂停 / 拒绝）+ `error` 载荷可选增量 | 否（无端点 / 无新增 SSE 事件类型；`details` 为可选字段，旧前端忽略；无规则的本体与非本体工具走原路径；前端仅新增一条错误码文案映射） |
| R29 | **聚焦提示改五元组路径**（特性 `019-intent-focus-expansion` 修订，2026-11-13）：`systemExtra` 里的聚焦提示不再有 `关联概念` / `上游概念` / `上游参考` 三段，改为 `直接命中` + `上游路径`；路径段一行一条五元组 `行为—概念—关系—概念—行为`（`[上游]` 表方向、`→`/`←` 表关系名读向，链尾无行为写 `（无可用行为）`）；长度上限与分档不变，截断改为整行丢弃；本体 `relations[].title` 参与展示（缺失回退 `name`） | 提示词形态变更（纯文本，等价替换一段） | 否（无端点 / SSE / 持久化字段变更；`tool_tips` 与前端零改动；阶数 0 时提示与改前一致） |
| R30 | **指代改写与术语替换开关**（特性 `027-intent-focus-query-rewrite`，2026-11-19）：SOUL.md frontmatter 新增 `input_rewrite` / `term_normalize`（均缺省关闭、均与 `intent_focus` 逻辑与、仅两者皆真时写键）；意图聚焦前新增一次单条 `noul` 指代判断，命中则用本轮模型改写输入（≤100 字、无工具、不落历史），**改写结果只用于聚焦评分**；`intent-focus.jsonl` 追加 7 个字段；`POST /api/term-normalize` 闸门由"意图聚焦"改为"意图聚焦 + 术语替换"（详见 §21.7） | 新增配置字段 + 时序变更 + 侧车字段 + 既有端点闸门收紧 | 否（两开关缺省关闭：不判定、不改写、术语替换保持 018 行为的前提是显式开启；SSE 事件集合 / 会话详情 / 消息接口字段 / 工具清单零变更；`frontend` 零改动） |
| R31 | **聚焦提示改「技能块 + 三节」**（特性 `016` 修订，2026-11-24）：`systemExtra` 里的聚焦提示首行改为边界声明 `［聚焦参考］以下为背景知识，不是工具清单；工具调用仍以工具清单为准。`；每个入选技能一块 `技能 {name} → 本体 {name}（ontology_id=…）`，块内三段 `关键行为` / `关键函数` / `图路径（上游 N 跳…）`；取数行为并入 `关键行为`，函数用 `@概念 → 取数行为名` 引用；图路径一行一跳、`→/←` 只表本体边方向（取代 `[上游]` + 读向双箭头与 `〔中文名(name)〕` 概念括号） | 提示词形态变更（纯文本，等价替换一段） | 否（无端点 / SSE / 持久化字段 / `tool_tips` 变更；判分与阈值不变；前端零改动） |
| R32 | **后置规则移除**（特性 `021-ontology-rule-gate` 修订，2026-11-24）：本体行为执行**成功后不再追加任何文本**、也不再因后置规则挂起本轮；`RuleGatePort` 去掉 `postHint`，`rule_gate.blocked` 的 `phase` 恒为 `pre`，`rule_gate.posted` 事件不再产生；`position: 后置` 的规则加载时**静默跳过、不告警**（对应行为仍识别为行为，不降级为函数）。前置闸门（暂停 / 拒绝 / 未注册阻断）行为不变 | 行为变更（少一段追加文本 + 少一种挂起来源） | 否（无端点 / SSE / 持久化字段 / 错误码变更；工具结果结构不变，仅不再追加后置文本；前端零改动） |
| R33 | **MCP 服务能力视图**（特性 `037-mcp-capability-dialog`，2026-12-18）：`GET /api/agents/{name}` 与 `GET /api/agents/current/mcp`（含 `warm` / SSE `mcp-status`）的 `mcp_servers[]` 由 `{ name, transport }` / `{ name, transport, status }` 扩展为能力视图 `{ name, transport, display_name, description, tool_count, tools[] }`（快照项另带 `status`）；`MCP.json` 新增可选 `display_name`（中文名）与 `description`（中文介绍，非空才物化）；新增只读缓存窥视 `cachedTools`（能力投影不触发 `tools/list`）；工具清单首次进入缓存时补发一次快照推送（详见 §27） | 响应字段增量 + `MCP.json` 可选键 + 推送时机（首次发现补推） | 否（新增字段均为可选增量：旧前端忽略；旧 `MCP.json` 缺键回退空串；旧运行环境忽略未知键；查询路径仍零 RPC / 零副作用；`tool_count` 口径与安全字段白名单见 §27） |

> **R12 / R13 / R14~R16 的登记说明**：R12 / R13 此前未列入本表，本次补登（内容以 §11 / §12 为准）。R14~R16 来自 2026-10-08 的[架构复盘](../../../docs/architecture/review-2026-10-08.md)，**已登记但尚未实施**，对应 `FR-067`~`FR-072` 与 `SC-025`~`SC-029`。

**对既有前端（对话工作台）的影响：无。** R2/R4 的消费方是 `admin-backend`（服务端到服务端），既有 `frontend` 不调用它们，故其 `src/api/types.ts` 与 `src/utils/error-message.ts` **无需改动**。

---

## §1 R1 — 内置工具目录收拢为单一来源

### 1.1 问题（`FR-011`、`FR-012` 的现状缺口）

当前工具元数据**散落在两处且无一致性机制**：

| 位置 | 内容 | 问题 |
|---|---|---|
| `agent-backend/src/infra/builtin-tools.ts` | 每个工具的 `name` / `label` / `description` / `parameters`，**内联在 `if (on('xxx'))` 分支内** | 工具清单是**隐式**的（靠分支存在与否表达），**无可枚举目录**；说明为运行期字符串拼接，**模板不可读** |
| `agent-backend/src/domain/agent-instance.ts` | `BUILTIN_TOOL_NAMES` | 与上者**重复**，新增工具时易漏改 |

### 1.2 目标结构

新增 `agent-backend/src/domain/builtin-tool-catalog.ts`，导出**纯数据目录**（无副作用、可单测）：

```ts
export interface BuiltinToolCatalogEntry {
  name: string;
  label: string;
  /** 含占位符的用途说明模板（FR-012） */
  description_template: string;
  /** JSON Schema 形态的入参说明 */
  parameters: Record<string, unknown>;
  /** 是否具备写能力（FR-011） */
  writable: boolean;
}

export const BUILTIN_TOOL_CATALOG: readonly BuiltinToolCatalogEntry[];
export function listBuiltinTools(): BuiltinToolCatalogEntry[];
export function findBuiltinTool(name: string): BuiltinToolCatalogEntry | undefined;
/** 渲染模板中的占位符（供 buildBuiltinTools 复用） */
export function renderTemplate(template: string, values: Partial<TemplateValues>): string;
```

`builtin-tools.ts` 改为**消费**该目录（保留现有 `AgentTool` 装配与异常翻译行为不变），`agent-instance.ts` 的 `BUILTIN_TOOL_NAMES` 改为从目录派生，从而**消除重复**。

### 1.3 占位符约定（`FR-012`）

| 占位符 | 含义 | 现有运行期取值 |
|---|---|---|
| `{可用目录}` | 当前数字人可见目录清单（`、` 分隔） | `dirsText` |
| `{示例路径}` | 可用目录首项构造的示例路径 | `examplePath` |
| `{会话标识}` | 当前 run 的 thread_id | `threadId` |
| `{临时空间}` | 临时空间显示名 | 字面量 `临时空间` |

### 1.4 目录内容（2026-10-17 起共 7 项；**前 5 项**行为 MUST 与现状等价）

| `name` | `label` | `writable` | `description_template` |
|---|---|---|---|
| `read_file` | 读取文件 | `false` | 读取用户空间（数据准备/共享空间/临时空间）下的文件内容。支持 .csv/.xlsx/.xls/.txt/.json/.pdf/.md/.log/.html；xlsx/xls 自动转 CSV，pdf 提取文本层，html 按原文读取（不渲染、不执行脚本）。大文件返回截断内容，可用 offset 继续分段读取。参数 path 为相对空间的路径，如 "{示例路径}"。 |
| `write_file` | 写入临时文件 | **`true`** | 把内容写入临时空间，文件名必须以 "{会话标识}_" 开头；**扩展名决定落盘格式**：.txt/.md/.html/.csv 按 UTF-8 文本原样写入（.csv 需引号配对）；.json 必须是完整合法的 JSON；.xlsx 用 CSV 行数据，可用 "# Sheet: 名称" 行分出多个工作表；.pdf 用受限 Markdown（# 标题、- 列表、\| a \| b \| 表格、空行分段）；其他扩展名一律按文本写入，但界面只能下载、不能内联查看。数据准备与共享空间为只读，写入会被拒绝。.html 在沙箱中预览，页面脚本不会执行。成功后返回 filePath（临时空间/{filename}），系统会在回答下方自动生成可点入口；不要在正文里重复路径或拼链接。**结果形状**：成功为 JSON `{message, filePath, filePathName, bytes, mode}`（`filePath` 是空间相对路径，运行时抽成 `view_links[].kind:'file'`；`bytes` 是**落盘字节数**、`mode` 是命中的输出模式，均于 2026-11-16 增补）；失败/越权仍为纯文本。**失败码**：`CONTENT_FORMAT_MISMATCH` / `FILE_TOO_LARGE` / `FILE_ACCESS_DENIED`（`FORMAT_NOT_IMPLEMENTED` 随着 `.xlsx`/`.pdf` 编码器落地已删除；见 `specs/022-write-file-format-routing/spec.md`）。 |
| `list_dir` | 列目录 | `false` | 列出指定目录的文件（名称/大小/更新时间）。目录限：{可用目录}。 |
| `grep_file` | 检索文件内容 | `false` | 在文本类文件（.csv/.txt/.json/.md/.log/.html）中按正则检索关键词；xlsx/xls/pdf 会被跳过（请改用 read_file）。可指定目录，缺省检索全部开放目录。 |
| `calculator` | 计算器 | `false` | 计算数学表达式。支持 + - * / % ^、括号、sqrt/abs/round/floor/ceil/min/max/pow 函数与常量 pi/e。 |
| `read_skill` | 读取技能文件 | `false` | 读取本数字人所配置技能内的文件：path 省略时读该技能的 SKILL.md（技能入口说明），也可读 references/ 等其他文档（如 "references/算法详解.md"）；path 为目录时返回该目录下的文件清单。技能名取自系统提示中的「技能」小节。仅文本文件；内容过大时返回截断片段，可用 offset 继续读。 |
| `grep_skill` | 检索技能内容 | `false` | 在本数字人所配置技能的文件（SKILL.md 与 references/ 等）中按正则检索关键词，返回「技能名/文件路径:行号: 内容」，路径可直接回填给 read_skill；省略 skill 则检索全部技能。技能名取自系统提示中的「技能」小节。xlsx/pdf 等二进制会被跳过（请改用 read_skill）。 |

**不变式（MUST 由单测守住）**：`renderTemplate` 用现状的运行期取值渲染后，**前 5 项**的结果 MUST 与改造前 `buildBuiltinTools` 产出的 `description` **逐字相等**。这是本重构的安全性保证——改造**只改变元数据的组织方式，不改变任何对模型可见的文本**；`read_skill`（2026-09-23）与 `grep_skill`（2026-10-17）均为新增项，不在此不变式内（其 golden 文本单独断言）。

> **2026-11-16 例外记录**：`write_file` 的说明文本**有意变更**（按扩展名路由输出格式，见 `specs/022-write-file-format-routing/spec.md` 的 `FR-001`~`FR-007`）。因此 `builtin-tool-catalog.spec.ts` 中该项的逐字断言已同步改为新口径；其余四项仍守原不变式。此变更属需求驱动，不是元数据重组的副作用。

**2026-10-21 的显式例外**：`write_file` 的说明按新口径改写（结构化返回 + 自动入口 + 不要转抄路径），**不再**与改造前逐字相等；它是"产出文件"的工具，说明必须与新结果形状一致。其余 4 项的逐字不变式**继续有效**。

#### 1.4.1 `read_skill`（2026-09-23 新增）

**为什么加**：SKILL 此前**只把 frontmatter 的 `name`/`description` 注入 System Prompt**——正文与 `references/` 附件**没有任何读取通道**：内置文件的沙箱 `FileAccess` 只覆盖用户三空间（`users/{uid}/user-data/{数据准备|共享空间|临时空间}`），而技能物化在 `users/{uid}/agents/{agent}/skills/**`，是**另一个子树**，`read_file` 一律被拒（`目录不在白名单: skills`）。结果是配了 SKILL 的数字人只知道"我有这个技能"，拿不到怎么做的正文。

**落点与安全口径**：领域实现 `agent-backend/src/domain/tools/read-skill.ts`（**只读**，不经 `FileAccess`，自带一套校验）：

- 技能名限定为**单个目录名**（拒分隔符、`..`、控制字符），且必须真实存在于**本数字人**的技能根下；
- 技能内相对路径：拒绝绝对路径与盘符、`..` 穿越、控制字符；`\` 按分隔符归一；缺省/空串为 `SKILL.md`；
- 解析后的绝对路径 MUST 落在该技能目录内（`path.relative` 前缀校验）+ realpath 校验（防符号链接逃逸）；
- 只读**真实存在的普通文件**；`path` 为目录时返回其文件清单（**路径一律相对技能根**，便于模型直接回填给 `path`）；符号链接一律拒绝；
- **预期内的用法问题**（技能/文件不存在、二进制）以**可读文本**返回（含可用技能/文件清单，不静默留白）；
- **越权**（非法技能名、路径越界、符号链接、非普通文件）上抛 `SkillAccessError` → 向模型返回拒绝文案，并记 `file.access.denied`（`alert: true`）——与文件越权同一审计口径。
- 沙箱根由 `agent-factory` 在**每次 run 装配工具时**注入（`users/{uid}/agents/{agent}/skills`），故**天然隔离到当前数字人**，读不到别的数字人或别的用户的技能。

**启用方式**：与其他内置工具一致，MUST 在 `TOOL.json` 的 `enabled` 里显式声明（`FR-023` 白名单）。**存量数字人**若要用，需在管理平台勾选「读取技能文件」并**重新部署**后生效——这是刻意的：技能读取与"配置了哪些技能"一样，属显式配置，MUST NOT 隐式开启。

**2026-11-07 补充：技能小节末尾的按需读取引导**。System Prompt 的技能小节（`## 技能：{name}` + description）之后追加固定文本，条件是**该数字人确有技能**（`skills.length > 0`）；无技能时不追加，System Prompt 与改造前**逐字一致**（`tests/unit/agent-instance.spec.ts` 的黄金断言守住，该处**刻意硬编码**文案，改文案必须同步）。两条路径各一句：

- **默认路径**（全部技能索引之后）：「如果需求与上述技能相关，请调用【read_skill】读取技能正文，或用【grep_skill】检索关键词定位，再回到【read_skill】进行精读。」
- **显式技能路径**（仅该技能之后）：「请先利用【read_skill】读取技能正文，或用【grep_skill】检索关键词定位，基于该技能内容进行任务分析和决策。」

**不按 `TOOL.json` 的 `enabled` 裁剪**：`read_skill` / `grep_skill` 视为常驻（2026-11-07 口径），引导不会指向不存在的工具。措辞刻意区分两条通道的**输出形态**——`read_skill` 返回正文（整读），`grep_skill` 只返回命中行（定位）；若并列成"读取正文 或 检索"，模型可能 grep 到几行就当作读完技能，漏掉 SKILL.md 的适用范围与前置条件。该引导只改提示文本，不改变技能加载、工具挂载与 `read_skill` 的白名单口径。

#### 1.4.2 `grep_skill`（2026-10-17 新增）

**为什么加**：`read_skill` 只解决"读得到"。技能正文与 `references/` 一旦多起来，"在技能里找一句话"仍只能逐个文件读——而用户数据的同类需求早有 `grep_file`，技能侧却没有对应通道（`grep_file` 的白名单是用户三空间，技能在另一个子树）。缺口的后果是**技能写了等于没写**：模型读不完，就退回凭 frontmatter 摘要猜测。

**落点与安全口径**：领域实现 `agent-backend/src/domain/tools/grep-skill.ts`（**只读**，不经 `FileAccess`），与 `read_skill` **共用** `agent-backend/src/domain/tools/skill-access.ts` 的校验——安全判据只有一份，避免两条通道的漂移：

- 技能名：缺省检索**本数字人的全部技能**；提供时必须是**单个目录名**且真实存在（否则给可读提示 + 可用技能清单）；
- 遍历只从技能根向下；**符号链接一律不跟进**（计数并在结果尾部注明）；
- 只读普通文件；二进制（字节 0 判定）跳过并计数，不把乱码塞进上下文；
- 越界/非法技能名上抛 `SkillAccessError` → 拒绝文案 + `file.access.denied`（`alert: true`），与 `read_skill` 同一审计口径；
- **预期内的用法问题**（空检索式、非法正则、技能不存在、技能根为空）返回**可读文本**，不上抛、不记 alert——那是"模型用错了"，不是"有人在越权"。

**有界且必须可见**（原则九）：单次最多返回 100 条匹配、最多扫描 500 个文件、单文件超过 2MB 跳过；任一上限触顶都在结果里写明（"仅显示前 100 条"等），MUST NOT 静默截断——静默会让模型得出"技能里没有"的错误结论。

**与 `read_skill` 的分工**：`read_skill` 读**指定文件**（含目录清单、截断续读），`grep_skill` 在**一批文件**里定位。命中行格式为 `技能名/相对路径:行号: 内容`，其中的技能名与路径**可直接回填** `read_skill(skill, path)`——两步配合即"先定位、再精读"。

**启用方式**：与其他内置工具一致，MUST 在 `TOOL.json` 的 `enabled` 里显式声明（`FR-023` 白名单）。**存量数字人**若要用，需在管理平台勾选「检索技能内容」并**重新部署**后生效。

### 1.5 入参说明

`parameters` 沿用现状的 JSON Schema 字面量（含 `required` 与 `description`），不做语义改动。注意现状中 `parameters` 带 `as never` 断言（因 `AgentTool` 的类型未暴露该字段）——迁入纯数据目录后可去除该断言，属**类型层改善**，不影响运行期行为。

---

## §2 R2 — 新增 `GET /api/builtin-tools`

**用途**：向管理平台提供**可枚举的内置工具目录**（`FR-011` 的唯一来源）。

**归属**：`agent-backend/src/routes/`，与既有路由同构注册（`registerBuiltinToolRoutes(app, ctx)`），前缀沿用 `/api`。

**请求**：无参数（工具数固定为 7，无需分页；响应仍带 `total` 以保持形态一致）。

**响应 200**

```json
{
  "items": [
    {
      "name": "read_file",
      "label": "读取文件",
      "description_template": "读取用户空间（数据准备/共享空间/临时空间）下的文件内容。…如 \"{示例路径}\"。",
      "parameters": { "type": "object", "required": ["path"], "properties": { "path": { "type": "string", "description": "相对路径，如 \"{示例路径}\"" }, "offset": { "type": "number" }, "limit": { "type": "number" } } },
      "writable": false
    }
  ],
  "total": 7
}
```

**关键约束**：
- **只读端点**，无副作用，无请求体，无鉴权（沿用运行环境既有口径）。
- `description_template` MUST 保持**占位符形态**，MUST NOT 替换为任何具体用户/会话取值（`FR-012`、`SC-014`）。
- 目录 MUST NOT 由调用方（平台）硬编码；运行环境新增或下线工具后，本端点 MUST 自动反映（`FR-011`、`SC-013`）。

**错误码**：`INTERNAL_ERROR`（500，兜底）。

---

## §3 R3 — 场景读写位置（已实现，仅声明）

**现状**：场景（`scenario.json`）已由用户级改为**数字人级**，落在 `users/{uid}/agents/{agent}/scenario.json`。读取口径：`agent-backend/src/domain/dirs.ts` 的 `scenarioPath(root, userId, agentName)` / `loadScenario` / `parseSpaceDir`。

**对既有接口的影响**（已在既有特性中完成，本特性**不再改动**，仅作为平台物化目标的依据）：

| 既有接口 | 行为变化 |
|---|---|
| `/api/files/*`（`upload`/`list`/`download`/`preview`/`DELETE`/`workspace`） | 目录合法性改为按**当前选中数字人**的场景清单判定；未选中数字人时 `409 AGENT_NOT_SELECTED` |
| `POST /api/files/upload` | 数据准备目录带字段约束时，暂存后落盘前校验上传表（`400 FILE_SCHEMA_INVALID` + `details[]` 逐条问题，失败不落盘），详见 §3.1；单文件上限 **5MB**（413 `FILE_TOO_LARGE`，与平台 SKILL ZIP 导入同一全局约束） |
| `GET /api/files/workspace` | **空间对象**：`upload_extensions`（该空间允许上传的扩展名，**本次起正式登记**——实现早已存在，属既往契约缺口）；**目录项（dirs）**：`fields`（字段约束，无约束为 `[]`）与 **`upload_extensions`（2026-10-13 新增，**目录级**）**：供前端上传入口做**只读提示**与文件选择器类型过滤；权威校验在上传路由，前端 MUST NOT 自行判定；**`predefined`（2026-10-29，014 新增，必填布尔）**：`true` 仅表示平台预定义二级目录（当前仅「算法规则」），共享/临时空间与管理员自定义目录恒为 `false`——供前端区分"参与空数据引导判定的目录"，前端 MUST NOT 硬编码目录名（详见 `specs/014-chat-onboarding-hint/contracts/workspace-dir-predefined.md`）；**2026-11-17**：预定义目录可被平台屏蔽，屏蔽后该目录**不进入 `dirs`**（`data_prep_dirs` 为可见范围的唯一权威，可全部屏蔽），本字段只表示"预定义且已启用"，取值与结构不变 |
| `POST /api/threads/:id/messages` 的 `attachments` 校验 | 同一引用在不同数字人下可能合法/非法，按**本轮数字人**判定 |
| `SCENARIO_NOT_CONFIGURED`（503） | 错误码不变，message 改为指名数字人 |

**平台侧的对应约束**：部署 MUST 把 `scenario.json` 写入**该数字人目录内**（`FR-026`），MUST NOT 依赖任何用户级共享配置文件（`data-model.md` §8）。

### 3.1 `scenario.json` 扩展：目录字段约束 + 目录级可上传类型（字段约束 2026-09-17 新增；可上传类型 2026-10-13 新增）

**用途**：声明"数据准备某二级目录的上传表**必须有哪些表头、各是什么类型**"，以及"该目录**允许上传哪些文件类型**"。**校验已实现**：运行环境（`agent-backend`）是**唯一权威**——上传路由在暂存后、落盘前校验，前端不做同款校验（避免双实现漂移），仅经 `workspace` 接口下发的 `fields` 与目录级 `upload_extensions` 在上传入口做**只读提示与类型过滤**。

```jsonc
{
  "scenario": "生产计划",
  "data_prep_dirs": ["生产计划"],
  "data_prep_fields": {
    "生产计划": [{ "name": "产线编号", "type": "string", "required": true }]
  },
  "data_prep_uploads": {
    "生产计划": [".csv", ".xlsx", ".txt"]
  }
}
```

**目录级可上传类型（`data_prep_uploads`，2026-10-13 新增；2026-10-14 候选增 `.xls`；2026-10-20 候选增 `.html`）**：值为**非空**扩展名数组，项 ∈ `.xlsx` / `.xls` / `.csv` / `.txt` / `.pdf` / `.json` / `.html` / `.zip` / `.jpg` / `.png` / `.jpeg`；键 MUST 在 `data_prep_dirs` 内，只出现被配置的目录（缺失 ≡ 平台默认 `.csv` + `.xlsx`）。运行环境解析口径见 `parseScenarioUploads`：整体非对象 / 孤儿键 / 值非数组或空数组 / 项非法（非字符串、空串、不在候选枚举内）⇒ **逐项丢弃 + 告警**，该目录回落平台默认；上传校验与 `workspace` 下发共用 `uploadExtensionsOf` 作为**该目录可上传类型的唯一来源**。

**运行环境读取口径**（`agent-backend/src/domain/dirs.ts` 的 `parseScenarioFields`）：运行环境是**消费方**，非法内容一律**丢弃并告警**，MUST NOT 因此让整个场景不可用。丢弃判据：整体非对象 / 某目录值非数组 / 项非对象 / 字段名非法（空、含分隔符或 `..`、超 64 字符）/ 类型不在枚举内 / `required` 非布尔 / 同目录内重名（留首个）/ 目录不在**有效目录清单**内（孤儿约束）。空清单的目录**不写入结果**——`data_prep_fields` 缺失或某目录无键 = **该目录无约束**；本字段是后加的，历史 `scenario.json` 自然按"无约束"处理（零迁移）。

**字段取值类型**：`string` / `integer` / `number` / `boolean` / `object` / `array`（JSON Schema 基本类型子集；与平台设计态、管理界面**同一枚举**，三处 MUST 同步）。

**可上传类型**：数据准备的**每个二级目录**可有各自的允许类型（由数字人配置 `scenario.data_prep_uploads` 下发，缺省为 `.csv` / `.xlsx`）；共享空间与临时空间仍取 `SPACE_POLICIES`（与改造前一致）。

> **2026-11-18 起作废（`specs/025-remove-shared-space`）**：共享空间下线，`SPACE_POLICIES` 只剩 `数据准备`（`.csv`/`.xlsx`）与 `临时空间`（文档 + 图片）。原"共享空间与临时空间仍取 `SPACE_POLICIES`"中共享空间部分不再适用。

**内联预览（2026-10-20 补登 `.html`）**：`GET /api/files/preview` 的 Content-Type 映射新增 `.html` → `text/html; charset=utf-8`（`inline`），前端在右侧面板以 `<iframe>` 呈现，形态与 `.pdf` 一致。**安全约束（MUST）**：`.html` 是用户上传的可执行内容，预览响应 MUST 带 `Content-Security-Policy: sandbox` 与 `X-Content-Type-Options: nosniff`（脚本不执行、不共享平台源），前端 iframe MUST 加 `sandbox=""`；签名直链 `GET /api/files/raw` 对 `.html` 同样处理。因为无法内联的复杂页面会白屏，`.html` 预览失败（404 / 413）仍按错误态给下载入口。

**表格预览（2026-11-17 修订，取代 2026-11-16 的「转 CSV 文本」口径）**：`GET /api/files/preview` 对 `.xlsx` 返回**结构化 JSON**（`content-type: application/json; charset=utf-8`，`inline`），响应体：

```
{ "sheets": [ { "name": string, "rows": string[][], "numericCols": number[], "merges": [{ "r", "c", "rowSpan", "colSpan" }], "truncated": boolean } ] }
```

- `rows` 是**显示文本**（按原簿的数字/日期格式渲染，如 `1,200.00`、`11/1/26`），空缺为 `''`；服务端读文件时 MUST 带 `cellNF: true`，否则日期会退化成序列号；
- `numericCols` 是需要右对齐的列下标，**表头行（第 0 行）不参与统计**（否则「一行表头 + 一两行数据」的小表判不出数字列）；
- 单 sheet 超过 `SHEET_MAX_ROWS`（1000 行）/ `SHEET_MAX_COLS`（100 列）时截断并置 `truncated: true`；解析失败仍为 `400 VALIDATION_FAILED`；
- 前端 MUST 直接渲染，**MUST NOT** 引入 xlsx / CSV 解析库；渲染侧另有更小的 DOM 上限（400 行 / 60 列）并提示下载；
- **模型侧口径不变**：`read_file` 仍读 `xlsxToText` 的 CSV 文本（多 sheet 带 `### Sheet: 名称` 分段），两条通路共用同一个 SheetJS。

**字段约束适用范围**：**仅对 `.csv` 与 `.xlsx` 生效**；其他类型（含经白名单允许的 `.txt` / `.pdf` / `.json` / `.zip` / 图片）与**未声明字段约束的目录**一律**跳过表结构校验**——避免用"缺少必填表头"去描述一个本没有表头的文件。判定落点为 `agent-backend/src/domain/field-check.ts` 的 `supportsFieldCheck(ext)`（唯一判据）。

**类型判定规则**：字段值取自**上传表的表头**，而单元格内容在判定时是**文本**：

| 类型 | 判定规则 |
|---|---|
| `string` | 无需解析，表头存在即可 |
| `integer` | 整数字面量（可带正负号，不含小数点与指数） |
| `number` | 数字字面量（允许小数与指数） |
| `boolean` | 仅 JSON 字面量 `true` / `false`（**不**接受 `TRUE` / `1` / `是` 等宽松写法） |
| `object` | 可 `JSON.parse` 且顶层为对象（**第一版不做嵌套校验**） |
| `array` | 可 `JSON.parse` 且顶层为数组（**第一版不做元素校验**） |

`required: true` = 表头 MUST 存在；`false` = 表头可缺，**出现则类型仍须匹配**。判定规则的唯一实现在 `agent-backend/src/domain/field-check.ts`（判据以本表为准）；平台侧（admin-backend / admin-frontend）**只生成配置、不做取值判定**。

**校验执行口径**（`agent-backend/src/domain/field-check.ts`，上传路由 `POST /api/files/upload` 在暂存后、落盘前调用；触发条件为 **数据准备空间 && 有二级目录 && `supportsFieldCheck(ext)` && 该目录有字段约束**，共享/临时空间、非表格类型与无约束目录一律不触发）：

- **解析**：`.csv` 按逗号分隔（支持 `"` 引用与 `""` 转义、`\r\n` / `\n`），编码 UTF-8（去 BOM）优先，出现替换字符回退 **GBK**（中文 Excel 导出常见编码）；`.xlsx` 复用既有 `xlsx` 依赖，仅**第一个 sheet**，单元格取**显示文本**（`raw: false`，日期等按格式串判定），前置 **ZIP 魔数**（`PK\x03\x04`）校验（SheetJS 对非 zip 输入不抛错，需确定性拦截损坏文件）。
- **取值判定**：全量数据行逐行判定；**空单元格跳过**（`required` 语义是表头必含，不做行级必填）；全空行丢弃，**行号按"表头为第 1 行"的非空数据行顺序计**；重复表头取首个匹配列；超长取值（>32 字符）截断展示。
- **失败响应**：`400` + 错误码 **`FILE_SCHEMA_INVALID`**，响应体 `error.details` 为**逐条中文问题清单**（缺必填表头一次性列全；逐行指出"第 N 行「字段」取值 … 类型不符（期望…）"；超过 `MAX_ISSUES = 30` 条截断为"…等 N 处"）；失败文件**不落盘**（暂存清理）。
- **前端展示**（`frontend`）：`ApiError.details` 透传至 `ErrorInfo`；`FILE_SCHEMA_INVALID` 是 D13（不直接展示后端 message）的**唯一例外**——问题清单按文件动态生成，按码分派无法承载，`toUserMessage` 直接换行拼接 `details` 展示；上传入口（`UploadMenu`）按 `workspace` 接口 dirs 的 `fields` 做只读提示（`表头须含：A、B；可选：C(integer)`），MUST NOT 自行判定。

**既有校验不受削弱**：`.csv` / `.xlsx` 的表头与取值类型判定（上表）逐字不变（2026-10-13 登记）。

---

## §4 R4 — 新增 `GET /api/mcp-call-stats` 与计数点

### 4.1 问题（`FR-049`、`FR-050`）

平台需按服务统计 MCP 的调用次数、成功/失败次数与最近调用时间，且 MUST **在数字人实际调用后自动更新**。运行环境是**唯一确切知道工具调用发生的地方**；日志解析不可靠（各 MCP 服务日志格式自定，"HTTP 请求数"≠"工具调用次数"）——见 `research.md` D6。

（2026-09-23 追加）平台统计表要求**一行 = 一个「用户 × 服务 × 工具」组合**，并列出四个时间窗——见 §4.3 的 `groups`。按服务、按用户等更粗视角一律由它折叠得出，不再并列返回第二套明细。

### 4.2 计数点

在 MCP 工具适配层（工具调用完成处）**每次调用落一行事件明细** `mcp_call_events`，各维度统计均由该表聚合。2026-09-23 起**只有这一张表**：原按服务名的独立累计表 `mcp_call_stats` 已删除（明细本就只保留一年，不存在"全历史累计"需求；一张停写后冻结在切换时刻的表比删掉更容易被误读）。

口径为 **MCP 工具调用次数**：一次 `tools/call` 记一行；**调用未发出**（如 `file_args` 沙箱校验失败）不记。逐列记录：

| 列 | 来源与口径 |
|---|---|
| `service_name` | MCP 服务名（适配器里的 `serverName`） |
| `tool_name` | **MCP 服务自己的工具名**（如 `ocr` 下的 `ocr_image`），不含暴露给模型的 `{server}__` 前缀（2026-09-23：粒度由服务下钻到工具） |
| `ok` | 调用成功/失败（失败含"服务不可用"） |
| `called_at` | 调用时刻（ISO8601） |
| `user_id` | 调用发起用户，取自强制穿透的运行上下文 `uid`（七次调整已保证运行环境侧必可得），供按用户明细聚合（十四次调整，2026-09-16） |
| `thread_id` | 当前会话 id，取自同一上下文的 `sid`（2026-09-23：把事件接回具体对话） |
| `duration_ms` | **含 `McpManager` 内部一次重试**的用户感知耗时，MUST NOT 当作单次尝试耗时（2026-09-23） |
| `error_kind` | 仅失败有值：`unavailable` / `protocol` / `transport`；MUST NOT 存错误原文（长度与脱敏不可控，细节看运行日志），判定复用 `McpManager` 既有的连接级判据（2026-09-23） |

计数持久化到既有 `UsageDb`（`better-sqlite3`）——**不引入新依赖、不新增数据库引擎**（原则六）。新增列对旧库**打开即自愈**（`PRAGMA table_info` 判定后 `ALTER TABLE ADD COLUMN`；建在这些列上的索引 MUST 在补列**之后**创建）；老行的新列为 `null`，界面按"未归属·升级前记录"呈现（不静默留白）。

### 4.3 端点

**`GET /api/mcp-call-stats`**

**请求**：无参数。

**响应 200**

```json
{
  "stats_available": true,
  "items": [
    {
      "name": "ocr",
      "calls_total": 42,
      "calls_ok": 40,
      "calls_failed": 2,
      "last_called_at": "2026-09-23T06:12:33.000Z"
    }
  ],
  "groups": [
    {
      "service": "ocr",
      "tool_name": "ocr_image",
      "user_id": "admin",
      "calls_total": 30,
      "calls_ok": 29,
      "calls_failed": 1,
      "last_called_at": "2026-09-23T06:12:33.000Z",
      "windows": {
        "h24":  { "ok": 3,  "failed": 1, "total": 4 },
        "d7":   { "ok": 12, "failed": 2, "total": 14 },
        "d30":  { "ok": 20, "failed": 2, "total": 22 },
        "d365": { "ok": 29, "failed": 1, "total": 30 }
      }
    },
    {
      "service": "ocr",
      "tool_name": "ocr_pdf",
      "user_id": null,
      "calls_total": 12,
      "calls_ok": 11,
      "calls_failed": 1,
      "last_called_at": "2026-09-22T09:00:00.000Z",
      "windows": {
        "h24":  { "ok": 0,  "failed": 0, "total": 0 },
        "d7":   { "ok": 1,  "failed": 0, "total": 1 },
        "d30":  { "ok": 11, "failed": 1, "total": 12 },
        "d365": { "ok": 11, "failed": 1, "total": 12 }
      }
    }
  ]
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `stats_available` | boolean | 统计存储是否可读；为 `false` 时 `items` 与 `groups` 均为空数组 |
| `items[]` | array | **服务级汇总**（供平台**卡片**展示"最近一年调用次数"）：每项 `{ name, calls_total, calls_ok, calls_failed, last_called_at }` |
| `items[].calls_total` | integer | 该服务的调用次数（= `calls_ok + calls_failed`）。**2026-09-23 起口径为最近一年**（独立累计表已删，改由只保留一年的事件明细聚合）；`calls_ok` / `calls_failed` / `last_called_at` 同此口径 |
| `groups[]` | array | **平台统计表的行**（2026-09-23）：按「**服务 × 工具 × 用户**」分组，`service` + `tool_name` + `user_id` 三元组唯一，每项字段见下 |
| `groups[].service` | string | MCP 服务名 |
| `groups[].tool_name` | string \| null | **MCP 服务自己的工具名**（如 `ocr` 下的 `ocr_image`），不含暴露给模型的 `{server}__` 前缀；`null` = 升级前的历史事件未记录工具名 |
| `groups[].user_id` | string \| null | 调用发起用户；`null` = 升级前的历史事件未记录归属 |
| `groups[].calls_total` / `calls_ok` / `calls_failed` | integer | 该组合的调用次数/成功/失败，等于 `windows.d365`（同一保留期口径） |
| `groups[].last_called_at` | string \| null | 该组合的最近调用时间（ISO8601）；从未调用为 `null` |
| `groups[].windows` | object | 按时间窗聚合（任务 2026-09-15）：`h24`（最近24h）/ `d7`（最近7天）/ `d30`（最近30天）/ `d365`（最近一年），每窗 `{ ok, failed, total }`。数据源为**每次调用一行**的事件明细表 `mcp_call_events`（只保留一年，与最长统计窗对齐），MUST NOT 从日志文件解析 |

**关键约束**：
- **只读**，无副作用。
- 统计口径为 **MCP 工具调用次数**（`research.md` D6），MUST 与本契约一致，MUST NOT 在未来悄悄改为"HTTP 请求数"。
- 未出现过的服务**不出现在 `items` 中**（平台侧以 0 呈现）；**超过一年未被调用**的服务同理——事件明细只保留一年，与该保留策略一致。
- `groups` 是**最细粒度**：更粗的视角（按服务、按用户）MUST 由它折叠得出，MUST NOT 再并列返回第二套明细数组（十四次调整的 `users[]` 与 `tools[]` 已在 2026-09-23 被 `groups` 取代——两者都不带时间窗，无法表达统计表所需的列）。
- `null` 是 `tool_name` / `user_id` 的**合法取值**（表示该维度在升级前未落库），平台侧 MUST 显示"未归属·升级前记录"而非空白。

**错误码**：`INTERNAL_ERROR`（500）。

### 4.4 与 `FR-005` / `SC-017` 的关系

本端点与 `FR-048`（平台读容器日志）都属"平台**只读采集运行观测**"。`SC-017` 现表述为"运行环境 → 平台的反向数据通道数量为 **0**"，与二者存在口径张力。**处置**（已登记于 `plan.md` § 已知口径差异）：

- 「严格单向」约束的是**配置数据流**——平台 MUST NOT 从运行环境反向**导入配置**，运行环境 MUST NOT **回写平台配置**；
- **运行观测的只读采集不在其列**；
- `spec.md` 的 `FR-005` / `SC-017` MUST 在实现前补入该限定，并在 `checklists/requirements.md` 追加澄清项。

---

## §5 R5 — `gateway/nginx.conf` 改动

新增两条 location（`research.md` D10）：

```nginx
# ---- 数字人管理平台：管理服务接口（最长前缀，优先于 /api/）----
location /api/admin/ {
    proxy_pass http://admin-backend:3001;   # 2026-09-20：容器内 admin-backend 统一改监听 3001（与本地形态同一口径）
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_http_version 1.1;
    client_max_body_size 6m;   # 与 SKILL ZIP 上传上限对齐（+1MB multipart 余量）
}

# ---- 数字人管理平台：管理界面静态资源 ----
location /admin/ {
    proxy_pass http://admin-frontend:80;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

**同时 MUST 删除**文件中三段「待接入」注释（`/mcp/`、`/skill/`、`/designer/`）——它们描述的是"三个独立平台"的旧设想，与 `FR-001`（四个功能区合成**一个**平台）不一致，留着会误导后续实现。

---

## §6 R6 — `docker-compose.yml` 改动

> 2026-09-20 更新（两轮）：① admin-backend 容器形态配置由 compose `environment` 逐行声明收敛为
> `env_file` 注入（与 backend 段同模式）；② 当日稍后统一为分层约定——两个后端均为
> `.env`（入库：agent=形态默认值 / admin=容器形态）+ `.env.local`（本机私产，gitignore）
> + `.env.example`（= .env.local 的创建样板）；compose 形态差异项（`PUBLIC_BASE_URL`）
> 仍由 `environment` 单点覆盖。下方为历史决策记录。

新增两个服务（`research.md` D2/D3）：

```yaml
  admin-backend:
    build: ./admin-backend
    container_name: optagent-admin-backend
    environment:
      - PUBLIC_BASE_URL=http://admin-backend:3001   # 若需要
    volumes:
      - ./admin-backend/.platform-data:/app/.platform-data  # 平台设计态（读写；与 .opt-agent 布局对称）
      - ./agent-backend/.opt-agent:/app/.opt-agent   # 物化目标（读写）
      - ./docker-compose.yml:/app/docker-compose.yml:ro  # 编排声明（只读投影，FR-043）
      - /var/run/docker.sock:/var/run/docker.sock    # 容器状态/日志/启停（见下方风险）
    depends_on:
      - agent-backend
    restart: unless-stopped

  admin-frontend:
    build: ./admin-frontend
    container_name: optagent-admin-frontend
    restart: unless-stopped
```

**必须标注的风险**：挂载 `/var/run/docker.sock` **等价于授予宿主机 root 权限**。缓解措施见 `research.md` D3（操作白名单收口在单一模块、不暴露任意 API 透传端点、health 端点报告 socket 可达性）。该风险 MUST 同时写入实现说明与 `quickstart.md` 的部署说明。

**同时 MUST 清理**：`backend-test` 与 `ocr-test` 两个 `profiles: ["test"]` 服务及其 `Dockerfile.test`——与宪章 2.0.0「容器 MUST NOT 承担任何测试职责」直接冲突（`plan.md` Complexity Tracking）。**新子项目 MUST NOT** 新增任何 `Dockerfile.test` 或 test profile。

---

## §7 兼容性与回滚

| 项 | 结论 |
|---|---|
| 既有端点行为 | **零改动**（仅新增 2 个只读端点） |
| 既有前端 | **零改动**（不消费新端点） |
| 既有测试 | 既有 26 个用例 MUST 继续全过；R1 的重构 MUST 新增"模板渲染结果与改造前逐字相等"的单测 |
| 回滚 | R1/R2/R4 集中在 `agent-backend` 的三个文件 + 一个新增文件，可整体回滚；R5/R6 为纯配置，可整体回滚 |
| 数据迁移 | 无（不新增数据表结构之外的迁移；`UsageDb` 增加计数表，采用 `CREATE TABLE IF NOT EXISTS`） |

---

## §8 R7 — 数字人配置"变化即失效"（`FR-034`）

### 8.1 问题（在 `/speckit.analyze` 修复阶段发现）

`FR-034` 要求"**其后的新对话立即使用新配置**"。但运行环境当前的设计使这一条**不成立**：

| 事实 | 出处 |
|---|---|
| 数字人配置**只在实例创建时读取一次** | `agent-factory.ts` 的 `create()` 调用 `loadAgentConfig(agentDir)` |
| 实例按 `(user_id, agent_name)` 缓存在**实例池**中，`getOrCreateAgent` 命中即直接返回缓存 | `server.ts` 的 `ctx.getOrCreateAgent`、`agent-pool.ts` |
| 实例仅在**空闲超时**（`IDLE_TIMEOUT_MS`，默认 30 分钟）或**池满 LRU** 时被回收 | `agent-pool.ts` 的 `evictIdle` / `lruEvictOne` |
| **没有任何**配置变化检测（无 `mtime` 比对、无失效接口、无版本号） | 全模块搜索 `mtime`／`invalidate`／`reload`／`statSync` 均无命中 |

**后果**：部署生效后，只要池中已有该数字人的实例，**新对话会继续使用旧配置**——最长可达 30 分钟。症状是"我明明部署了，数字人却没变"，且**不报任何错**，属最难排查的一类静默缺陷。

### 8.2 目标方案

在**取用池中实例之前**比对**配置指纹**：对数字人目录下的关键文件（`SOUL.md`／`TOOL.json`／`MCP.json`／`scenario.json`／`skills/**`）取**修改时间与大小的组合摘要**（或内容摘要），与实例创建时记录的指纹不一致即**丢弃该实例并重建**。

> **2026-10-13 登记**：`scenario.json` 内新增的 `data_prep_uploads` 键属指纹输入的一部分——首次为某目录配置白名单时会引起一次实例重建（属预期行为）；未配置的目录不写该键，因此不产生额外重建。

**落点**：`agent-factory` 记录指纹；`server.ts` 的 `getOrCreateAgent` 在 `pool.get(key)` 命中后先做指纹比对，不一致则 `pool.remove(key)` 再 `create(key)`。

**理由**：
- 沿用 `agent-catalog.ts` 既有的 **"现扫现解析、配置修复后无需重启即可重现"** 思路，保持运行环境内部一致；
- **不让平台参与**——平台无需调用运行环境的"失效"接口，因此平台故障不会导致部署不生效，也避免了管理面↔数据面的额外耦合（`FR-005` 的单向性不受影响）；
- 每次取用只需 stat 少量文件（配置体量极小），对 P95 无实质影响。

### 8.3 被否决的替代方案

| 方案 | 否决理由 |
|---|---|
| 平台部署后调用一个"失效"接口 | ①引入平台 → 运行环境的**控制类**调用，管理面耦合进运行期；②平台不可达时部署静默不生效，与 `FR-026`「使运行环境无需依赖平台即可独立加载」相悖 |
| 缩短 `IDLE_TIMEOUT_MS` | 只是把"最长 30 分钟"改成"最长 N 秒"，**没有解决**"立即生效"，且会显著增加实例重建开销（MCP 重连、模型重载） |
| 部署时直接重启 `agent-backend` 容器 | 会**中断进行中的回答**，直接违反 `FR-034`；且平台不应拥有重启数据面的权限 |
| 每次请求都重建实例 | 放弃池化的全部收益（MCP 建连与模型加载成本高），违反原则五对性能的要求 |

### 8.4 不变式（MUST 由单测守住）

1. 池中存在某数字人实例、且其配置目录被改动后，**下一次取用 MUST 返回新实例**（配置内容与磁盘一致）；
2. 配置**未**变化时，取用 MUST 命中同一实例（**池化收益不被破坏**）；
3. 指纹比对 MUST NOT 中断正在执行的轮次——只在**取用**时机判定，`activeThreads > 0` 的实例不因指纹变化被立即销毁（沿用池既有的"只淘汰空闲实例"约束）。

---

## §9 R8 — MCP 工具调用人工参数确认（HITL，2026-09-17）

### 9.1 语义

被平台声明为"需人工确认"的 MCP 工具，在**执行前挂起**：运行环境经 SSE 下发该工具的参数 Schema 与模型提议值，用户在前端**确认/修改/拒绝**后，工具以用户确认的入参执行；拒绝或超时按"工具返回结构化错误"收尾，模型自行组织话术，**对话轮次正常完结**（业界惯例：LangGraph `interrupt`/resume、Claude Desktop 批准交互）。弹窗 UI 由工具自带的 `inputSchema` **动态驱动**，与具体 MCP 服务零绑定——新增需确认工具 = 平台改配置 + 部署，零代码。

**工具失败标记口径（2026-10-29，跨内置/MCP/HITL 三者统一）**：工具**正常返回**时（无论业务成功还是业务不如人意，如库存不足、无匹配）一律不标记，卡片为"已完成"；工具**catch 到异常**，以及 HITL 拒绝/超时/本轮中断，MUST 在结果 `details` 上打 `toolError: { code, message }` 标记，由运行时 `afterToolCall` 统一翻成 `isError: true` → SSE `tool_call_end.status='error'` → 卡片标红（历史记录同样落 `status='error'`，刷新后一致）。**MUST NOT 用 throw 表达失败**：SDK 捕获异常后会覆盖整个结果（`content` 只剩一行 message、`details` 清空），结构化信息与既定文案都会丢。标记**不影响模型**：DeepSeek 走 pi-ai 的 OpenAI 兼容转换，该转换不读 `isError`，模型见到的正文逐字不变。

### 9.2 配置面（平台权威源）

MCP 服务调用配置新增 `confirmation` 字段（缺省 `never`，**存量行为零变化**）：

```jsonc
// mcp-services.json（平台侧，admin-backend）
{ "confirmation": "never" }                        // 直跑
{ "confirmation": "always" }                       // 该服务全部工具
{ "confirmation": { "tools": ["query_price"] } }   // 仅列出的原始工具名（不含 server 前缀）
```

经部署物化进运行环境 `MCP.json` 的 server 条目（`never` 时**不写该字段**）；运行环境 `agent-instance.ts` 在加载期校验形状，非法即 `AgentConfigError` 挡下该数字人（不把 typo 静默当 never）。

**2026-09-19 新增 `rules_fields`**（HITL 规则选择器声明，配合 R9；当日由 string 版 `rules_field` 升级为按工具映射）：MCP 服务调用配置的可选字段，形状 `{ 工具名: 字段名或对象路径 }`——声明该工具入参里承载 `array[object]` 规则清单的字段。语义边界：

- **不改变是否走 HITL**——是否弹参数确认窗仍只由 `confirmation` 决定；`confirmation: never` 时参数由模型直接填写，`rules_fields` 不生效（无挂起点即无快照即无入口）；不在确认范围内的工具的映射同样不生效（工具未被包装）；
- 装配时按**当前工具名**查映射，且该**路径在工具 schema 里走得通**时（沿 `properties` 逐段下行、末段存在即算走得通；与旧实现强度一致，**不要求**末段是数组），运行环境把路径带进 interaction 快照（快照内仍叫 `rules_field`，单次交互粒度的投影）；
- **2026-09-22：取值从"顶层字段名"泛化为"对象路径"**（`rules` / `input.targetPriorities`）。起因：规则数组常嵌在入参对象内部（真实形态 `hd_scheduling_submit` 的 `input.targetPriorities`——`input` 承载 7 个排产输入项，规则清单只是其一），只认顶层会让这类声明**静默失效**：配置已保存、界面也回显，只是入口永不出现。语法：分段用 `.`、**只走对象**、不支持数组段（`items[].rules` 判非法——"写第几个元素"没有业务含义）；两侧同一判据（`agent-backend/src/domain/rules-field-path.ts` 与 `admin-backend/src/domain/mcp/rules-field-path.ts` 同构，与 `file-arg-path.ts` 同一约定）；
- 物化口径与 `confirmation` 相同：空对象不写该字段；平台侧保存期校验（非对象 / 值不是合法字段路径即 `VALIDATION_FAILED`；**只校验语法、不校验工具 schema**——工具清单是探测结果，服务不可达时拒保存会把"服务抖动"变成"配置改不了"），运行环境加载期校验（非法路径即 `AgentConfigError`）；历史存档的 string 版 `rules_field` 读取时收敛为 `{}`，**存档里的非法路径读取时一并丢弃**（否则一次部署就会让整只数字人加载失败，破坏面止于"该声明不生效"，与 `confirmation` 的收敛口径一致）；
- 管理端表单联动（产品决定，2026-09-19）：该设置独立成栏、位于 HITL 栏之下并与「URL铸造参数设置」平级；HITL = 无需确认 → 栏禁用且所填清空；仅指定工具 → 工具列只列勾选工具、清单外声明级联清掉；全部工具 → 全部可选。「字段」下拉 = 该工具参数 Schema 里的 array 入参**按对象路径列出**（2026-09-22 起含嵌套；只沿对象下行、不进入数组元素）。

### 9.3 SSE 事件（非终结事件）

`POST /api/threads/{id}/messages` 的流中新增：

```
event: interaction_request
data: {
  "interaction_id": "i_…",      // 挂起点标识（提交/拒绝按它配对）
  "call_id": "c_…",             // 对应 tool_call 的 call_id
  "tool_name": "svc__query",    // 运行环境侧工具全名（含 server 前缀）
  "title": "确认调用参数：svc__query",
  "schema": { … },              // 工具的 inputSchema（JSON Schema draft 子集）
  "proposed_args": { … },       // 模型提议值（预填，用户可改）
  "required": [ … ],
  "timeout_seconds": 300,       // 超时按拒绝收尾
  "rules_field": "rules"        // 可选（R9）：服务按工具声明（rules_fields 映射）且该路径在
                                //   工具 schema 里走得通时才有——字段名**或对象路径**
                                //   （如 input.targetPriorities，2026-09-22）
}                               //   快照内为单次交互粒度的投影（非全局配置）
```

### 9.4 端点

**`POST /api/threads/{id}/interaction`**（202，幂等：同一 `interaction_id` 重复提交返回首次结果）

```jsonc
// 请求
{ "interaction_id": "i_…", "action": "submit", "args": { … } }  // submit 必填 args
{ "interaction_id": "i_…", "action": "reject" }
// 响应
{ "accepted": true, "result": "settled" | "already-resolved" }
```

| 错误码 | 状态 | 语义 |
|---|---|---|
| `INTERACTION_NOT_FOUND` | 404 | 挂起点不存在（线程无进行中 run / id 错） |
| `INTERACTION_EXPIRED` | 409 | 等待已超时（不可复活，模型已收到拒绝结果） |
| `SCHEMA_VALIDATION_FAILED` | 400 | 服务端按挂起时 schema 终验失败，**挂起点保持可重提**；`error.message` 为逐字段中文清单 |

**`GET /api/threads/{id}`** 响应新增 `pending_interaction` 快照（含 `remaining_seconds`）：SSE 断连/页面刷新后前端据此**重建弹窗**。

### 9.5 不变式（MUST 由单测守住）

1. `confirmation` 缺省/`never` 时行为与改造前**完全一致**（无事件、无挂起、无端点依赖）；
2. 提交终验在**服务端**（JSON Schema 子集校验器 `domain/interaction-schema.ts`），前端校验只做体验；
3. run 被 stop/中断时全部挂起点按拒绝收尾，**不泄漏悬挂 promise**；超时同拒绝语义；**2026-10-29 起三者归因可分辨**（`InteractionOutcome.reject.reason` = `user` / `aborted`），工具结果文案分别为「用户拒绝了本次调用」「本轮已中断，调用未执行」「等待超时，调用未执行」，MUST NOT 把中断写成用户拒绝（宪章原则九）；
4. 并发上限 3：单 run 同时等待的挂起点超过 3 个时 FIFO 排队，落定一个放行一个；
5. 交互全生命周期（挂起/提交/拒绝/超时/中断收尾）落结构化运行日志（`event: 'interaction'`），**不落敏感参数值**；
6. 该机制**不绕过**文件安全层：确认后的 args 仍走既有 `file_args` 铸造与沙箱校验。

### 9.6 前端契约

- `frontend` 新增通用组件 `InteractionDialog.vue`：props 仅 `{ request: InteractionRequest }`、emits 仅 `submit(args)`/`reject()`——**组件内禁止出现任何具体工具/MCP 服务名**；
- 控件映射（**2026-09-23 起按 schema 递归**）：`enum→下拉`（**2026-10-12 起**含 `const` 与 `anyOf`/`oneOf` 的常量集合；联合**类型**如 `{anyOf:[{type:'string'},{type:'null'}]}` 不算选项）、`boolean→开关`、`integer/number→数字输入`、`string→输入框`（description 含「多行」→ 多行文本）；`object` 且声明了 `properties` → **子字段逐行**（任意深度递归）；`array` 且 `items.type=object` → **表格**（一行一个元素；列 = `items.properties` 的键，不足时补"值里实际出现的键"）；`array` 且 `items` 为标量/枚举 → **列表**（一行一项）；其余形状（无 `properties` 的自由对象、数组套数组、`items` 缺失）→ **JSON 文本框**（逃逸舱）。required 标星 + 本地校验；
- 行内操作条：分组/表格/列表行提供「按 JSON 编辑 / 按表单编辑」切换（任一层都可手动切回或切出）；表格另有「＋ 添加行」与每行「删除」；
- **2026-10-12 修订（原条文为"`@` 文件引用与结构化文件卡片仍只挂文本类控件（表格单元格不挂，避免在格子里展开面板）"）**：`@` 文件引用与结构化文件卡片**凡文本类控件一律挂**（`text` / `textarea`，**表格单元格同样挂**）。原理由随面板改为 `fixed` 浮层而消失——浮层紧贴 `@` 光标右侧弹出、不占布局、不被祖先滚动容器裁剪，且因仍留在所在 `<dialog>` 子树内而不会被 `inert` 挡住点击（旧实现是字段行内 `absolute`，会被 `.base-dialog__body` 的 `overflow-y: auto` 裁断，这正是当初"格子里不挂"的原因）；
- **2026-10-12**：文本类控件的占位提示统一为 `可打 @ 选择文件`；`enum` 下拉**写回选项原值**（`{"type":"integer","enum":[1,2,3,4,5]}` 选中 `4` 后模型值为数字 `4`，不得写成字符串 `"4"`）；面板坐标计算与光标测量分层在 `utils/popup-position.ts` / `utils/caret-rect.ts`（纯函数，可单测），浮层外壳在 `components/chat/MentionPopup.vue`，聊天侧与 HITL 侧共用同一实现；
- 分层（宪章原则二，各自带同名测试）：控件推导与值逻辑在 `utils/arg-schema.ts` / `utils/arg-values.ts`（纯函数），值路径读写在 `utils/json-path.ts`（2026-09-23 起支持数组下标），表单状态在 `composables/useInteractionForm.ts`，单节点递归渲染在 `components/chat/InteractionField.vue`（单元格/列表项用 `cell` 模式只出控件本体），`InteractionDialog.vue` 只做外壳；
- 倒计时取 `timeout_seconds`，归零按拒绝关闭；终验失败展示后端逐字段错误并保持弹窗。

### 9.7 算法规则选择（R9，2026-09-19）

**交互**：HITL 参数确认窗中，快照声明了 `rules_field` 的**字段那一行**渲染「从算法规则选择」按钮（未声明不渲染；2026-09-23 前为"顶层 JSON 字段旁"，见下方该日修订）；点击弹结构化表格——列 = 最新规则文件表头，行首勾选，**优先级列（表头匹配 `priority`/`优先级`）就地编辑**（数字文本转数字，留空则不携带该键），其余列只读；确认后勾选行原样生成 `array[object]`（**键 = 表头列名，值 = 该行该列的值**）写回 JSON 编辑框（可再手改），提交仍走 §9.4 服务端终验。

**2026-09-22：`rules_field` 为对象路径（如 `input.targetPriorities`）时的落点与写回**：

- **落点**——弹窗只渲染**顶层**字段（顶层对象一律是 json 文本框，没有分字段控件），故入口挂在 `rules_field` **首段**对应的顶层控件旁；按钮 aria-label、旁注与选择器标题都写明完整目标路径，避免"到底填到哪个字段"含糊；
- **写回**——把勾选生成的数组**深写**进该 JSON 编辑框文本的对应位置（中间层缺失即创建空对象；中间层存在但不是对象、或编辑框文本不是合法 JSON → **只报错、不覆盖**，避免破坏用户已填的其他输入项）；顶层字段（`rules`）保持既有的整段替换语义；
- **预勾选**——取编辑框**当前文本**按路径解析出的值（不是 `initForm` 时模型提议值那份旧快照），用户手改过 JSON 后再打开选择器也能正确反勾。

**2026-09-23：弹窗改为按 schema 递归渲染后，落点与写回的收敛**

- **起因**：真实工具把 7 个排产输入项包在一个顶层 `input` 对象里（`input.targetPriorities` 只是其一），而旧实现只渲染**顶层**字段、`object/array` 一律塌成一个 JSON 文本框——"字段逐行""入口在它那一行"在界面上根本不成立，入口只能挂在祖先 JSON 框下方、靠旁注说明它到底改哪里。该 MCP 服务由第三方提供、**不可改**，因此只能在客户端补通用能力（§9.6 的控件映射同步改为递归）；
- **落点**：`rules_field` 改为按**完整路径**匹配"能被结构化渲染到的**最长前缀**"（`utils/arg-schema.ts: rulesAnchorOf`）。路径全程可渲染 → 入口就在目标那一行（与它要影响的表格/JSON 框同属一个字段块）；中途撞上 JSON 逃逸舱（祖先对象未声明 `properties`）→ 落点退到该祖先那一行，`exact = false`，写回仍按**完整路径**；
- **写回**：不再"往 JSON 文本里塞字符串"，而是按值路径**深写进结构化模型**（`utils/json-path.ts: setAtPath`，2026-09-23 起支持数组下标）。因此"当前不是合法 JSON，请先修正后再选择规则"只在**目标路径上仍有祖先处于 JSON 编辑态**时才会出现（`composables/useInteractionForm.ts: applyRules`）；结构化路径下不存在"把文本解析回来"这一步，也就不会再因半截文本而拒绝；
- **预勾选/反勾**口径不变（仍取当前模型值按路径解析），只是取值来源从"编辑框文本"变为"模型"；
- **单文件行数**：原 `InteractionDialog.vue` 已超宪章 500 行硬门禁，本次按"拆子组件 / 抽 composable / 抽纯函数"三种方式拆分到位。

**数据源端点（新）**：`GET /api/files/rules` —— 取「数据准备/算法规则」中 `updated_at` 最新的规则文件（`.xlsx`/`.csv`），**服务端解析**（运行环境已带 `xlsx` 依赖；CSV 按 UTF-8 解码，xlsx 先验 ZIP 魔数防"改后缀文本"蒙混），返回：

```jsonc
{
  "filename": "rules_20260919.xlsx",
  "updated_at": "2026-09-19T08:00:00.000Z",
  "columns": ["规则编码", "规则名称", "优先级"],   // 表头（保持文件内顺序）
  "rows": [{ "规则编码": "R001", "…": "…" }],        // 数据行（键 = 表头列名）
  "priority_column": "优先级"                        // 表头里匹配 priority/优先级 的列；无则 null
}
```

| 错误码 | 状态 | 语义 |
|---|---|---|
| `FILE_NOT_FOUND` | 404 | 目录暂无文件 / 目录不可读 / 文件已被清理；**2026-11-17** 起还包括「目录被管理员屏蔽」（文案写明"该数字人未开放…"，MUST NOT 借机列出其他可见目录） |
| `FILE_TOO_LARGE` | 413 | 超过预览上限（与预览同一上限） |
| `FILE_SCHEMA_INVALID` | 422 | 解析失败：损坏、空表头/重复列名、行数超上限（1000） |

**组件**：`RulePickerDialog.vue`——`load` 由父级注入（会话环境取 `session.files.rules()`），组件不直接发请求；`initialValue` 反勾选（当前参数值里与某行全等的元素预勾选）。**不加表头兜底列**：「数据准备」目录的字段约束已保证规则文件必有优先级列（预定义目录「算法规则」，2026-09-19）。

---

## §10 R11 — MCP 异步工具与后台产出（2026-09-25）

### 10.1 语义与动机

**异步工具**：调用后**立刻返回受理**（携带 `job_id` 与面向用户的提示语），实际计算在 MCP 服务侧后台进行；算完后由服务把结果**回写**到该用户的空间；平台落盘时通知前端，并在**下一轮对话**把「最近产出」清单注入提示词，供模型按需读取。

**为什么需要**：部分算法类 MCP 工具的计算耗时**远超平台侧超时**（`MCP_TIMEOUT_MS` 默认 30s；本机 `.env` 为 5min，且 `callTool` 失败后**重试 1 次**）。同步阻塞导致三个问题：

| 问题 | 表现 |
|---|---|
| 用户干等 | 一轮对话被单个工具阻塞数分钟 |
| **超时后重试 → 重复提交** | 算法侧可能收到两次同样的任务（超时只 reject 不取消底层调用） |
| 失败无痕迹 | 超时后只剩一句"外部服务调用失败"，任务状态无从查询 |

**真实形态**：`hd_scheduling_submit` 的 `description` 明示"阻塞等待算法回调，等待上限 = 求解时间 + 60 秒兜底缓冲"——`solvingTime > 240s` 时必然超时。

**范围**：异步是**按工具声明**的能力，不是服务级模式；**未声明的工具与既有同步路径行为完全一致**（见 §10.6 不变式 1）。

### 10.2 配置面（判据 = 工具自己的入参 schema）

**2026-10-17 起取消平台配置项**：`async_tools` 已从 `mcp-services.json`、管理接口与 `MCP.json` 中移除。
"是否异步"的唯一判据是**工具自己的 `inputSchema.properties` 是否声明了 `resultUrl`**——配置与服务的
真实能力不可能再漂移（旧版"平台勾了、服务 schema 没这个参数"的告警场景随之消失）。

```jsonc
// 服务侧 inputSchema（工具定义里，平台不再有对应配置项）
"properties": { "resultUrl": { "type": "string" } }
```

| 环节 | 判据 | 处理 |
|---|---|---|
| 平台保存期（`admin-backend`） | 无该字段 | 旧客户端仍携带 `async_tools` 时**安全忽略**（不报错、不回显、不物化） |
| 物化（`materialize.ts`） | 不再产出该键 | 存量文档里的旧键即被整体覆盖清除 |
| 运行环境加载期（`agent-instance.ts`） | 存量 `MCP.json` 里的 `async_tools` **忽略**（不报错、不纳管） | 下次部署自然消失 |
| 装配期（`agent-factory` / `mcp-tool-adapter`） | `declaresResultUrl(inputSchema)` 为真才注入 | 未声明 = 普通同步工具，一个多余字段都不加 |

**注入时机**：声明了 `resultUrl` 的工具，在 `execute` 内**仿 `injectRuntimeContext`** 注入（运行环境提供的值、覆盖模型填写、**对 LLM 隐藏**——`exposeSchema` 同款处理）。注入位置见 §10.6 不变式 2。

### 10.3 回写通道（新端点）

服务算完后把结果 POST 回运行环境——这是**既有"签名读直链"（`GET /api/files/raw`）的镜像**，复用同一密钥（`fileSignSecret`）与同一验签设施：

**`POST /api/files/put?u={userId}&d={dir}&exp={ts}&sig={hmac}&t={提交时刻}&filename={名字}`**（body = 结果字节）

| 参数 | 规定 |
|---|---|
| `u` | 归属用户（签名绑定，篡改即验签失败） |
| `d` | **允许写入的目录**（user-data 相对路径）；试点固定 `临时空间/后台产出` |
| `exp` | 过期时刻；**MUST ≥ 任务最长时长**（否则服务算完发现票已过期） |
| `sig` | HMAC-SHA256 |
| `filename` | 由服务提供；**不含路径分隔符、不含 `..`、非空** |
| `summary` | **由服务提供**的一行摘要（面向人可读，如"识别到 47 行文字"）；**可缺省**；不参与验签；长度上限 200 字符（超出**截断**而非拒绝——一次已经算完的任务不该因为摘要过长而失败） |

**签名 payload MUST 与读方向隔离**——读方向**保持既有三段格式不变**（零存量影响），写方向用**四段新格式**：

```
读（不变，三段）：{userId}\n{relPath}\n{exp}
写（新增，四段）：put\n{userId}\n{dir}\n{exp}
```

> 必要性：若写方向沿用读方向的形状，一张"读某文件"的签名即可被用于"**写**该文件"，权限被放大。
> 段数不同（3 vs 4）⇒ 两种 payload **不可能碰撞**；而读方向格式不变 ⇒ **存量签名 URL 全部继续有效**（不会出现"改动后 24h 内正在回源的调用被 403"）。

**归属提示参数**（2026-09-25 补口径——初稿只定义了签名覆盖的四个参数，未规定 `sid` / `call_id` / `tool` 的来源，而 §10.4 的 sidecar 与落盘前缀都依赖它们；**2026-10-09 增 `t`**）：

| 参数 | 含义 | 谁填 |
|---|---|---|
| `sid` | 发起该任务的会话（= `thread_id`）；决定落盘文件名的 `{prefix}` | 运行环境铸造 URL 时预置 |
| `call_id` | 关联那次"已受理"的工具调用（前端挂载点） | 同上 |
| `tool` | 运行环境侧工具全名（含 `{server}__` 前缀） | 同上 |
| `t` | **提交时刻**（epoch ms，与 `exp` 同单位）= 铸造该 URL 的时刻；落 sidecar 的 `created_at`（§10.4）。**可缺省**：缺失或不可信（非正数、晚于回写时刻）时退化为回写时刻 | 同上 |

服务侧**只需原样回传**（把收到的 `resultUrl` 直接 POST，或在其上追加 `filename`），**无需理解这些参数**。

**`sid`/`call_id`/`tool`/`t` 不参与验签**：决定"写到**哪个用户的哪个目录**"的字段（`u` / `d` / `exp`）全部在签名内；只决定"这条产出**怎么归档**"的字段在签名外——与 `filename` 同一处置，篡改它们只影响元数据与文件名前缀，**不构成越权**（用户由 `u` 锁定、子目录由 `d` 锁定）。`t` 的处置同理：篡改它只影响列表上"创建时间"的显示，不改归属、不越权。

**`job_id` 的确定**（2026-09-25 补口径）：取自 `filename` 的**主干**（去掉扩展名）。服务回写 `filename=j_123.json` ⇒ 落盘 `{prefix}_j_123.json`、sidecar `{prefix}_j_123.meta.json`、`job_id = j_123`（与 §10.4 的 `{prefix}_{jobId}.{ext}` 布局同一件事的两种写法）。

**落盘**：平台校验文件名后，补 `{prefix}_` 前缀（`prefix = sid ?? uid`；`sid` 缺失或非法时回退 `uid`）写入 `{user-data}/{d}/{prefix}_{filename}`；写入走 `FileAccess` 的**受控子目录写入**（新增方法，agent 的 `write_file` 权限不变，见 §10.6 不变式 4）。

**响应**：`202 { "path": "临时空间/后台产出/th_x_j_1.json", "size": 1234 }`

| 错误码 | 状态 | 语义 |
|---|---|---|
| `FILE_SIGN_INVALID` | 403 | 签名无效或已过期（与读直链同码） |
| `VALIDATION_FAILED` | 400 | 文件名非法（含分隔符/`..`/空）或目录不在允许范围 |

**幂等**：验签无状态（不查库），同一 URL 在有效期内可重放；同名重复写入即覆盖，**幂等无害**。缓解面靠**时效短 + 目录范围窄**。

### 10.4 产出存储

**位置**：`users/{uid}/user-data/临时空间/后台产出/`

```
{prefix}_{jobId}.{ext}          ← 结果正文（扩展名由服务决定）
{prefix}_{jobId}.meta.json      ← 元数据 sidecar（运行环境生成）
```

**元数据字段**（sidecar）：

| 字段 | 必需 | 说明 |
|---|---|---|
| `job_id` | ✅ | 服务侧任务号（幂等键、状态查询的键） |
| `uid` | ✅ | 归属用户 |
| `sid` | 建议 | **发起该任务的会话 = thread_id**；决定产出能否"接回"某次对话 |
| `call_id` | 建议 | 关联那次"已受理"的工具调用（前端挂载点） |
| `tool` | ✅ | 运行环境侧工具全名（含 `{server}__` 前缀） |
| `created_at` / `finished_at` | ✅ | 提交时刻 / 回写时刻。**`created_at` 取回写地址的 `t`**（2026-10-09 补——铸造 URL 的那一刻即提交时刻，服务原样回传）；服务未回传或值不可信时**退化为回写时刻**（此时两者相等，与改造前逐字一致）。不变式 `created_at <= finished_at` 由回写端按同一个"现在"校验 `t` 构造保证 |
| `status` | ✅ | `done`（回写即完成）；失败由服务侧状态查询工具给出，不落此文件 |
| `summary` | 建议 | 一行摘要（列表展示 + 清单注入省 token） |
| `size` / `filename` | ✅ | 正文体积与文件名 |
| `read_at` | 可选 | **已读时刻**（2026-09-25 新增，见 §10.5 ⑤）：缺省 = **未读**。MUST 写在**本 sidecar 内**、与产出**同生命周期**——随产出一起被清理，未读数因此自然归零；MUST NOT 另立独立文件（否则会漂移出"未读数 > 0 而列表为空"的悬空状态） |

**用 sidecar 而非单一 `index.jsonl`**：**不漂移**——正文与元数据同目录同生命周期，被清理时一起消失，不产生"列表里有、点开是空的"悬空引用。

**生命周期**：随临时空间既有规则（30 天未访问清理）。该规则 MUST **覆盖本二级目录**——`tmp-cleanup.ts` 原先只扫 `临时空间/` 下的**顶层文件**、子目录被直接跳过（2026-09-25 补口径，实现内同步修正），否则"随临时空间清理"这句不成立。清理口径与顶层一致（`max(atime, mtime)` 超 30 天即删，正文与 sidecar 同生命周期、一起消失）。若产出需要长期留档，MUST 换落点（本特性不做）。

### 10.5 消费侧

**① SSE 信号**（`GET /api/produced/events`）

- 事件名 `produced`，**负载为空**（信号语义：只表示"产出可能已变"）
- 形态照抄既有 MCP 状态推送：建连即推一次 → 之后按 `userId` 过滤推送 → 25s 心跳 → 关闭时退订
- **信号丢失无后果**：产出物本身是文件，"有哪些"可从目录**重算**；离线期间到达的产出在下次打开页面时由列表接口读出

**② 产出列表**（`GET /api/produced?limit=50`）

```jsonc
{ "items": [ { "job_id": "j_123", "sid": "th_9f8e", "tool": "ocr__submit_ocr",
               "filename": "th_9f8e_j_123.json", "size": 1843200,
               "summary": "识别到 12 页产能表", "status": "done",
               "agent_name": "生产调度助手",
               "created_at": "…", "finished_at": "…" } ] }
```

- `agent_name`（2026-09-25 新增）为**查询期联结字段**：由运行环境按 `sid` 反查该会话 meta 的 `agent_name`。**MUST NOT 落 sidecar**——会话可跨数字人，`agent_name` 是其**最近一轮**取值，落盘即第二份会漂移的真相（原则五）。`sid` 缺失、或会话 meta 不存在/损坏（对话已删除）时该字段**缺省**，界面显示"未知"；`GET /api/produced` 不因此报错。

**③ 提示词注入**：正文池组装时，扫产出目录取最近 N 条，拼进 `systemExtra`（与摘要段同为"有内容才占位"的段；工具结果自 2026-11-07 起**不再**进 `systemExtra`，见 002 `TR-21`）：

```
【后台计算结果】（需要内容时用 read_file 按路径读取）
- ocr__submit_ocr · 2 分钟前 · 已完成 · 128 KB · 临时空间/后台产出/th_9f8e_j_123.json
```

- 清单是**每轮现算的投影，不落盘索引**（目录即索引）
- **无产出时该段长度为 0**（不占一个字符）
- **只注入当前会话的产出**（`sid === thread_id`）：产出目录是**用户级**的，而 sidecar 的 `sid` 记录了"哪次对话提交的它"——不过滤就会把别的对话的任务结果污染进本轮上下文。`GET /api/produced` 则返回该用户的**全部**产出（界面自行按会话呈现）（2026-09-25 补口径）
- 正文**按需 `read_file` 读取**，MUST NOT 把产出正文直接注入提示词（结果可能数 MB）

**④ 任务状态查询**：由**服务侧**提供工具（如 `get_job_status` / `list_jobs`），模型按需调用；**平台不维护任务表**。理由：状态真源在服务侧（只有它知道进度与失败原因），且服务不可用时调用本身的失败即为信号。

**⑤ 已读状态与未读提示**（2026-09-25 新增）

**语义**：产出是**用户级**的，"已读"记录的是**用户本人看没看过**——与模型是否读过产出**无关**（模型读不读由 ③ 的提示词注入决定，不影响未读数）。

| 项 | 规定 |
|---|---|
| 判定 | sidecar 的 `read_at` **缺失 = 未读**；存在 = 已读 |
| 存储 | **写在 sidecar 内**（与产出同生命周期，见 §10.4）——清理产出即清理已读状态，未读数自然归零 |
| 标记时机 | **用户点开某条产出查看时**标记该条已读。**打开列表本身不标记**（否则"未读"无从表达、角标永远是 0）。任何查看入口（铃铛面板／对话内工具卡片）MUST 调用**同一个**标记接口，保证两处状态一致 |
| 未读数 | **由界面自算**（列表项里未读的条数），**不新增计数端点、不落额外状态**（原则五：目录即索引） |
| 首次上线 | 存量产出没有 `read_at` ⇒ **一律视为未读**（不做数据迁移；用户点开即清） |

**新增端点**：`POST /api/produced/read`（批量标记已读）

```jsonc
// 请求
{ "job_ids": ["ocr_1790…_8bcccfd2"] }
// 响应 200
{ "marked": 1 }   // 实际写入 read_at 的条数
```

- **批量**：界面一次提交全部待标记的 `job_id`，避免逐条写文件；
- **幂等**：对已标记过的条目重复调用 MUST 无害（**不改动**原有 `read_at`）；
- **不存在的 `job_id` 一律忽略**（产出可能已被 30 天清理）——这不是调用方的错误，不报错，只体现在 `marked` 的差值里；
- **错误码**：`VALIDATION_FAILED`（缺 `job_ids`，或元素为空字符串）。
  （`job_ids` 为标量时由 Fastify 的 ajv 按既有约定**强转为单元素数组**，与其它端点一致，本端点不另立规则。）

**⑥ 界面形态**（2026-09-25 新增）

| 元素 | 规定 |
|---|---|
| 入口 | 对话工作台**右上角铃铛**（`ChatHeader` 的按钮位之一），带**未读角标**（数字；0 时**不显示**） |
| 在线更新 | 订阅 `GET /api/produced/events`：收到信号即**重拉一次列表**并重算未读数（**不轮询**） |
| 离线补齐 | **打开页面时主动拉一次列表**——信号丢失无后果（①），未读数由列表现算 |
| 面板内容 | 每条：**工具名** / **数字人名称**（由 `sid` 反查 `agent_name`，缺省显示"未知"）/ **状态**（sidecar `status`，**原样透出、不翻译**；回写即 `done`）/ **创建时间**（`created_at`，绝对时间）/ **完成时间**（`finished_at`，绝对时间）/ 摘要（`summary`；缺省时给一句话兜底而不是留白）/ 体积 / **发起它的会话**（由 `sid` 反查）；**未读条带叹号**（2026-09-25 扩充元信息） |
| 查看 | 点开 → **面板内切到正文视图**，**同样显示上述元信息**并附加正文（数据来自 ⑦ 的 `GET /api/produced/raw`，正文可能数 MB，走上限拦截），并**同时标记已读**（叹号消失、角标递减）。正文**默认结构化展示**（JSON 对象 → 键值行、对象数组 → 表格、其他数组 → 列表；可**一键切回原始 JSON**），解析不了时**回落原样 `<pre>`**（2026-09-26 补）。**不复用右侧文件预览**：那个端点的 `dir` 是空间顶层目录，装不下二级产出目录（2026-09-25 实测踩过：误把 `relPath` 当 `dir` 传 → `VALIDATION_FAILED`） |
| 跳转 | 由 `sid` 跳转到发起它的那次对话（可选增强，不影响上述语义） |

**⑦ 产出读取**（`GET /api/produced/raw?job_id=…`，2026-09-25 新增）

界面要"点开看正文"，但**不能走 `files` 系列接口**：它们的 `dir` 语义是**空间顶层目录**（`数据准备` 的二级目录还须命中 `scenario.json` 清单），而产出落在**二级目录** `临时空间/后台产出/`。因此产出**以自己的身份（`job_id`）读取**：

| 项 | 规定 |
|---|---|
| 定位 | 按 `job_id` 在产出目录内查找（**无界**，不受列表 50 条上限影响——界面可能点开更旧的条目）。查不到 → 404 `FILE_NOT_FOUND`，与"已被 30 天清理"**同一语义**（界面据此给可读降级，MUST NOT 报成通用错误） |
| 返回 | 结果字节；`content-type` **固定** `text/plain; charset=utf-8` + `x-content-type-options: nosniff`——**不按扩展名推断**，避免产出内容被浏览器当作 HTML 等主动内容渲染 |
| 上限 | 超 `previewMaxMb` → 413 `FILE_TOO_LARGE`（与预览同口径） |
| 解析边界 | 正文**原样返回**。**前端 MAY 解析它用于展示**（结构化渲染、按需取名）；解析失败、是标量、或超展示阈值时 **MUST 回落原样 `<pre>`**（展示层不得因解析失败而白屏）。**运行环境服务端 MUST NOT 解析正文**——存储、列表投影、提示词注入、清理一律当**不透明文本**；展示层解析 **MUST NOT** 参与权限判定、清理决策或任何服务端行为（只影响界面呈现）（§10.3、§10.6 不变式 8）（2026-09-26 补） |
| 续命 | 读取**算一次访问**：刷新临时空间的访问时间（与"30 天未访问清理"一致）；**列表扫描则不续命**（§10.4，否则产出永不清理） |

### 10.6 不变式（MUST 由单测守住）

1. 工具的 `inputSchema` 未声明 `resultUrl` 时，行为与改造前**完全一致**——不注入、不产生产出目录、不依赖任何新端点；
2. `resultUrl` 的注入发生在 `execute` 内部、**HITL 挂起之后**——签名 URL MUST NOT 出现在 `interaction_request` 的 `proposed_args` 快照里；
3. **读写签名 payload 形状隔离**（读三段、写四段）：读签名 MUST NOT 能用于写；且**读方向格式不变**，存量签名 URL 零失效；
4. 产出落盘走 `FileAccess` 的受控子目录写入（顶层白名单 + 无 `..` + 目录真实存在 + 文件名前缀校验），MUST NOT 绕过文件安全层；agent 的 `write_file` 权限**不变**（2026-10-21 加固：路径含**盘符前缀**一律拒（含无分隔符的 `C:foo`）；`write_file` 的文件名**不得含 `:`**——Windows 上 `a.txt:x` 是 NTFS 备用数据流，目录不变却绕过 `list_dir` 可见性。服务回写方向不加此判据：文件名来自服务、落点被锁死，含 `:` 的时间戳命名仍可用）；
5. 产出清单是每轮现算的投影，**无产出时该段长度为 0**；产出正文 MUST NOT 被自动注入；
6. **判据唯一**（2026-10-17）：是否注入 `resultUrl` 只看工具自己的 `inputSchema`——平台侧不存在可与之矛盾的第二处声明；旧的 `async_tools` 键在配置、物化与加载三处一律忽略；
7. **已读状态与产出同生命周期**：已读标记 MUST 写在 sidecar 内、随产出一起被清理，未读数随之归零——MUST NOT 出现"未读数 > 0 但列表为空"的悬空状态（这正是"已读状态不另立独立文件"的理由）；且**打开列表不标记已读**，只有**点开某条查看**才标记（§10.5 ⑤）。
8. **解析边界（2026-09-26 补）**：正文是**不透明文本**——**运行环境服务端 MUST NOT 解析**它（存储/投影/注入/清理均不解析）；**前端 MAY 为展示而解析**（结构化渲染），但 **MUST** 在解析失败/标量/超阈值时**回落原样展示**，且展示层解析 **MUST NOT** 参与权限判定、清理决策或任何服务端行为——它只影响**界面如何呈现**。
9. **服务侧结果形状（2026-09-26 补）**：服务返回（同步返回与异步回写 body）**MUST** 是标准 JSON，且 **`status` 取值域恒为 `"success"` / `"failed"`**——业务细分码（如 `80`/`2`/`90`）MUST 放独立字段（建议 `code`）。平台与界面 **MUST NOT** 对 `status` 做取值映射，也 **MUST NOT** 因某个服务的业务码差异而分支判读（§10.7）。

### 10.7 服务侧契约（`ocr-service` / `jev-service`；结果形状 2026-09-26 统一为标准 JSON）

**范围**：**异步能力**只加在 `ocr-service` 的 `ocr_image` 一个工具上——异步是**按工具声明**的能力，未声明的服务/工具**行为**零变化；第三方 MCP 服务一律不动。

**结果形状统一（2026-09-26）**：`ocr-service` 与 `jev-service` 的工具返回（同步返回；若有异步则为回写 body）**MUST 是标准 JSON**，**MUST NOT 用自然语言纯文本**；且**成功与失败形状一致**，都以 `status` 判读：

| | 形状 |
|---|---|
| 成功 | `{"status":"success", …该工具的业务字段}` |
| 失败 | `{"status":"failed","message":"<可读原因>"}` |

- **`status` 取值域 MUST 只有 `"success"` / `"failed"`**（2026-09-26 统一）：平台与界面**不做任何映射**，直接据此判成败。业务细分状态（如排产的 `80` / `2` / `90`）MUST 放**独立字段**（建议 `code`），MUST NOT 挤进 `status`；
- 该约束**同样适用于异步回写 body**（见《异步 MCP 服务接入约定》§4.3）：body 的 `status` 亦是 `success|failed`，业务码在 `code` 里；
- 既有用**数值型 `status`** 的服务（如排产 `80/2/90`）**MUST 改造**为 `{"status":"success"|"failed","code":80|2|90,…}`（其余业务字段不变）。

各工具的成功结果：

| 工具 | 成功结果（示例） |
|---|---|
| `ocr__ocr_image` | `{"status":"success","message":"识别到 12 行文字","text":"…多行识别文字…"}` |
| `jev__noul` | `{"status":"success","type":"noul","noul":0.95}` |
| `jev__choice` | `{"status":"success","type":"choice","choice":"billing","confidence":0.81,"probabilities":{…}}` |
| `jev__score` | `{"status":"success","type":"score","score":1.05,"confidence":0.92,"legend":{…},"probabilities":{…}}` |

- `jev-service` **当前没有异步路径**（三个工具未声明 `resultUrl`），本次只改其**同步返回**——此前**失败路径返回的是纯文本错误文案**（`str(JevError)`），与成功的 JSON 形状不一致，调用方要靠"是不是自然语言"猜成败；
- 失败原因仍是**面向人可读**的中文文案（宪章原则九：降级可感知），只是改由 `message` 字段承载；
- **平台侧零改动**：平台仍"原样存、原样读"（§10.3），JSON 的价值在于人与模型读到即可判读；
- 两个服务的镜像都需**重建**才生效：`docker compose up -d --build ocr jev`（`up -d` 不会重建镜像）。

**工具签名变化**（`ocr_image` 新增一个**可选**参数）：

| 参数 | 必填 | 说明 |
|---|---|---|
| `image` | ✅ | 不变 |
| `resultUrl` | ❌ | **结果回写地址**。由平台在把该工具声明为异步时**自动注入**（且对 LLM 隐藏）；缺省/空 = **同步模式** |

**结果形状（标准 JSON，2026-09-26 起；同步返回与异步回写为同一份形状）**：

```jsonc
{
  "status": "success" | "failed",  // success = 拿到了可用文字；failed = 其余（下载/解码失败、图片无文字、回源地址不可信）
  "message": "识别到 12 行文字",     // 一行给人看的结论；失败时就是错误原因
  "text": "…多行识别文字…"          // 失败时恒为空串
}
```

- **MUST NOT** 用纯文本作结果：成败与原因必须可被结构化判读（此前是"成功给文本、失败给一句话"，调用方需靠猜）；
- 平台对本 JSON **仍不解析**（§10.3"原样存、原样读"）——它的价值在于**人和模型读到即可判读**，以及给摘要提供稳定的取值来源。

**两条路径**（`resultUrl` 即开关，服务侧无需第二个配置）：

| `resultUrl` | 行为 |
|---|---|
| 缺省 / 空 | **同步**：校验 → 下载 → 识别 → 返回**上述 JSON 文本** |
| 有值且协议为 http/https | **异步**：**立即返回受理** `{"job_id":"…","status":"accepted","message":"…"}`；识别在后台线程进行，完成后把**上述 JSON** `POST` 回 `resultUrl` |

**回写形状**：`POST {resultUrl}&filename={job_id}.json`，body = **标准 JSON**（utf-8，`content-type: application/json; charset=utf-8`）。`job_id` 形如 `ocr_<毫秒时间戳>_<随机 8 位>`（时间戳在前便于人眼排序，随机后缀防同毫秒碰撞）。落盘名由运行环境补 `{prefix}_` 前缀 ⇒ `{prefix}_ocr_….json`（§10.3/§10.4 口径）。

**失败也要回写**：识别失败（下载/解码/无文字）**MUST 照常回写** `status="failed"` 的结果——不回写的话界面上什么都不出现，用户无法区分"还在算 / 失败了 / 挂了"（与 §4.4 同一口径）。

**摘要口径**（`summary` 参数，决定界面标题）：失败 → `message`（错误原因）；成功 → `text` 的**首个非空行**。限 200 字符。

**安全（2026-09-28 修订）**：`resultUrl` **MUST** 由运行环境注入（模型填的值一律被覆盖），服务侧 **MUST** 只接受 **http/https** 的 `resultUrl`——其余情况**忽略该参数并降级为同步**，且在返回文案里说明（不静默）。

原"**MUST** 过与回源下载同一份 host 白名单（`OCR_URL_ALLOW_HOSTS`）"**已废止**：该要求让"平台直链基址 + 每个 MCP 服务各一份白名单"三处必须写同一个主机名，IP 一变就漏（历史上已因此出现过"回源被拒绝"的故障）。SSRF 的防线收敛到**唯一的生产者**：平台只把 `PUBLIC_BASE_URL` 下的直链交给服务，且 URL 类参数一律经 `file_args` 的 `url` / `url:from=` 注入（模型无从指定主机）。服务侧保留的廉价兜底：只接受 http(s)、不跟随重定向、超时、大小上限。

**可测性**：结果形状构造、受理响应构造、回写 URL 拼装（保留原有 query）、`job_id` 生成与 `POST` 回写都放在 `ocr_core`（**不依赖模型**），单测在宿主机本地跑（原则三）。

### 10.8 跨会话找回产出：`list_dir` 可用目录（2026-09-25）

**问题**：产出清单只注入**发起会话**（§10.5 ①，`sid === threadId`）。换个会话问，模型既看不到清单、也不知道产出落在哪里——文件在、权限也够，但对模型而言是"**门没挂牌子**"。

**处置（只改"可见性提示"，隔离与权限一字不动）**：

| 项 | 规定 |
|---|---|
| 可用目录清单 | 运行期清单（`domain/dirs.ts` 的 `listAvailableDirs`）在**末尾**追加 `临时空间/后台产出`，从而进入 `list_dir` 说明文本（`{可用目录}` 占位符的运行期取值）。模型据此可自行 `list_dir` → `read_file` 取回别会话的产出 |
| 注入过滤 | **MUST NOT** 放宽（§10.5 ①）：跨会话产出**仍不自动进上下文**，只由模型**按需**列出与读取 |
| 权限 | **MUST NOT** 新增：产出目录本就在 `FileAccess` 白名单内（顶层是 `临时空间`，`resolveSafe` 对临时空间**不限二级目录**），此前即可读——本次**只是告知**，不改变任何校验 |
| 追加位置 | **MUST** 追加在**末尾**：`{示例路径}` / `{首个目录}` 两个占位符取 `availableDirs[0]`，末尾追加可保证这两处取值**逐字不变**（§1.4 的等价不变式因此不受影响） |

**与文件浏览 API 的口径差异（刻意，MUST NOT "修一致"）**：管理端/前端的文件浏览走 `parseSpaceDir`，口径是"**非数据准备空间不支持二级目录**"——`临时空间/后台产出` 在那条链路上会被判 `400`。两者差异是**有意**的：产出是运行环境的内部产物，只对模型的**内置工具**（`read_file` / `list_dir` / `grep_file`，均经 `FileAccess`）开放，不进管理端文件浏览。

**管理端工具目录不受影响**：`/api/admin/builtin-tools` 仍以 `{可用目录}` **模板形态**呈现（`FR-012`、`SC-014`），MUST NOT 替换为具体取值（`tests/integration/builtin-tools.spec.ts` 已守住该约束）。

---

## §11 R12 — MCP 工具白名单（2026-10-03）

**要解决的问题**：一个 MCP 服务往往暴露几十个工具，而某个数字人只需要其中几个。此前**没有任何"范围"概念**：服务一旦被数字人引用，其全部工具都会进入模型的可规划清单——既让模型在无关工具上分心，也让"这个服务只用来做 X"这种意图无法被表达。

**范围**：这是**服务级**的工具可见范围（所有引用该服务的数字人共享），**不是** agent 级的工具开关（后者是内置工具那一套 `TOOL.json` 的 `enabled`，两者概念不同，本期 MUST NOT 混用）。

### 11.1 配置面（平台权威源）

MCP 服务调用配置新增 `allowed_tools` 字段：

```jsonc
// mcp-services.json（平台侧，admin-backend）
{ "allowed_tools": ["ocr_image"] }        // 该服务只把 ocr_image 挂给数字人
{ "allowed_tools": [] }                   // 存量语义：**不限制**（白名单上线前的记录；物化时不写该字段）
```

| 环节 | 判据 | 非法处理 |
|---|---|---|
| 平台新建（`admin-backend`） | **必填且非空**；元素为非空字符串；trim + 同服务内去重 | `VALIDATION_FAILED`（不留"全部放行"的后门） |
| 平台保存（`PUT`） | **可携带**（2026-10-15 起）：缺省 = 沿用存量，提供 = 全量替换；提供时元素判据同新建 | 空数组 / 形状非法 → `VALIDATION_FAILED`（400），整条请求不生效 |
| 物化（`materialize.ts`） | **非空才写**进 `MCP.json` 的 `servers[].allowed_tools`（对齐 `file_args`/`rules_fields` 口径） | — |
| 运行环境加载期（`agent-instance.ts`） | 必须为数组、元素为非空字符串（重复项静默去重）；**空数组合法**（= 不限制） | 形状非法 → `AgentConfigError`（把 typo 挡在加载期） |
| 装配期（`agent-factory`） | 按白名单过滤该服务的工具表（`infra/mcp-tool-scope.ts`） | — |

### 11.2 语义口径（三条不变式）

1. **缺省 / 空数组 = 不限制**：白名单上线前的存量 `MCP.json` 与平台读取路径同一口径——MUST NOT 把空数组读成"一个工具都不给"（否则一次升级会让所有存量数字人突然无工具可用）；
2. **清单外的工具不进 Agent 工具表**：模型连"有这个工具"都不知道，因此无从调用。这比"调用时拒绝"更彻底（后者会让模型反复尝试、浪费轮次，用户侧还会看到一排失败）；
3. **白名单里已不存在的名字（下架/改名）静默跳过，不报错**：运行期只关心"现在能挂什么"；"白名单失效"是**管理面**的提示（平台详情页用 `missing_tools` 标异常），不在运行期告警。

### 11.3 管理端的呈现义务（与过滤同一份数据）

| 项 | 规定 |
|---|---|
| 详情工具清单 | **只呈现白名单里的工具**（顺序与白名单一致）；`tools` 的截断 MUST 发生在**过滤之后**（否则白名单里排在截断线之后的工具会被误判成"不存在"） |
| 失效提示 | 白名单中不在当前服务清单里的工具名 → `missing_tools`，界面 MUST 在该条目上标异常（下架/改名） |
| 核对前提 | **探测失败时无法核对**：`missing_tools` 恒为 `[]`，只在 `tools_error` 上说明"服务不可达"——MUST NOT 把"核对不了"呈现成"工具不存在" |
| 新建流程 | 先探测（`POST /api/admin/mcp/probe`）→ 勾选（默认不勾选、至少一个）→ 创建；**连不上即创建失败且不落盘**（避免留下"没有工具范围"的服务） |

### 11.4 兼容性与回滚

- **存量零变化**：`allowed_tools` 缺省 / 空 = 不过滤，行为与改造前**完全一致**；平台读取历史记录时把缺省收敛为 `[]`；
- 回滚：删掉该字段的物化与过滤即回到改造前行为（`MCP.json` 出现 `allowed_tools` 时旧版运行环境会忽略它——`agent-instance` 对未声明的键不报错）。

**可测性**：白名单过滤是纯函数（`scopeToolsByAllowlist`），单测覆盖"命中过滤 / 缺省与空 = 不限制 / 名字不存在时静默跳过"；平台侧另覆盖"新建必填非空、`PUT` 拒改、详情过滤与 `missing_tools` 判定"。

---

## §12 R13 — MCP 请求头（2026-10-08）

**要解决的问题**：本体侧「自建发布」出来的 MCP 服务（动态容器）**要求调用方带访问令牌头**（`X-MCP-Token`），缺了直接 **401**。而平台的调用配置此前**没有任何"请求头"的概念**——管理员在本体侧拿到的连接片段是 `{"mcpServers":{…,"headers":{"X-MCP-Token":"…"}}}`，在数字人平台里却无处安放：新建流程第一步要"先连上"，连不上就创建失败，于是这类服务**根本登记不进来**。

**范围**：这是**服务级**的连接凭据（所有引用该服务的数字人共享），与数字人设计态无关。

### 12.1 配置面（平台权威源）

MCP 服务调用配置新增 `headers` 字段（`{头名: 值}`）：

```jsonc
// mcp-services.json（平台侧，admin-backend）
{ "headers": { "X-MCP-Token": "6UuE8_4nY683gZ13rNQbHDCfxgMgEF3Z" } }   // 明文存储（服务要按原样发送）
{ "headers": {} }                                                       // 不需要令牌（缺省语义；物化时不写该字段）
```

| 环节 | 判据 | 非法处理 |
|---|---|---|
| 平台新建/保存（`admin-backend`） | 头名合法（RFC 7230 token）、大小写不敏感下不重复、值为**单行非空字符串**、**非掩码形态**；头名与值两端 trim | `VALIDATION_FAILED`（含"把掩码当值提交"的情形） |
| 平台保存（`PUT`）语义 | **缺省 = 沿用存量**（不携带该字段即不动它）；**提供 = 全量替换**（`{}` 清空） | — |
| 物化（`materialize.ts`） | **非空才写**进 `MCP.json` 的 `servers[].headers`（对齐 `file_args`/`rules_fields`/`allowed_tools` 口径） | — |
| 运行环境加载期（`agent-instance.ts`） | 与平台保存期**同一判据**（对象、头名合法、值单行非空、大小写不敏感下不重复）；**空对象合法**（= 不带请求头） | 形状非法 → `AgentConfigError`（把 typo 挡在加载期） |
| 建连（`mcp-manager.ts`） | `StreamableHTTPClientTransport(url, { requestInit: { headers } })`——与平台探测/测试路径**同一写法**，避免"平台测通、运行期连不上" | 空对象不传该选项（保持既有行为） |

### 12.2 凭据纪律（三条不变式）

1. **明文只存在于两处**：平台设计态磁盘与运行环境的 `MCP.json`（信任边界与 `agent-backend/.env.local` 同级，都是本机私产）。**任何响应都不回明文**——详情/新建/保存响应一律回**掩码**（`6UuE…F3Z`；短值整串掩掉），列表只回 `has_headers` 布尔量；
2. **掩码不可当值用**：界面上拿到的是掩码，若原样提交回来等于把令牌换成 `6UuE…F3Z`——症状是一串 401 且几乎无法自查。故**保存期直接拒绝**并给出可读原因，界面侧也在本地拦一道；
3. **不携带 ≠ 清空**：`PUT` 不带 `headers` 即沿用存量，界面只在管理员**显式编辑/显式清空**时才带该字段（三态：查看 / 编辑 / 清空）。令牌轮换是常态，所以与白名单相反——**允许修改**。

### 12.3 管理端的呈现义务

| 项 | 规定 |
|---|---|
| 详情 | 回显**掩码**（形如 `{"X-MCP-Token":"6UuE…F3Z"}`，**每个值都掩**——平台无从判断哪个头是凭据，按"保守即安全"一律掩掉）；编辑态**不预填**（真值不回显，改就得整段重填） |
| 列表卡片 | 只给 `has_headers` 布尔量并标「需请求头」徽标；MUST NOT 展示任何值 |
| 测试（`POST …/test`） | `headers` 缺省 = **按已保存的请求头连**（界面手上只有掩码，否则"改完地址点测试"会被与配置无关的 401 挡住）；回显的 `target` MUST NOT 含请求头 |
| 探测（`POST /api/admin/mcp/probe`） | 接收 `headers`（未登记的新目标没有"存量"可沿用，缺省即空）——否则带令牌的服务在新建第一步就过不去 |
| 创建硬门槛 | 门槛校验（"先连上"）同样带请求头：连不上即创建失败且不落盘 |

### 12.4 兼容性与回滚

- **存量零变化**：`headers` 缺省 / 空 = 不带请求头，行为与改造前**完全一致**；平台读取历史记录时把缺省收敛为 `{}`（脏值逐项丢弃，不让一条坏数据把整个服务打成不可读）；
- 回滚：删掉该字段的物化与 `requestInit` 注入即回到改造前行为（`MCP.json` 出现 `headers` 时旧版运行环境会忽略它——`agent-instance` 对未声明的键不报错）。

**可测性**：运行侧用**真实 HTTP 桩服务器**断言"请求头确实上了线路"（不 mock SDK：少传一次的症状就是一串 401）；平台侧覆盖"新建/保存/详情/测试/探测"五条路径 + "掩码即 400" + "明文不出现在任何响应里"。

---

## §13 R14 — 物化契约版本化与演进策略（2026-10-08 登记，**未实施**）

### 13.1 问题（现状缺口）

物化产物（`MCP.json` / `TOOL.json` / `SOUL.md` / `scenario.json`）、两个只读端点响应与 SSE 事件**都没有版本字段**：写方在 `admin-backend/src/domain/deploy/materialize.ts`、读方在 `agent-backend/src/domain/agent-instance.ts`，二者各按注释约定解析同一份数据，**没有共享 schema**。

而 `agent-instance` 对**未声明的键不报错**——本文件 §12.4 正是把它当作回滚依据（"旧版运行环境会忽略它"）。同一特性在"向后兼容"时是优点，在"契约演进"时就变成**静默误读**：旧运行端遇到新字段直接忽略，用户以为生效了。

**后果**：任何一次格式演进都要求"平台与运行端同时升级 + 全量重启"，中间态不可控、不可回滚。

### 13.2 目标方案

| # | 规定 |
|---|---|
| 1 | 物化产物 MUST 携带 `schema_version`（整数，自 `1` 起）；**无该字段 = v0**，按改造前规则解析（存量零变化） |
| 2 | 运行端 MUST 支持"当前版本 + 前一版本"的读取窗口；遇到 `schema_version` **高于**自身支持的最大值时 MUST **拒绝加载该数字人并告警**（建议错误码 `AGENT_SCHEMA_UNSUPPORTED`），MUST NOT 半解析 |
| 3 | 两个只读端点（`GET /api/builtin-tools`、`GET /api/mcp-call-stats`）响应 MUST 新增 `schema_version`（新增可选字段，旧消费方忽略即兼容） |
| 4 | SSE 事件 MUST 新增事件级版本 `v`（与 `SsePayload` 定义同批） |
| 5 | 演进规则三条：①**新增**字段一律可选且 MUST 有缺省语义；②消费方 MUST 忽略未知字段（**版本字段除外**）；③**破坏性变更** MUST 升 `schema_version`，且 MUST 至少保留前一版本的读取路径一个发布周期 |

### 13.3 兼容性与回滚

- **存量零变化**：无 `schema_version` 的产物按 v0 解析，行为与改造前**完全一致**；
- **回滚**：删除版本判定即回到"无版本"行为。但需注意反向组合——**平台已升版本、运行端回滚**时，依 §13.2 第 5 条第 ③ 项的兼容窗口，v1 产物 MUST 在 v0 语义下仍可被安全解析。

### 13.4 不变式（MUST 由单测守住）

①无版本字段 → 解析成功且行为与改造前一致；②高于支持范围 → 拒绝 + 告警（**不加载**）；③未知字段被忽略且不导致解析失败（版本字段除外）。

---

## §14 R15 — 配置指纹与凭据硬化（2026-10-08 登记，**未实施**）

### 14.1 配置指纹改为内容摘要（**加严 `FR-034`**）

- **现状**：`agent-backend/src/domain/config-fingerprint.ts` 以 `size:mtimeMs` 作为关键文件（`SOUL.md` / `TOOL.json` / `MCP.json` / `scenario.json`）的指纹；
- **风险**：尺寸相同 + 时间戳未变（同秒内修改、保留时间戳的同步方式、文件系统时间精度不足）→ 判定"未变化" → **静默沿用旧配置**，与 `FR-034`「新对话立即使用新配置」直接冲突；
- **目标**：指纹 MUST 由这 4 个文件的**内容摘要**（sha256）计算。成本可忽略（4 个小文件），且仓库已有 sha256 用法可复用（本体导入的 `ontology_hash` 字段）。
- **2026-10-13 登记**：`scenario.json` 新增 `data_prep_uploads` 键后仍是同一份指纹输入文件；`data_prep_uploads` 按候选枚举固定顺序归一，保证"同一勾选集"不产生字节差异（避免无谓的实例重建）。

### 14.2 物化文件权限

含明文凭据的物化产物（`MCP.json`，见本文件 §12.1）MUST 以 `0600` 落盘；其所在目录 MUST NOT 因部署而被放宽权限。

### 14.3 签名直链密钥的生命周期

| 项 | 规定 |
|---|---|
| 读方向 | `GET /api/files/raw?u=&p=&exp=&sig=`（MCP 服务回源下载文件） |
| 写方向 | `POST /api/files/put?u=&d=&exp=&sig=`（异步工具的后台产出回写） |
| 有效期 | 读方向 24h（`DEFAULT_TTL_MS`）、写方向 **12h**（`DEFAULT_PUT_TTL_MS`，2026-10-17）；两方向**共用密钥**、payload 形状刻意不同，以防"读签名"被用于写 |
| 生产形态 | `FILE_SIGN_SECRET` 缺失 MUST 拒绝启动，并打印生成方式（如 `openssl rand -hex 32`） |
| 非生产形态 | MAY 生成临时密钥，但 MUST 打印**显式告警**（重启将使已发出的链接全部失效） |
| 失效窗口 | 密钥若随重启变化，"重启前发出、重启后使用"的链接 **100% 验签失败** → 表现为工具调用失败与**后台产出丢失**，且日志不会指向"密钥已变" |

**现状实证（2026-10-08）**：`agent-backend/.env`（**入库**配置）**无** `FILE_SIGN_SECRET`；`agent-backend/.env.local`（**gitignore**）有且非空（64 字符）。即"密钥有效"依赖一份**不入库的本地文件**——换机、或纯用入库配置部署，即退化为随机密钥。

### 14.4 清理判据

临时空间与后台产出的过期判定 MUST NOT 依赖 atime；MUST 改为在读取时记录最近访问时间（touch sidecar，或写入 `last_accessed_at`）。

> **⚠ 待实测**：需先确认本机挂载方式（`docker-compose.yml` 的 bind mount）下 atime 是否更新，再决定本条是"修缺陷"还是"加保险"。

---

## §15 R16 — 跨服务可追溯标识（2026-10-08 登记，**未实施**）

- **标识**：以"一轮运行"的 id 作为 `trace_id`；
- **贯通路径**：对话前端 → 运行端（结构化日志字段 + SSE 事件字段）→ MCP 服务调用（请求头 `X-Trace-Id`）→ 文件回源下载 → 平台侧只读观测（`admin-backend` 透传）；
- **规定**：新增字段/请求头 MUST 可选，缺失时 MUST NOT 影响既有行为，运行端 MUST NOT 因缺失该头而拒绝请求；
- **收益**：把"这一步为什么慢 / 为什么失败"从"按时间戳猜"变为"按标识串"；**零新增依赖**。

---

## §16 R17 — 下一步动作提示（2026-10-12，特性 `007-next-action-hints`）

**背景**：每一轮回答结束后，用户常需要"下一步做什么"。本改动让运行环境在轮末**额外生成 1~3 条可点击的任务提示**，点击即以该提示词发起下一轮；提示词对用户可见，**关联工具只作隐藏引导回传**（与 004 的"问题实例"同一通道）。

### 16.1 配置面（数字人级，SOUL.md frontmatter）

| 键 | 类型 | 缺省 | 语义 |
|---|---|---|---|
| `next_action_hints` | `boolean` | `false` | 是否为本数字人生成并下发下一步动作提示 |
| `next_action_hints_count` | `number` | `3` | 开关开启时每轮最多几条提示（`1~6`；与开关同进同出，仅开启时写） |

- **fail-closed**：开关键缺失、类型不符、YAML 非法、`SOUL.md` 读不出来 → 一律按 `false` 处理（可选告警）。**理由**：开关只影响"要不要多发一次模型调用"，任何不确定性都应收敛到"关"；
- **条数收敛式**：`next_action_hints_count` 缺省/非整数/越界/读不出 → 收敛到 `3`（条数只是"生成几条"的上限，读不到按缺省走，不必关到 0）；
- **仅开关 `true` 时写这两个键**：关闭态与"从未配置"的产物**逐字一致**（平台未搭配的内容不在运行环境残留）；开关判定用严格相等（`=== true`），`"true"`、`1` 一类 YAML 值不算开；
- 开关是**数字人级**且随部署整体覆盖（同 R7 的数字人级配置口径）；管理端字段（类型、必填性、校验口径、响应恒有该键）见 `contracts/admin-api.md` §5.3；
- **对模型行为零影响**：开关不进正文，开 / 关两态 System Prompt 逐字一致（`FR-035`，由 `tests/integration/soul-switch.spec.ts` 守住）。
- **与「任务规划」互斥**（2026-11-30）：`next_action_hints` 与 `task_planning`（任务规划，特性 `028-task-planning`）不得同时为真。运行环境以**任务规划优先**——规划开启时本开关整体不生效：既不追加收尾指令，也不产卡片（存量已部署 SOUL.md 两个键同存时同样按规划优先处理）。平台侧只物化其中一个键（管理端口径见 `contracts/admin-api.md` §5.3 与 `specs/028-task-planning/spec.md` FR-038）。

### 16.2 生成（运行环境侧，非契约面）

- **时机**：`done` 广播**之后** fire-and-forget，**不阻塞主链路**；失败/超时（上限 **5s**、最多 1 次尝试）一律静默降级为"本轮无建议"；
- **素材**：本轮用户输入 + 回答正文节选（上限 1500 字）+ 本轮已调用工具 + 本轮可用工具清单；
- **合规过滤**：提示词 MUST 全中文且 ≤ 50 字；命中任一可用工具名（内置名 / MCP 暴露名 `{server}__{tool}`）或含 `snake_case` / `kebab-case` / `CamelCase` 标识符 token 的条目**丢弃**；
- **工具引用越界**：只丢该引用；**裁剪后已无有效引用的条目整条丢弃**（2026-10-14 修订，见 §16.8 —— MUST NOT 下发"无工具卡片"）；
- **隐藏引导**：由运行环境按关联工具铸造，**指明本轮要调用的工具 + 其用途摘要**；长度 ≤ 500 字，**超长截断、MUST NOT 置空**（2026-10-14 修订，见 §16.8）。

### 16.3 存储（会话级单快照）

- 落点：`users/{uid}/user-data/threads/{tid}/next-actions.json`（**会话级单份**，只保留最新一轮）；
- 写：**临时文件 + 原子替换**（MUST NOT 出现半个文件被读到）；写失败保留旧快照；
- **MUST NOT 写"空快照"**：0 条建议 = 无快照文件（否则"有文件"与"有建议"两种语义会混淆）；
- 清空：新一轮开始即清空（与轮末写入共用同一 per-thread 串行链，保证"第 N 轮写入 → 第 N+1 轮清空"的顺序）。

### 16.4 端点

`GET /api/threads/{id}/next-actions`（只读）

**响应（200）**：

```json
{
  "message_id": "m-1",
  "actions": [
    {
      "prompt": "按交付日期梳理这批订单的风险",
      "tools": [{ "kind": "mcp", "service": "erp", "name": "query_order", "exposed_name": "erp__query_order" }],
      "guidance": "本轮请优先使用以下工具完成任务：erp__query_order"
    }
  ]
}
```

- `message_id`：快照归属的 assistant 消息 id；**无建议时为 `null`**，此时 `actions` MUST 为空数组；
- `actions`：1~N 条（N = 该数字人 `next_action_hints_count`，缺省 3），形状与 004「问题实例」**完全一致**（前端复用同一类型与同一枚卡片）；
- **空态一律 200**：无快照 / 0 条 / 失败轮 / 中断轮 / 开关关闭 / 快照损坏或超限（64KB）→ 均为 `{ "message_id": null, "actions": [] }`；
- **双判据**（同时满足才下发）：① 快照归属数字人的 `next_action_hints` 为开；② 快照归属数字人 = 当前选中数字人（防跨数字人引导越权）；
- 他人会话 → **404 `THREAD_NOT_FOUND`**（与 `GET /api/threads/{id}` 同码）；
- `Cache-Control: no-store`；P95 时延 ≤ 500ms（20 次采样）。

### 16.5 不变式（MUST 由单测守住）

1. 生成 MUST NOT 阻塞或改变 `done` 的广播时序与本轮回答/工具记录的落盘（挂起生成时断言本轮正常结束）；
2. 开关关闭时 MUST NOT 发起任何模型调用、MUST NOT 入链；
3. 提示词 MUST NOT 含任何工具标识符（`tools` 与 `guidance` 均不出现在用户可见文本里）；
4. 卡片 MUST NOT 进入消息历史（详情接口与历史轮次零变化）；
5. 快照损坏/超限 MUST 降级为"无建议"（200 空）+ 结构告警，MUST NOT 变成 5xx；
6. `clear` 与 `trigger` MUST 同链有序（否则过期快照会被写回）。

### 16.6 兼容性与回滚

- **对既有端点**：`GET /api/threads/{id}`、历史接口、SSE 事件**零变更**；
- **对既有数字人**：不写 `next_action_hints` 即完全不启用（零变化）；回滚只需删除该行或置 `false`（已落盘快照因判据①立即停止下发）;
- **前端**：新增只读拉取（轮末窗口 [0, 1500, 3500, 6000] ms，末次晚于 5s 生成上限），失败静默；卡片位置、样式与 004 问题实例同源。

### 16.7 修订（2026-10-12）：Tail Protocol（见 `specs/007-next-action-hints/revision-tail-protocol.md`）

卡片生成机制由「`done` 后独立 LLM 调用」重定义为「**回答流末尾 `<next_actions>` 哨兵块 + 轮末同步定稿**」，契约随之修订：

- **SSE `done` 事件新增可选字段 `next_actions`**（形状 = §16.4 快照下发形态；无卡片时字段缺省）。此前的"SSE 事件零变更"声明就此**作废**——这是唯一的事件面变更，且为**新增可选字段**，旧消费方忽略即兼容；
- **`GET /api/threads/{id}/next-actions` 路径与响应形状零变更**，语义修订：**删除双判据**（§16.4 的"双判据"条款与 §16.6 的"判据①立即停止下发"作废）——生成侧已由提示词装配期的开关门控，读取侧快照在即下发，**切换数字人后卡片不消失**；
- **不变式修订**：§16.5 之 1/2/6 作废（独立调用、入链机制已删除），代之为：① 尾部块内容对用户 MUST 完全不可见（SSE content 逐字 = 落盘正文）；② 历史 jsonl 的 assistant 正文 MUST NOT 含尾部块；③ 卡片 token 计入本轮 `usage`（同流产出）；
- **快照数据形状零变更**：存量 `next-actions.json` 无需迁移；单快照覆盖写、轮开始 `clear`、64KB 上限等存储口径不变；
- **前端**：轮末拉取窗口与代次机制删除；卡片随 `done` 直推；新增会话选中时**一次性**恢复拉取（刷新后最新卡片不消失）。

### 16.8 修订（2026-10-14）：卡片强制绑定工具

**背景**：无工具绑定的下一步建议会退化为开放式闲聊式指令，实际使用中出现大量与数字人能力无关的"奇怪指令"。
用户口径：**下一步建议必须绑定工具、直接指明调用什么工具完成什么任务；没有关联到具体可用工具就不下发该条卡片。**

| 项 | 修订 |
|---|---|
| 生成（提示词） | 尾部指令 MUST 要求每条建议关联 **1~2 个**清单内工具，且建议本身是"该工具能完成的具体任务"；关联不到则**不输出该条**；一条都没有则输出 `{"actions":[]}`。**无可用工具的轮次 MUST NOT 追加尾部指令**（等价关闭：省 token、不产生"条目全部不合规"告警） |
| 定稿（硬门禁） | 白名单裁剪后**有效引用为空 → 整条丢弃**（取代 §16.2 旧条款"只丢引用、保留卡片文本"）。本轮全部条目被丢弃 = 本轮 0 条（`{message_id:null, actions:[]}`，200 而非错误） |
| 引导文案 | 由关联工具铸造，**指明本轮要调用的工具 + 其用途摘要**；长度 ≤ 500 字，**超长截断、MUST NOT 置空**（置空会让"必须绑定"在下一轮失效）。首屏"问题实例"的引导文案与行为**零变更**（不强制 starters 绑定工具） |
| 读取侧 | 存量 `next-actions.json` 中无有效工具引用的条目按**同一判据**过滤（唯一实现） |
| 端点 / 字段形状 | **零变更**（路径、结构、字段名与可选性均不变）；`guidance` 由"可为空串"收紧为"恒非空"，空串仅作防御性兼容 |
| 能力边界 | **强提示而非强制**：不引入 Function Calling、不预置工具参数、不改变工具权限；本轮是否真的发起调用仍由模型在工具循环中决定 |
| 可观测（原则九） | 定稿告警 MUST 区分 `no_tools`（模型未给工具）与 `tools_out_of_scope`（引用越界被裁空），并带丢弃条数 |
| 同步落点 | `specs/007-next-action-hints/`：`spec.md`（FR-009 / FR-024 / SC-012 / 修订记录）、`data-model.md` §3、`contracts/next-actions-api.md` §1.2/§5/§6、`revision-tail-protocol.md` §1 非目标 + §11、`tasks.md` 同步记录 |

**前端影响：无**（类型定义与渲染链路不变）。**回滚**：恢复 §16.2 旧口径并撤下 FR-009 即可，无数据迁移。

---

## §17 R18 — 每轮注入当前时间（2026-10-14）

**背景**：模型此前**不知道当前时间**（全仓无任何时间注入）。凡涉及"今天 / 本月 / 是否已逾期 / 距交付还有几天"的问题，只能靠猜或反问用户，直接影响排产、交付风险这类时效性任务的正确性。

### 17.1 注入口径

| 项 | 值 |
|---|---|
| 段文本 | `【当前时间】2026-10-14 15:30:45（周三，UTC+08:00）` |
| 位置 | `systemExtra` 内：**后台产出段之后、`guidance` 之前**（`guidance` 仍是最后一段，保持"本轮指令紧邻用户消息"） |
| 时区 | 运行环境**本地时区**，并**显式标注** `UTC±HH:MM`。容器若为 UTC，模型仍可据此正确换算；**需要固定北京时间请给运行环境设 `TZ=Asia/Shanghai`**（无需改代码） |
| 粒度 | 精确到**秒** |
| 频率 | **每轮现算**（同一轮内稳定；同一会话的相邻两轮不同） |
| 去向 | 仅 `systemExtra`；MUST NOT 进 messages、MUST NOT 落盘、MUST NOT 进历史 |
| 生产者 / 消费方 | `domain/message-format.formatCurrentTime`（格式化整段）→ `run-manager.buildPrompt` 读时钟后传入 → `domain/prompt-builder.buildPromptMessages` 按位置拼装（**纯函数，时钟由调用方注入**，不读系统时钟） |

### 17.2 与既有不变式的关系（唯一被修订的一条）

- §10 的「空段不占位 / 无内容时该段长度为 0」**继续对摘要段、后台产出段生效**，空态行为零变化（原并列的"外置结果索引段"已于 2026-11-07 删除，工具结果只进 messages）；
- 因时间**恒注入**，`systemExtra` 在正常轮次**不再可能是 `undefined`** —— 这是本次唯一的契约口径变化；
- 002 `TR-22`（投影确定性 / 不破坏前缀缓存）修订为：**除 `【当前时间】` 段外**逐字节确定。时间置于 `guidance` 之前 ⇒ 其变化不波及任何更早的段，也不落到 messages；缓存收益损失只限 `guidance` 段（而 `guidance` 多数轮为空 ⇒ 时间即为末段，损失趋近于零）；
- 002 新增 `TR-29` 固化本口径。

### 17.3 兼容性与回滚

- 端点、SSE 事件、响应结构、`history.jsonl`、用户消息气泡 **零变更**；
- 前端 **零改动**；管理台 **零改动**（无新配置字段）；
- 回滚：撤掉 `prompt-builder.ts` 里的该段拼装即可，无数据迁移、无配置残留；
- 已知副作用（有意为之）：System Prompt 每轮变化 ⇒ provider 端 prompt 前缀缓存只在"时间点之前"的部分命中。这正是把该段放在靠后位置的原因。

---

## §18 R19 — 用户数据按数字人隔离（2026-10-14，特性 `009-agent-data-isolation`）

**规格**：[`specs/009-agent-data-isolation/spec.md`](../../009-agent-data-isolation/spec.md) | **契约细节**：[`contracts/api-delta.md`](../../009-agent-data-isolation/contracts/api-delta.md) | **数据模型**：[`data-model.md`](../../009-agent-data-isolation/data-model.md)

### 18.1 路径根：数据域下移到数字人一级

| 类别 | 改前 | 改后 |
|---|---|---|
| 数据准备 / 共享空间 / 临时空间 | `users/{uid}/user-data/{空间}` | `users/{uid}/user-data/{数字人}/{空间}` |<!-- 2026-11-18 起作废（025）：共享空间下线，迁移条目只剩 数据准备 / 临时空间 -->
| 会话 | `users/{uid}/user-data/threads/{tid}` | `users/{uid}/user-data/{数字人}/threads/{tid}` |
| 数字人配置（不变） | `users/{uid}/agents/{agent}/` | `users/{uid}/agents/{agent}/`（平台唯一写入位置） |

- 用户的 `user-data/` 一级下**只有数字人目录**；平台对 `users/{uid}/user-data/**` **零创建、零写入、零删除**（`FR-005`／`FR-028`／`SC-012`）。
- 骨架（三空间 + `threads`）由运行环境在**选中数字人时惰性创建**（幂等），不再依赖进程启动期预建。

### 18.2 作用域与错误码

- 作用域＝**服务端当前选中数字人**（按用户维度记录）。客户端传参一律无效：`POST /api/threads` 的 `agent_name` 只用于**一致性告警**（不一致时落 `warn` 并以服务端为准，仍 `201`），`GET /api/threads` 的 `agent_name` 查询参数**退出作用域**（传了就忽略）。
- **新增错误码 `AGENT_NOT_AVAILABLE`（409）**：已选中但该数字人已不可用（配置目录不存在或配置不完整、未被平台关联）。文案 MUST 可读且可执行（例如"该数字人已不可用，请重新选择"）；**MUST NOT** 自动清空选中态（由用户显式重选）。`AGENT_NOT_SELECTED`（409）语义不变。
- 跨数字人的会话/文件访问：会话详情与续聊/改名/删除一律 `404 THREAD_NOT_FOUND`（与"不存在"**同形**，不泄露存在性）；文件目录参数越界为 `403 UPLOAD_DIR_FORBIDDEN`（一级不是三空间之一）或 `400 VALIDATION_FAILED`（穿越、绝对路径、非法字符）。
- 拒绝与降级 MUST 落结构化日志：`event=agent.scope.unavailable`（含 `user_id` / `agent_name` / `route` / `reason`）、`event=dir.validation.rejected`（含 `user_id` / `agent_name` / `dir` / `status_code`）。

### 18.3 `select` 的幂等副作用

`POST /api/agents/{name}/select` 成功后按顺序（**顺序不可颠倒**）执行两件幂等的事：

1. `migrateUserDataLayout`：把该用户"用户级共享"的存量数据搬到归属数字人目录（归属判定：①当前选中→②清单唯一→③名称升序第一；清单为空则原地保留并告警）；
2. `ensureAgentDataDirs`：补齐该数字人的三空间与 `threads/` 骨架。

两者对同一输入重复执行结果一致（幂等），失败项保持原状并在下次触发时重试。

### 18.4 迁移日志事件名（结构化审计）

| 事件 | 级别 | 关键字段 |
|---|---|---|
| `data.migration.start` | info | `uid`、`entries`（待迁一级条目数） |
| `data.migration.owner` | info | `uid`、`owner_agent`、`reason`（`current`/`single`/`first`）、`candidates` |
| `data.migration.moved` | info | `uid`、`owner_agent`、`entry` |
| `data.migration.rescued_empty_target` | info | `uid`、`owner_agent`、`entry`（目标同名项为空目录，直接搬入） |
| `data.migration.skipped` | warn | `uid`、`owner_agent`、`entry`、`reason=target_exists`（目标非空：不合并、不覆盖） |
| `data.migration.blocked` | warn | `uid`、`reason=no_available_agent`（原地保留，待有数字人后重试） |
| `data.migration.error` | error（`alert: true`） | `uid`、`owner_agent`、`entry`、`reason`（如 `EXDEV`）；该项保持原状，MUST NOT 降级为复制 |
| `data.migration.done` | info | `uid`、`owner_agent`、`moved_count`、`skipped`、`failed` |

### 18.5 会话语义变更

- 「新建对话」＝**视图态**空对话：MUST NOT 调创建接口；会话由**首条消息**创建（`FR-010`）。
- `GET /api/threads` 只返回**有消息**的会话（空对话是视图态，不落盘呈现，`FR-016`）。
- 切换数字人后 MUST 立即进入新的空对话视图（前端 `onSwitched`：`startNew` → 重取列表 → 重取文件空间）；**当前对话已有消息**或**一轮回答进行中**时切换入口 MUST 不可用且给出可读原因（`FR-015`）。

### 18.6 兼容性与回滚

- SSE 事件名、`history.jsonl` 行结构、`meta.json` 结构（新增 `agent_name`，读取时**以目录作用域为准**，存量缺字段可正常读取）**零变更语义**；
- 存量数据由**一次性迁移**处理（逐项 `rename`，可中断续跑、幂等）：`user-data/` 一级存在非数字人条目才算待迁移；
- 回滚：恢复旧路径工厂实现 + 手动把 `user-data/{数字人}/**` 移回 `user-data/**`（迁移是纯改名的逆操作）；改前数据备份位于 `agent-backend/.opt-agent.backup-20261014/`；
- 已知副作用（有意为之）：切换数字人后原会话不再可见（须切回该数字人）；这是隔离的**目的**而非缺陷。

---

## §19 R20 — LLM 调用的有界重试与失败可诊断（2026-10-15，特性 `002-conversation-runtime` 增量）

**规格**：[`specs/002-conversation-runtime/spec.md`](../../002-conversation-runtime/spec.md) §4.10（`TR-53`~`TR-58`） | **计划**：[`plan.md`](../../002-conversation-runtime/plan.md) §17~§20 | **任务**：[`tasks.md`](../../002-conversation-runtime/tasks.md)

**来源**（实踩 2026-10-15）：本机连续 **3** 次失败轮全部是 DeepSeek `503 Service is too busy`、耗时 **318~440ms**（即"首字节之前就失败"）；`pi-ai` 的 `retryProviderRequest` 已支持重试（含退避、`x-should-retry`、`Retry-After`），但其 `maxRetries` 默认 **0** 而运行环境两条调用路径都没传 → **重试一次也没有发生**；上游原文（含 `request_id`）只落在该会话自己的 `history.jsonl`，应用日志与前端都看不到原因。

### 19.1 重试口径（不改任何端点行为）

| 项 | 值 | 说明 |
|---|---|---|
| 实现 | `pi-ai` 的 `retryProviderRequest`（`openai-completions` 适配器在 `chat.completions.create(...).withResponse()` 外层调用） | 运行环境**不自建**退避/重试（原则二"同一职责只有一处实现"、原则六"用平台原生能力"） |
| 可重试判据 | `x-should-retry: true` 优先；否则 无状态码 / `408` / `409` / `429` / `≥500` | 由 `pi-ai` 判定，本契约不重复定义 |
| 次数 | `LLM_MAX_RETRIES`（默认 **2**，首次调用不计）→ 总尝试 ≤ **3** | 有界（原则九） |
| 单次等待上限 | `LLM_RETRY_MAX_DELAY_MS`（默认 **15000**）：上游要求的退避超过该值即**立即失败**（不静默长等） | 同上 |
| 中断 | 退避睡眠可被请求 `AbortSignal` 打断：用户点「停止」→ 立刻停止，按 `ABORTED` 收尾 | 中断语义不变 |
| 重试时机 | **仅在响应到达之前**（首字节前）；正文已产出后的失败**不重试**（避免重复正文） | 半截回答与已成功的工具记录仍按既有口径保留/落盘 |
| 单请求超时 | 沿用 `pi`/OpenAI SDK 默认（**10 分钟**）；本次**不设** `timeoutMs` | 对流式长回答，SDK 的 `timeout` 会连同正文读取一起截断（登记为已知口径） |

### 19.2 失败分类（新增流级错误码）

| 错误码 | 判定（分类器顺序） | 前端文案口径 | 是否 `alert` |
|---|---|---|---|
| `LLM_UNAVAILABLE` | 上游 `5xx`（含 `503 Service is too busy`）与 `408` | "模型服务暂时不可用（上游 503），已自动重试仍未成功，请稍后重试" | 否 |
| `LLM_RATE_LIMITED` | `429` | "模型调用过于频繁（上游 429），请稍后重试" | 否 |
| `LLM_INSUFFICIENT_BALANCE` | `402` | "模型账户余额不足，请联系管理员充值" | **是** |
| `LLM_UNAUTHORIZED` | `401` / `403` | "模型凭证无效或无权限，请联系管理员检查 API Key" | **是** |
| `LLM_CONTEXT_TOO_LONG` | `400` 且报文含上下文长度特征（`context length` / `maximum context` / `too long` / `token`） | "本轮上下文过长，请精简输入或新开会话" | 否 |
| `LLM_ERROR` | 其余（无状态码 / 报文不可解析 / 400 其它） | "请求失败，请稍后重试"（**兜底，语义不变**） | 否 |
| `ABORTED` | 用户中断（`pi` 的 `reason === 'aborted'`） | 既有中断文案（**不变**） | 否 |

判定实现**唯一**：`agent-backend/src/domain/llm-error.ts` 的 `classifyLlmFailure()`（状态码优先 → 文案兜底 → 错误体取 `type` / `request_id`；失败即省略字段，绝不抛错）。

### 19.3 `error` 对象的诊断字段（向后兼容新增）

`POST /api/threads/{id}/messages` 的 SSE `error` 事件与失败轮 `history.jsonl` 行（以及 `GET /api/threads/{id}` 的消息项）中的 `error` 对象：

```ts
error: {
  code: string;              // §19.2 的取值；既有取值不受影响
  message: string;           // 后端原始文案（前端不展示，D13/V-12 不变）
  upstream_status?: number;  // 上游 HTTP 状态码（如 503）
  upstream_type?: string;    // 上游错误类型（如 service_unavailable_error）
  request_id?: string;       // 上游请求 id（向 provider 报障用）
}
```

- 三个字段**有才写、缺省不写 `null`**；旧前端忽略未知字段（**向后兼容**）；
- **MUST NOT** 下发上游响应体原文；
- SSE **事件类型集合不变**（无新增事件类型）。

### 19.4 结构化日志（原则九）

| 事件 | 级别 | 关键字段 |
|---|---|---|
| `llm.call.failed` | `warn` | `code`、`upstream_status`、`upstream_type`、`request_id`、`provider`、`model`、`message`（截断 ≤500 字符）、`duration_ms`，并带既有 `user_id` / `thread_id` / `agent_name`；`LLM_INSUFFICIENT_BALANCE` / `LLM_UNAUTHORIZED` 额外带 **`alert: true`** |

- 未装配 logger 时**不抛错**（沿既有"日志不致命"口径）；
- "流无终结事件"分支（`run-manager` 的 `LLM 流异常结束`）沿用 `LLM_ERROR`，且**不编造**诊断字段（无上游报文可解析）。

### 19.5 不变式（MUST 由单测守住）

1. `LLM_MAX_RETRIES=0` ⇒ 每个请求只发一次（可回退到既有行为）；`=2` 且连续两次 `503` ⇒ 假 provider 上**恰好 3 次**调用后成功；
2. 不可重试错误（`400` / `401`）**不重试**（调用次数 = 1）；
3. 重试等待期间 `abort` ⇒ 不再发起新请求，错误码为 `ABORTED`；
4. 同一输入报文在**两条路径**（直聊 `streamChat` / 工具循环 `createStreamFn`）产出**同一个错误码**（分类唯一实现）；
5. 失败轮落盘行的 `error` 与 SSE `error` 事件的 `error` **同形**（同一份诊断字段）；
6. 既有 `LLM_ERROR` / `ABORTED` 语义与"失败轮落盘（`status:'failed'` + `error` + `usage` + 工具记录）"逐字不变。

### 19.6 兼容性与回滚

- **兼容**：SSE 事件集合、`history.jsonl` 行结构（仅 `error` 对象可多三个可选字段）、端点请求/响应的其余字段、前端类型（`ErrorInfo` 加可选字段）**全部向后兼容**；
- **回滚**：把 `LLM_MAX_RETRIES` 设为 `0` 即回到"不重试"；诊断字段与其日志可独立保留（不影响旧前端）。

---

## §20 R21 — MCP 预热与发送前就绪门（2026-10-18，特性 `002-conversation-runtime` 增量）

**规格**：[`specs/002-conversation-runtime/spec.md`](../../002-conversation-runtime/spec.md) §4.11（`TR-59`~`TR-63`） | **任务**：[`tasks.md`](../../002-conversation-runtime/tasks.md) T086~T090

**背景**：实例**惰性创建**（只有发消息才建），状态端点只读池 → 新登录 / 切换数字人 / 空闲回收后 `unknown`（灰）恒久；此前唯一激活方式是发一轮对话。更实质的是：建连 fire-and-forget，而工具装配按 `isAvailable` 过滤 → **首轮可能静默缺少 MCP 工具**，随后状态才变绿。

### 20.1 新增端点

```
POST /api/agents/current/mcp/warm
→ 200 { agent_name: string | null, mcp_servers: [{ name, transport, status }] }
```

> **2026-12-18（R33 / 特性 037）增量**：`mcp_servers[]` 每项在 `{ name, transport, status }` 基础上新增能力字段
> `display_name / description / tool_count / tools[]`；`GET /api/agents/{name}` 的 `mcp_servers[]` 同步扩展为能力视图。
> 字段定义、`tool_count` 口径、安全白名单与兼容矩阵见 §27。

- **同形**：响应与 `GET /api/agents/current/mcp` **完全一致**（无新字段、无新类型）；
- **语义**：确保当前数字人实例已创建并**开始建连**，并**有界等待**本次建连落定（已落定则立即返回）；未选中 → `{ agent_name: null, mcp_servers: [] }`；
- **幂等**：实例已在池 → 不重复创建；可安全重复调用；
- **不抛业务错**：池满（`POOL_EXHAUSTED`）/ 配置损坏（`AGENT_NOT_FOUND` 由随后快照计算给出）/ 建连超时，一律照常返回当前快照（仍为 `unknown` 的部分由调用方超时兜底）；
- **`GET /api/agents/current/mcp` 行为不变**：纯只读，**MUST NOT** 因查询而创建实例（观测不产生副作用）。

### 20.2 建连有界超时（新环境变量）

| 变量 | 默认 | 语义 |
|---|---|---|
| `MCP_CONNECT_TIMEOUT_MS` | `10000` | 单个 MCP 服务**建连**超时。超时即判该服务 `failed`（有连接结果，不再永久 `unknown`），并交给既有退避重连接管；**超时后迟到的连接 MUST 主动关闭**（不留无人管理的客户端/子进程） |

- 与 `MCP_TIMEOUT_MS`（工具调用上限，默认 60s）**刻意分开**：建连期用户正在等首条消息；
- 不改变既有自愈口径（退避 5/15/30/60/60s → 保活每 120s）。

### 20.3 发消息前的等待（时序变更）

`POST /api/threads/{id}/messages` 在 `getOrCreateAgent` 之后、`startRun` 之前 MUST `await agent.mcpReady(MCP_CONNECT_TIMEOUT_MS)`：

- **已落定（稳态）→ 立即返回**，首字延迟零变化；
- 未落定 → 等到全部有结果再装配工具（保证本轮工具齐全）；
- 超时 → **降级继续**（按当前可用工具开跑），记结构化 `WARN`：`mcp.ready.timeout`（含 `timeout_ms`）/ 异常时 `mcp.ready.error`。

### 20.4 前端契约（发送前就绪门）

- 触发：`onSend`（唯一发送链路）在 `chat.send` 之前；**仅当仍有 `unknown`** 时进入等待（≤10s）；
- 唤醒：先调 `POST .../mcp/warm`；等待期间 SSE 推送为主、每 500ms 拉一次 `GET .../mcp` 兜底（**不是**常驻轮询）；
- 放行：任一结果（`connected` / `failed`）即放行；**超时也放行**并提示"本轮可能缺少相关工具"；
- 归属：快照 MUST 校验 `agent_name`（不一致即丢弃），切换数字人时 MUST 先清空旧结果；
- 呈现：等待期间显示"正在连接 MCP 服务…"（`role="status"`）并禁用输入与两个发送入口。

### 20.5 不变式（MUST 由测试守住）

1. 未预热时 `GET .../mcp` 返回 `unknown` 且**池仍为空**（只读）；
2. 预热后实例在池，且响应中每个服务**不是** `unknown`；
3. 重复预热返回**同一实例**（不重复建连）；
4. 建连挂起 → `MCP_CONNECT_TIMEOUT_MS` 后判 `failed` 并推送；迟到连接被 `close()`；
5. 已落定的实例上，发消息**不产生额外等待**；
6. 前端：有灰 → 预热/等待先于提交；无灰 → 预热调用次数为 0；等待中重复点击只提交一次；超时仍提交且提示出现一次。

### 20.6 兼容性与回滚

- **兼容**：不新增/不修改任何既有响应字段与 SSE 事件；不落盘、不改历史行；`api/types.ts` 零新增类型（复用 `CurrentMcpResponse`）；
- **回滚**：前端不再调用 `warm` 即回到"发消息才激活"（端点保留无副作用）；把 `MCP_CONNECT_TIMEOUT_MS` 调大可放宽建连等待（但不得低于 1000ms），发消息前的等待同理。

---

## §21 R22 — 意图聚焦（2026-10-25，特性 `013-intent-focus`）

**规格**：[`specs/013-intent-focus/spec.md`](../../013-intent-focus/spec.md) | **契约**：[`contracts/intent-focus-api.md`](../../013-intent-focus/contracts/intent-focus-api.md)

**背景**：工具变多后，主模型常把"本轮该用哪个工具"和"怎么回答"混在一次推理里，导致该用的工具没被选中。本特性在主模型调用**之前**用一个独立的轻量决策模型（Laya，System One 线协议）做一次意图判定，把高置信工具作为**本轮补充素材**追加，不改人格提示词、不改工具权限、不落历史。

### 21.1 SOUL.md frontmatter 新增键

```markdown
---
soul_version: 1
intent_focus: true      # 仅开启时写入；关闭态整键不出现
intent_focus_depth: 1   # 019：仅开启且非 0 时写入；0 阶与关闭态都不出现
input_rewrite: true     # 027：仅 intent_focus 与它皆为真时写入
term_normalize: true    # 027：仅 intent_focus 与它皆为真时写入
---
```

| 项 | 口径 |
|---|---|
| 写入条件（开关） | 平台勾选「意图聚焦」（`soul.intent_focus === true`） |
| 写入条件（阶数） | 开关开启**且** `soul.intent_focus_depth > 0`；0 阶与关闭态产物逐字一致 |
| 写入条件（输入重写 / 术语替换） | **027**：两者各自与 `intent_focus` 逻辑与；任一为假即整键不出现（关闭态产物逐字不变） |
| 读取（开关） | 运行环境**逐轮现读**、异常 / 非布尔一律按关闭（fail-closed） |
| 读取（阶数） | 逐轮现读；缺失 / 坏值 / 越界一律**收敛到 0**（= 不发散，退回 016 行为）并告警 |
| 读取（输入重写 / 术语替换） | 逐轮现读；缺键 / 非布尔 / 读取异常一律按 `false`（fail-closed）并告警 |
| 与 007 开关 | **互相独立**：四种组合各自生效，互不写对方的键 |
| 正文 | 逐字不变（这些键都不进 System Prompt，`FR-034`） |

### 21.2 `POST /api/threads/{id}/messages` 请求体新增字段

```jsonc
{ "content": "…", "skip_intent_focus": true }
```

| 输入 | 行为 |
|---|---|
| 缺省 / `false` | 按 SOUL 开关决定是否判定 |
| `true` | **本轮跳过**（不调用判定模型），仅留档 `disposition=skipped` |
| 非布尔 / 拼错的字段名（`skipIntentFocus`） | **400 `VALIDATION_FAILED`** |

> **严格校验的落点**：Fastify 默认 ajv 是 `coerceTypes: true` + `removeAdditional: true`
> （`"true"` 会被悄悄转成 `true`、未知字段被静默丢弃）。本路由因此在 `preValidation`
> 里再做一次严格校验——跳过标记必须是**可校验**的，静默错配只会表现为
> "该跳过的没跳过"，无任何报错可循。作用域仅限本路由，不全局改 ajv 选项。

### 21.3 入口护栏（2026-11-26，S1 加固）

| 项 | 口径 |
|---|---|
| `content` / `original_content` | `maxLength: 32000`（与前端 `MAX_MESSAGE_CHARS` 同值）；超出 → `400 VALIDATION_FAILED` |
| `tool_tips` | `maxItems: 5`（与卡片侧 `MAX_TOOL_TIPS_PER_ACTION` 同源）；超出 → `400 VALIDATION_FAILED`；服务端另过 `normalizeToolTips`（条数截断 + 字段兜底） |
| 会话标识 | 路由参数 MUST 满足 `^[A-Za-z0-9_-]{1,64}$`；不满足 → `400 THREAD_ID_INVALID`。断言落在 `threadDir()`（单点，34 处调用点共享），防 `%2F` / `%5C` 被解码成 `../` 后的路径穿越 |
| 关服判定 | `503 SERVICE_UNAVAILABLE` MUST 在「配额占位 + 取实例」**之前**判定——否则关闭期每个请求都要白等一次 MCP 超时（默认 10s）才被拒 |
| 断连钩子 | MUST 挂 `reply.raw`（`res`），**MUST NOT** 挂 `req.raw`：Node ≥16 服务端 `req` 的 `close` 在请求体读完即触发，路由挂载时事件已经过去（监听器永不执行）。见 `infra/sse.ts` 的 `onSseDisconnect` |
| 删除会话 | MUST 先 `awaitIdle(threadId, 5000)` 等本轮真正收尾，再排空写入链、再删目录；只排空"当时"的链不够——finalize 之后的异步写会 `mkdirSync` 重建孤儿目录 |

### 21.3 线程目录新增侧车文件

路径：`users/{uid}/user-data/{agentName}/threads/{threadId}/intent-focus.jsonl`

| 项 | 口径 |
|---|---|
| 写入 | 每轮判定后追加 1 行；per-thread 串行；失败只告警（不影响对话） |
| 读取 | **运行期无读取方**（仅离线分析与测试） |
| 上限 | > 256KB 或 > 200 行 → 临时文件 + 原子改名，保留最近 100 条 |
| 不进历史 | `history.jsonl` / 摘要 / 后续轮次素材中 MUST NOT 出现聚焦提示原文 |
| 处置枚举 | `focused` / `empty` / `skipped` / `degraded` / `unconfigured`（开关关闭的轮次**不留档**） |

### 21.4 判定模型接入（配置 + 环境变量）

```yaml
intent_focus:
  base_url: http://laya:8000    # 只到主机端口，MUST NOT 带路径
  model: laya-multilingual
  api_key: $DECIS_API_KEY       # 不回落到 DEEPSEEK_API_KEY
  timeout_ms: 3000              # 300~5000 的整数
  skill_threshold: 0.5          # 0~1
  max_actions: 3                # 1~3 的整数
```

| 情形 | 结果 |
|---|---|
| 整块缺失 | 启动成功，功能不可用（`unconfigured`） |
| `base_url` / `api_key` 缺失或格式非法 | **启动失败**，报错指名 YAML 路径与当前值 |
| `timeout_ms` / `skill_threshold` / `max_actions` 越界 | **启动失败**（即使阈值被环境变量覆盖，配置文件里的坏值照样拒绝） |
| 块内出现未知键（`timeout` 之类拼错） | **启动失败**（`strict`，不静默跑缺省） |
| `INTENT_FOCUS_SKILL_THRESHOLD ∈ [0,1]` | 覆盖配置块的 `skill_threshold`（环境变量优先） |
| `INTENT_FOCUS_SKILL_THRESHOLD` **为空串** | 视为未设置（**不会**隐式变成 `0`——阈值 0 会让所有工具入选且毫无报错） |
| `INTENT_FOCUS_SKILL_THRESHOLD` 越界 / 非数字 | **启动失败** |

### 21.5 降级与零变更

- 判定超时 / HTTP 非 200 / 响应形状非法 / 未配置 → 本轮**不追加**聚焦提示，回答照常，状态码与 SSE 事件序列不变（`FR-009` / `FR-052`）；
- **零变更**：SSE 事件集合、`GET /api/threads/{id}`、`GET /api/threads/{id}/next-actions`、数字人详情、工具清单（内置 + MCP）；
- **回滚**：平台取消勾选 → 部署后产物无该键、运行环境零调用；或整块删除 `intent_focus` 配置（功能不可用，启动照常）。

### 21.6 不变式（MUST 由测试守住）

1. 判定 MUST 先于主模型调用，且**从不重试**；
2. 预置动作入口（下一步动作卡片 / 首屏问题实例卡片）的轮次判定调用次数为 **0**，仅留档 `skipped`；
3. 开关关闭的轮次：零调用、零留档；
4. 聚焦提示 MUST NOT 出现在 `history.jsonl`、消息气泡与后续轮次素材中；
5. 记录文件 MUST NOT 有运行期读取方；写入失败不影响本轮回答；
6. 与 007 开关的四组合各自生效；
7. （**027**）指代判断与改写 MUST 在「无技能 / 无可聚焦技能」短路**之后**、技能评分**之前**；短路轮零判定零改写；
8. （**027**）改写结果 MUST NOT 出现在消息数组、`systemExtra` 的用户可见段落、`history.jsonl`、SSE 事件与下一步动作卡片中；
9. （**027**）术语替换 MUST 只在 `intent_focus && term_normalize` 时读表与替换，且闸门只在 `POST /api/term-normalize` 一处。

### 21.7 指代改写与术语替换开关（027，2026-11-19）

**开关**：`input_rewrite` 控制"指代判断 + 改写"；`term_normalize` 控制术语替换预检。两者都与 `intent_focus` 逻辑与，缺省关闭，仅满足 AND 时物化（见 §21.1）。

**执行链**（每轮，仅在「意图聚焦 + 输入重写」皆开、且存在可聚焦技能时）：

```text
术语替换（发送前预检，闸门：intent_focus && term_normalize）
  → 指代判断（Laya 单条 noul，素材 = 本轮输入尾部 200 字）
  → 判定为真：取最近 3 个完整问答轮 + 本轮输入 → 本轮模型改写（无工具、≤100 字）
  → 技能评分 / 本体行为评分 / 发散（素材 = 改写结果；未改写成因回退原文）
  → 留档（intent-focus.jsonl 追加字段）
```

**留档新增字段**：`need_rewrite`、`rewrite_score`、`rewrite_query`、`rewrite_truncated`、`rewrite_ms`、`rewrite_history_turns`、`rewrite_reason`（口径见 [027 数据模型](../../../027-intent-focus-query-rewrite/data-model.md)）。

**预算**：判定与改写共享 `intent_focus.timeout_ms`（缺省 **30s**，可配上限同为 30s；2026-11-26 由缺省 10s / 上限 20s 提高）；改写另受 `rewrite_timeout_ms`（缺省 5s、上限 10s）约束；剩余预算不足 300ms 时放弃改写并回退原文。

**降级**：判定失败按"不改写"，改写失败回退原文；均只记结构化日志与留档，不改变本轮回答与 SSE 事件序列。完整契约见 [`specs/027-intent-focus-query-rewrite/contracts/intent-focus-rewrite.md`](../../../027-intent-focus-query-rewrite/contracts/intent-focus-rewrite.md)。

---

## §22 R23 — MCP 工具显示名（2026-10-27）

**背景**：MCP `tools/list` 只给英文 `name`（如 `bom_validate`），而运行环境会把工具显示名放进**意图聚焦的命题文本**——`server: tool` 形式的英文拼接在中文语境下判定准确率明显偏低。显示名属于"展示/运营配置"，按"平台是 MCP 服务配置的唯一权威源"，因此落在平台配置、随部署物化。

### 22.1 配置字段 `tool_labels`

平台 `mcp-services.json` 与 `PUT /api/admin/mcp/services/{name}` 请求体新增可选字段：

```jsonc
{ "tool_labels": { "bom_validate": "BOM 校验", "bom_merge": "BOM 合并" } }
```

| 项 | 口径 |
|---|---|
| 形状 | `{ 原始工具名: 人读名称 }`（键不含 `{server}__` 前缀），键 trim 非空 |
| 值 | 1~40 字单行字符串；空串 / 超长 / 含控制字符 → `VALIDATION_FAILED` |
| 保存语义 | **缺省 = 沿用存量，提供 = 全量替换**（`{}` 即清空） |
| 与白名单 | **不强制对齐**（允许先命名后勾选）；物化时按 `allowed_tools` 过滤孤儿键 |
| 回显 | 详情与保存响应 MUST 回显 `tool_labels`；`tools[]` / `available_tools[]` 每项带 `label`（未配置为空串） |
| 存量 | 无该字段的记录读取期收敛为 `{}`，行为零变化 |

### 22.2 物化进 `MCP.json`

```jsonc
{
  "name": "bom-service",
  "transport": "http",
  "url": "http://…/mcp",
  "allowed_tools": ["bom_validate", "bom_merge"],
  "tool_labels": { "bom_validate": "BOM 校验", "bom_merge": "BOM 合并" }
}
```

- **非空才写**：未配置时不出现该键，存量数字人重新部署后 `MCP.json` 字节不变；
- 白名单为空（不限制）时全部保留；否则只写白名单内的键。

### 22.3 运行环境读取与优先级

`servers[].tool_labels` 由 `domain/agent-instance.ts` 解析（与平台同一判据，非法即配置错误），装配为 `AgentTool.label`：

```
tool_labels[原始工具名]  >  MCP Tool.title（服务端声明）  >  `${server}: ${tool}`
```

| 项 | 口径 |
|---|---|
| 用途 | 意图聚焦命题文本、平台工具清单展示 |
| 不影响 | 工具调用名（恒为 `{server}__{tool}`）、工具权限、模型可见的 `name`/`description` |
| 缺省 | 不写键 → 回退英文拼接（与改动前逐字一致） |

### 22.4 兼容与回滚

- **兼容**：新增可选字段，旧客户端不感知；旧运行环境对未知键静默忽略；
- **回滚**：清空 `tool_labels`（`{}`）→ 部署后 `MCP.json` 无该键 → 命题回到英文拼接，无需发版；
- **测试**：平台 `normalizeToolLabels`（空串/超长/沿用存量）、物化（非空才写/白名单过滤）、运行侧 `label` 三优先级、前端清单渲染（有/无 label）。

## §23 R24 — MCP 工具入参 schema 的根标题（2026-10-30，方案 A）

**背景**：MCP 服务端 SDK（FastMCP / Pydantic）会为入参模型自动生成根 `title`，值是一个类名（`ocr_imageArguments`）——对人没有意义，却占着"标题"这个位置。真正的标题是服务端在 `@mcp.tool(title="图片识别")` 里声明的 `Tool.title`。管理端「工具清单 · 入参说明」原样展示 `parameters`，于是这个类名被当成了"标题"。

**口径（方案 A）**：只取**服务端**标题，不用平台 `tool_labels`——保持参数 schema 的服务端原始信息，平台不做二次命名。

### 23.1 规则

| 情形 | 处理 |
|---|---|
| 服务端声明了 `Tool.title` | 删根 `title`，写 `x-title`（trim 后的值） |
| 未声明 / 空白 | **原样透传**（不改名、不删键）：此时根 `title` 是唯一信息，改名会让"`x-title` = 人读标题"失真 |
| 字段级 `title`（`properties[*]` / `items[*]`） | **一律不动**：运行环境 HITL 的字段标签（`fieldLabelOf`）与同层去重（`dedupeTitles`）依赖它；管理端映射表也只递归 `properties` / `items` / `$ref` |
| 幂等性 | 幂等；只浅拷贝根，不修改入参对象 |

### 23.2 生效面

| 面 | 位置 | 表现 |
|---|---|---|
| 模型工具定义 | `agent-backend/src/infra/mcp/mcp-tool-adapter.ts`（`hideSchemaPaths` 之后、`exposeSchema` 之前） | `parameters['x-title']` |
| HITL 确认弹窗 | 同一份 `tool.parameters` 作为 `schema` 下发 | 同左；弹窗标题仍取 `确认调用参数：<label>`（`label` 口径见 §22.3） |
| 管理端工具清单 / 探测 | `admin-backend/src/infra/mcp-client.ts` | 同左（独立部署，各自一份同语义纯函数） |

### 23.3 兼容与回滚

- **兼容**：`x-` 前缀是 JSON Schema 的扩展约定，模型与校验器均忽略；不改调用名（`{server}__{tool}`）、权限与 `description`；
- **回滚**：撤掉两处 `withServerTitleX` 调用即回到 SDK 原样，无需数据迁移；
- **测试**：运行侧 `agent-backend/tests/unit/mcp-schema-view.spec.ts`、管理侧 `admin-backend/tests/unit/tool-schema-title.spec.ts`（同一组用例：有标题 / 无标题 / 字段级标题不动 / 幂等 / 不改入参）。

---

## §24 R25 — 聊天流（SSE）的首帧与心跳（2026-11-06）

### 24.1 语义

`POST /api/threads/{id}/messages` 的响应是长连接 SSE。此前**首个字节要等到本轮第一个业务事件**才写出，而本轮在写出前要依次经过：MCP 就绪有界等待 → 意图聚焦判定（预算 10s）→ 模型首 token。这段静默对中间设备而言就是"空闲"，代理 / 负载均衡会按空闲时长掐连接（Nginx `proxy_read_timeout` 默认 60s，云 LB 常见 15~60s），表现为"用户看到网络失败，而后端其实跑完并落盘"。

本次为**连接层加固**，不改任何业务语义：

| 帧 | 时机 | 形态 | 客户端行为 |
|---|---|---|---|
| 首帧 | 建连即写（`writeHead` 之后、订阅之前） | `: connected\n\n` | 注释行，按 SSE 规范忽略 |
| 心跳 | 每 **15s**（`SSE_HEARTBEAT_MS`） | `: ping\n\n` | 同上 |
| 业务事件 | 原有节奏 | `event: <type>\ndata: <json>\n\n` | 不变（`thinking` / `content` / `tool_call` / `tool_call_end` / `interaction_request` / `done` / `error`） |

**MUST**：

1. 首帧与心跳 MUST 是注释行（以 `:` 开头），MUST NOT 引入新事件名——否则前端 `decodeStreamEvent` 会把未知事件当噪音丢弃，白白占用带宽且污染"事件集合零变更"的既有口径；
2. 客户端 MUST 容忍注释帧（前端 `utils/sse-parser.ts` 的 `parseBlock` 已按规范跳过 `:` 行）；
3. 心跳定时器 MUST 在 `done` / `error`（正常终结）与连接 `close`（客户端断开）两处清理，且终结时**先清后 `end()`**；
4. 释放之后 MUST NOT 再写任何字节（避免 `write after end`）；
5. 首帧 MUST NOT 依赖 `flushHeaders`——`app.inject`（`light-my-request`）的假 Response 没有该方法，写首帧本身即冲刷响应头。

### 24.2 生效面

| 面 | 位置 | 表现 |
|---|---|---|
| 连接实现 | `agent-backend/src/infra/sse.ts`（`openSseConnection`） | 首帧 + 15s 心跳 + 幂等 `dispose` / `finish` |
| 路由接线 | `agent-backend/src/routes/chat.ts`（`POST /api/threads/:id/messages`） | 建连即写首帧；`done` / `error` 时 `finish`；`req.raw.on('close')` 时 `dispose` + 退订 |
| 响应头 | 同处 | 对齐既有三处 SSE：`cache-control: no-cache, no-transform`、`x-accel-buffering: no` |

### 24.3 兼容与回滚

- **兼容**：事件集合、载荷字段、终结语义、断连"仅退订、run 照跑并落盘"全部不变；前端零改动；历史与卡片零影响；
- **可观测收益**：首字节时间（TTFB）不再等于首 token 时间，慢轮次可直接区分"判定慢"与"模型慢"；
- **回滚**：删除 `openSseConnection` 的调用、恢复内联订阅即可，无数据迁移；
- **测试**：`agent-backend/tests/unit/sse-connection.spec.ts`（首帧先行 / 心跳间隔 / 释放后静默 / `finish` 幂等）、`agent-backend/tests/integration/chat-sse.spec.ts`（真实监听端口：闸门挡住业务事件时仍能读到 `: connected`，放开后 `content` / `done` 照常到达）。

---

## §25 R27 — 本体行为权限闸门（2026-11-08，特性 `020-ontology-scope-guard`）

### 25.1 语义

工具**真实执行前**增加一次授权判定，判定单位是"本体行为"而不是工具或服务：

1. **归属识别**：工具名归一化（去首尾空白、小写）后，同时尝试两种形态——**完整工具名**与**去掉首个 `__` 前缀之后的名字**（MCP 装配形态 `{服务名}__{工具名}`），与已部署本体的 `behaviors[].name` 比对；都匹配不到 → **非本体行为，放行**。
2. **授权判定**：读该本体 `securities.yaml`，按 `action_name` 取条目与 `scope`。
3. **结论**：

| # | 条件 | 结论 | 错误码 |
|---|---|---|---|
| 1 | 非本体行为 / 无本体数字人 | 放行（原样执行） | — |
| 2 | `scope` 含 `disable`（即使同时含 `everyone`） | 拒绝（对外同"未授权"） | `ONTOLOGY_SCOPE_DENIED`（`reason='disabled'`、`scope_kind='disable'`） |
| 3 | `scope` 含 `everyone` | 放行 | — |
| 4 | 当前数字人归属用户名在 `scope` 中 | 放行 | — |
| 5 | 用户名不在 `scope` / `scope` 为空 | 拒绝 | `ONTOLOGY_SCOPE_DENIED` |
| 6 | 缺条目 / 缺文件 / 坏文件 / 结构非法 | 拒绝（fail-closed） | `ONTOLOGY_SCOPE_UNAVAILABLE` |
| 7 | 同名行为跨多个本体 | 拒绝优先，全部放行才执行 | 取该拒绝条目的码 |

4. **拒绝之后（2026-11-09）**：本轮进入**已挂起**状态——
   - 首次拒绝返回 `content = [拒绝原因, 终局指令]` 两块正文；`details.toolError.message` 仍是拒绝原因原文
     （终局指令只给模型看，不进结构化字段）；
   - 本轮**其余工具调用不再执行**（既不判定也不调用），返回「本轮已停止执行工具」；
   - 挂起后**第 2 次**调用触发兜底中止：走 `run.stop()`（与用户点"停止"同路径，`ABORTED` 收尾），
     **不写业务错误码**、不制造失败轮原因；该出口每轮最多触发一次；
   - 软收尾成立：模型收到终局指令后产出文本并正常 `done`，**不硬切断**本轮；
   - 边界：同一批次的并发调用无法撤回（`parallel` 已同时发起），本约束只覆盖**后续批次**。

**用户名口径**：`users/{用户名}/` 路径段（平台用户标识），由服务端从实例归属读取，模型与前端无法指定。

### 25.2 拒绝的工具结果

拒绝**不是异常**，而是一次工具执行失败：真实 `execute` 零调用、MCP 请求零发出、业务副作用为零；返回 `toolErrorResult(message, code)` → `afterToolCall` 翻 `isError` → SSE `tool_call_end.status = 'error'` → 卡片标红；本轮对话继续（模型收到可读文案）。判定**先于**人工确认：被拒的调用不产生 `interaction_request`。被拒调用不计入 MCP 调用统计。

文案模板（唯一来源 `agent-backend/src/domain/scope-guard/guard.ts`，**不含** `scope` 名单）：

| 场景 | 文案 |
|---|---|
| 未授权（**含 `scope` 含 `disable`**） | `本体行为「{本体}/{行为}」未授权给当前用户，已拒绝执行。` |
| 管控不可用 | `本体行为「{本体}/{行为}」的授权配置不可用，已按安全默认拒绝执行；请联系管理员重新部署该本体。` |
| 归属不可知（仅 `internal_error`） | `本体的授权配置不可用，已按安全默认拒绝执行；请联系管理员重新部署该本体。` |

### 25.3 日志事件

| 事件 | 级别 | 触发 | 字段 |
|---|---|---|---|
| `scope_guard.denied` | `warn`（`ONTOLOGY_SCOPE_UNAVAILABLE` 为 `error`） | 每次拒绝 | `ts`、`code`、`reason`、`user_id`、`agent_name`、`thread_id`、`tool_name`、`ontology`、`behavior`、`scope_kind`、`scope_size` |
| `scope_guard.suspended` | `warn` | 挂起后每次工具调用 | `ts`、`code`、`user_id`、`agent_name`、`thread_id`、`tool_name`、`attempts`（不重复判定字段） |
| `scope_guard.catalog.degraded` | `warn`（`alert: true`） | 每次重载有告警时聚合一条 | `user_id`、`agent_name`、`warnings`（截断 20 条） |
| `scope_guard.evaluator_error` | `error` | 端口违约（判定抛错，实现缺陷） | `err`、`user_id`、`agent_name`、`thread_id`、`tool_name` |

**禁止落盘**：工具入参、`scope` 具体名单、两份 yaml 原文、用户提问内容。

### 25.4 生效时机与数据源

- 数据源唯一：部署产物 `ontology/{场景}/{本体}/{ontology.yaml,securities.yaml}`；平台侧**零改动**（仍原样下发、不解析 `scope`）。
- 失效判据：`ontology` 根目录 `mtimeMs`（单次 `stat`）。因此**只换本体**的部署也会在下一次工具调用生效（配置指纹不含 `ontology/**`，不能作为判据）。
- 缓存：实例内快照，签名变化整份重载；读到的是替换前或替换后的完整文件（部署为目录级原子改名）。
- 实测开销：已缓存 P95 ≈ 0.02~0.03ms，未缓存首次 6.2~17.6ms（5 本体 × 8 行为）。

### 25.5 生效面

| 面 | 位置 | 表现 |
|---|---|---|
| 判定实现 | `agent-backend/src/domain/scope-guard/**` | 纯策略 + 只读加载 + 缓存 + 文案；不依赖 infra / MCP / HITL / HTTP |
| 唯一来源 | `agent-backend/src/domain/ontology-files.ts` | 本体目录枚举 + YAML 读取（与意图聚焦共用，符号链接拒绝、坏文件降级） |
| 工具包装 | `agent-backend/src/infra/tool-scope-guard.ts` | 唯一 `AgentTool` 包装器 + 拒绝日志；套在 HITL 包装之外 |
| 装配 | `agent-backend/src/infra/agent-factory.ts` | 构造 guard（`username = key.userId`）+ 装配末端包装一次 |

### 25.6 兼容与回滚

- **兼容**：无端点 / SSE 事件 / 持久化字段变更；前端零改动（只消费 `isError` 与正文）；HITL 语义不变（仅顺序前置）；白名单语义不变（"看得见什么"与"能否执行"分层）。
- **回滚**：删除 `domain/scope-guard/**` 与 `infra/tool-scope-guard.ts`，还原 `agent-factory.ts` 三处装配行；无数据迁移、无平台侧改动。策略级回滚：把该行为 `scope` 改为 `everyone` 并重新部署。
- **测试**：`agent-backend/tests/unit/ontology-files.spec.ts`、`scope-guard-policy.spec.ts`、`scope-guard-catalog.spec.ts`、`tool-scope-guard.spec.ts`、`scope-guard-loop.spec.ts`（拒绝 → `isError` 接线）；端到端"MCP 工具被拒"依赖真实服务，由 `specs/020-ontology-scope-guard/quickstart.md` 场景 B/C/E 手验。

---

## §26 R28 — 本体行为规则闸门（2026-11-09，特性 `021-ontology-rule-gate`）

### 26.1 语义

本体行为（`query` 与 `command` 一视同仁）在**权限闸门通过之后、真正执行之前**，增加一次**确定性规则判定**；
判定输入是「轮内函数执行记录」与「`ontology.yaml` 的 `rules[].rule_design`」，**不经过 LLM**：

1. **轮内函数记录**：每轮对话新建一份 `函数名 → 最后一次调用的业务数据` 的内存映射。
   只记"函数"（非平台内置工具、非本体行为）；**成败都记**（失败 / 超时 / 无结果记 `null`）、
   最后一次覆盖（失败也覆盖成功）、轮末丢弃（不落盘）；单条 ≤256KB、条目 ≤64，超限丢弃并告警。
   读取必须 `has` / `get` 分离——`null` 表示"已执行但无结果"，其条件一律不成立。
2. **前置规则**（`position: 前置`，同一行为可多条，逻辑与）：
   - `related_functions` 未全部记录 → **先做注册校验**：缺失函数里只要有一个不在本轮挂载给模型的
     工具集合里（含被工具白名单过滤的情形），直接**拒绝并挂起本轮工具**（`reason: unregistered`，不可自愈；
    2026-11-09 起为软收尾，不产生失败轮）；
     全部已注册才进入**暂停**（可自愈）：行为不执行，返回规则全文 + 缺失函数清单，本轮继续；
   - 齐备 → 用记录对 `rule_design` 做两级 AND/OR 求值（`rule_design.combine` 组合组、组 `combine` 组合条件；
     算子全集 16 个；`field` 支持 `.` 路径与 `[]` 数组元素层；`values` 恒为字符串数组，按字段声明类型强制）；
   - `true` → 执行；`false` → **拒绝并挂起本轮工具**（2026-11-09 起为软收尾：卡片含结论 + 明细 +
     终局指令，模型总结后正常 `done`，不产生失败轮）；
   - 规则结构非法（`rules` 段不可解析、`related_functions` 非数组、`rule_design` 结构非法）→
     **拒绝并挂起** + error 级告警（fail-closed）；缺 `rule_design` 的前置规则不阻断、只告警。
3. ~~**后置规则**（`position: 后置`）~~：**2026-11-24 已移除（待重新设计）**——行为执行成功后
   结果逐字原样返回，不追加任何文本、不因后置规则挂起；加载时 `position: 后置` 静默跳过。

### 26.2 工具结果与错误码

| 场景 | 通道 | 码 | 前端 |
|---|---|---|---|
| 前置规则缺函数（暂停） | 工具失败结果（`details.toolError`） | `ONTOLOGY_RULE_FUNCTIONS_MISSING` | 卡片按失败态展示正文，无需新增映射 |
| 求值不成立 / 函数未注册 / 规则不可用（拒绝） | **工具失败结果**（`details.toolError`，2026-11-09 起；此前为 SSE `error` + 失败轮） | `ONTOLOGY_RULE_DENIED`（日志 `reason` 区分 `condition_false` / `unregistered` / `config_unavailable`） | 卡片按失败态展示三段式正文，无需新增映射；既有映射与 `details` 透传保留给历史失败行 |

两个码全局唯一，与 R27 的两码（`ONTOLOGY_SCOPE_DENIED`（含 `disable`）/
`ONTOLOGY_SCOPE_UNAVAILABLE`）互不复用。

### 26.3 `error` 载荷的可选增量（**历史兼容**：2026-11-09 起不再产生新记录）

```jsonc
{
  "code": "ONTOLOGY_RULE_DENIED",
  "reason": "condition_false",
  "message": "本体行为「原材料采购和库存/CreatePurchaseRecord」未通过前置规则校验，本轮已中止。",
  "details": [
    "行为：原材料采购和库存/CreatePurchaseRecord",
    "规则：采购-供应商名称一致（V05_SupplierExistence）",
    "结论：供应商名称不存在，禁止创建采购单",
    "未成立条件：checkSupplierExistence.pass eq \"true\""
  ]
}
```

- `details: string[]`，3~6 条，**只在 `ONTOLOGY_RULE_DENIED` 时出现**；同时进入 SSE `error.data.error`
  与 `history.jsonl` 失败行（沿用"同形"不变式）；其他错误码不写。
- `reason: 'unregistered' | 'condition_false' | 'config_unavailable'`，**只在 `ONTOLOGY_RULE_DENIED` 时出现**，
  同样 SSE 与 `history.jsonl` 同形；前端**不展示**，仅用于日志与排障检索。
- 前端消费：`error-message.ts` 对该码做一次**受控原文透传**（与 `FILE_SCHEMA_INVALID` 同口径的例外），
  仍不展示后端 `message`。

### 26.4 日志事件

`rule_gate.paused` / `rule_gate.denied` / `rule_gate.suspended` / `rule_gate.blocked` /
`rule_gate.unavailable` / `rule_gate.catalog.degraded` / `rule_gate.record.dropped` / `rule_gate.posted`
（字段见 `specs/021-ontology-rule-gate/data-model.md` §7）。`unavailable` 为 `error` 级 + `alert: true`；
`rule_gate.suspended`（2026-11-09 新增）在挂起后每次拦截记一条，只带 `attempts` 与拦截码。

### 26.5 数据源与生效

- 数据源唯一：部署产物 `ontology/{场景}/{本体}/ontology.yaml` 的 `behaviors[]` / `rules[]` / `functions[].response`；
  平台侧**零改动**（`rules` 仍整包下发、不解析语义）。
- 失效判据：`ontology` 根目录 `mtimeMs`（与 R27 同口径），因此只换本体的部署下一次调用即生效。
- 缓存：实例内快照，签名变化整份重载；函数记录是**轮内**状态，不跨轮、不落盘。

### 26.6 生效面与回滚

| 面 | 位置 |
|---|---|
| 规则解析 / 求值 / 记录 / 文案 | `agent-backend/src/domain/rule-gate/**`（纯领域包，零 infra / pi / fastify / pino / `node:fs`） |
| 共用解析 | `agent-backend/src/domain/ontology-doc.ts`（与 R27 共用"什么算一个本体行为"） |
| 工具包装 | `agent-backend/src/infra/tool-rule-gate.ts`（位于 R27 包装器**内侧**） |
| 本轮挂起（2026-11-09） | `agent-backend/src/domain/tool-suspension.ts`（020/021 共享；装配层每轮新建） |
| 拒绝收尾（2026-11-09） | **软收尾**：工具失败结果 + 三段式卡片，模型总结后正常 `done`；`abortRun` / `run.ruleAbort` 已删除，`interruptRun` 仅作"模型固执重试"的兜底纯中止 |

- **兼容**：无端点变更、无新增 SSE 事件类型；**2026-11-09 起规则拒绝不再产生失败轮**，
  `error.details` / `error.reason` 只为读取改动前的历史失败行而保留（`llm-error.ts` / `types.ts`）；
  无规则的本体与非本体工具走原路径（零日志噪声）；HITL 语义不变（暂停 / 拒绝不会弹确认框）。
- **回滚**：删除 `domain/rule-gate/**` 与 `infra/tool-rule-gate.ts`，还原 `agent-factory.ts` 约 7 行装配与
  中止接线；无数据迁移、无平台侧改动。策略级回滚：删除该行为的规则并重新部署。
- **测试**：`agent-backend/tests/unit/rule-gate-*.spec.ts`（7 个）、`tool-rule-gate.spec.ts`、
  `rule-gate-loop.spec.ts`、`ontology-doc.spec.ts`；前端 `frontend/src/utils/error-message.spec.ts`；
  端到端"真模型 + 真 MCP"由 `specs/021-ontology-rule-gate/quickstart.md` 场景 A~F 手验。

## 024 运行侧鉴权（2026-11-18）

- 除白名单（/api/monitor/health、/api/monitor/agents、/api/builtin-tools、/api/mcp-call-stats）外的 /api/* 均要求有效登录凭据；缺失/无效 → 401 UNAUTHENTICATED。
- 单会话：凭据 jti 非当前会话 → 401 SESSION_REVOKED（已在其它设备登录）。
- 会话内省：运行侧调平台 GET /api/admin/auth/session/valid；不可达时"放行 + 告警"降级。
- 未配置 AUTH_SECRET → 鉴权未启用，getCurrentUser() 回退 admin（legacy 单用户）。

---

## §27 R33 — MCP 服务能力视图（2026-12-18，特性 `037-mcp-capability-dialog`）

**背景**：Agent 前端两处入口（聊天头部状态行、「数字人」弹窗 MCP 服务列表）只展示英文服务名与连接状态，用户无法得知 MCP 服务的中文名、中文介绍与工具能力。本特性在既有接口上增量透出统一的「能力视图」，并在管理端 MCP 服务配置补齐可选中文名。

### 27.1 配置与物化（与 `admin-api.md` §3 同源）

- 管理端 `mcp-services.json` / 管理接口新增可选 `display_name`（中文名）：trim 后 0~40 字、单行、拒绝控制字符，非法 `VALIDATION_FAILED`；读取存量缺失/非字符串归一为 `''`；更新时缺省保留原值、显式空串清空。
- 部署物化 `MCP.json` 的 server 条目：`display_name`、`description` 仅在非空时写入（空值不写键，存量未配置服务的 `MCP.json` 字节不变）；其余物化规则不变。
- 运行期解析（`agent-backend/src/domain/agent-instance.ts`）：`display_name` / `description` 宽松解析——仅字符串且 trim 非空时赋值，缺键/空串/非字符串忽略且 **不抛 `AgentConfigError`**；未知新键（旧运行环境读新 `MCP.json`）忽略。

### 27.2 能力视图形状（`agent-backend/src/domain/mcp-capability.ts` 单一投影）

```jsonc
// McpServerCapabilityView
{
  "name": "jev_agent",
  "transport": "http",
  "display_name": "排产决策助手",      // "" = 未配置
  "description": "提供排产推演与结果查询能力", // "" = 未配置
  "tool_count": 2,                    // number | null；null = 未配置白名单且尚无已发现工具缓存
  "tools": [
    { "name": "run_pipeline", "label": "启动推演", "description": "启动一次排产推演流程" }
  ]
}
```

| 规则 | 口径 |
| --- | --- |
| 工具骨架 | `allowed_tools` 非空 → 按去重保序白名单生成（未发现的工具仍展示名字/标签）；白名单为空且有已发现工具缓存（含空数组）→ 按缓存生成；白名单为空且无缓存 → `tools: []`、`tool_count: null` |
| `label` | `tool_labels[name]`（trim 非空）→ 运行期发现工具 `title`（trim 非空）→ 原始 `name`；恒非空 |
| `description` | 运行期发现工具 `description`（trim，超过 240 字符截断并追加 `…`）；缺失为 `""` |
| 不变量 | `tool_count === null ? tools.length === 0 : tools.length === tool_count` |
| 安全白名单 | 只显式构造 `name / transport / display_name / description / tool_count / tools(/status)`，响应与 SSE **MUST NOT** 含 `headers / url / command / args / file_args / rules_fields / confirmation` |
| 查询零副作用 | 投影只读 `McpManager.toolListCache`（`cachedTools(server)`），**MUST NOT** 触发 `tools/list` 或任何网络请求、不创建实例 |

### 27.3 生效面

| 端点 / 事件 | 增量 |
| --- | --- |
| `GET /api/agents/{name}` | `mcp_servers[]` 变为能力视图。**当前选中数字人且池中有实例**时合并 `status` 与缓存工具（说明可得），与 `current/mcp` 逐字段一致；非当前数字人或无实例时不带 `status`、工具说明为 `""`，`tool_count` 按白名单长度（白名单为空 → `null`） |
| `GET /api/agents/current/mcp`、`POST /api/agents/current/mcp/warm`、SSE `mcp-status` | `mcp_servers[]` 每项 = 能力视图 + `status`（`connected / failed / unknown`）；三者同一投影、形状完全一致；`agent_name: null` 时仍为 `{ agent_name: null, mcp_servers: [] }` |
| 推送时机 | 既有 `onStatusChange → mcpEvents → SSE` 不变；新增 `onToolsDiscovered`：某服务工具清单首次进入缓存（或重连后重新进入）时经同一 `onMcpStatus` 补发一次快照，使工具说明随 SSE 到达前端。不改变连接状态语义与事件频率上限 |

### 27.4 兼容与回滚

| 组合 | 预期 |
| --- | --- |
| 新 `MCP.json` + 旧 agent-backend | 新键为未知键被 `loadMcpServers` 忽略，不报错 |
| 旧 `MCP.json` + 新 agent-backend | `display_name` / `description` 缺省，前端回退英文服务名 /「暂无介绍」 |
| 新 agent-backend + 旧 agent-frontend | 新增字段被忽略；既有 `{ name, transport, status }` 消费不变 |
| 新 agent-frontend + 旧 agent-backend | 前端对缺失字段兜底（`display_name / description / tools / tool_count` 缺省处理），不崩溃 |

- **回滚**：撤回能力字段为可选增量；管理端清空 `display_name` 后部署即回到英文名展示；无需数据迁移。
- **测试**：`admin-backend/tests/unit/service-config*.spec.ts`、`materialize-mcp-entry.spec.ts`、`tests/integration/mcp.spec.ts`；`agent-backend/tests/unit/mcp-capability.spec.ts`、`agent-instance.spec.ts`、`mcp-manager.spec.ts`、`tests/integration/agent-mcp-capability.spec.ts`、`agent-mcp-warm.spec.ts`；`agent-frontend/src/utils/mcp-capability.spec.ts`、`McpCapabilityDialog.spec.ts` 与聊天组件测试。
