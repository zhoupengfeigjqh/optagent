# Phase 1 数据模型：Agent 前端 MCP 服务能力全景弹窗

**Feature**: `037-mcp-capability-dialog` | **Date**: 2026-12-18

本文件定义本特性的数据实体、字段约束、派生规则与不变量。接口载荷字段细节见 [contracts/mcp-capability-api.md](./contracts/mcp-capability-api.md)，界面呈现规则见 [contracts/ui-contract.md](./contracts/ui-contract.md)。

---

## 1. 实体总览

```text
McpServiceConfig（管理端存储，admin-backend）
        │  部署物化（buildMcpServerEntry）
        ▼
RuntimeMcpServerConfig（运行环境 MCP.json，agent-backend 读取）
        │  + 运行期缓存工具（McpManager.toolListCache）
        │  + 连接状态（connected / failed / unknown，可选）
        ▼
McpServerCapabilityView（能力视图，agent-backend HTTP/SSE 下发）
        │  前端归一（toMcpCapabilityView）
        ▼
McpCapabilityViewModel（弹窗视图模型，agent-frontend 渲染）
```

---

## 2. McpServiceConfig（管理端，新增 1 个字段）

| 字段 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `name` | `string` | 既有，不变（英文服务名，全局唯一） |
| `display_name` | `string` | **新增（可选）**。中文名；trim 后 0~40 个字符（按码点），单行、不得含换行/控制字符；`''` = 未配置；持久化恒存在（存量文档读取时归一为 `''`） |
| `description` | `string` | 既有，本轮复用为「中文介绍」；trim 存储；空串 = 未配置 |
| `allowed_tools` | `string[]` | 既有，工具白名单；去重保序；空数组 = 不限制（存量语义） |
| `tool_labels` | `Record<string, string>` | 既有，`{ 原始工具名: 中文显示名 }` |
| 其它既有字段 | — | `transport / url / command / args / file_args / confirmation / rules_fields / headers / updated_at`，**本次不改动** |

**写入规则（create / update）**

| 场景 | `display_name` 入参 | 结果 |
| --- | --- | --- |
| 新建 | `undefined` 或 `''` | 存 `''` |
| 新建 | 合法字符串 | trim 后存储 |
| 新建 | 非法（非字符串 / 控制字符 / >40 字） | 400 `VALIDATION_FAILED` |
| 更新 | `undefined` | **保留现有值** |
| 更新 | `''` | 清空为 `''` |
| 更新 | 合法字符串 | trim 后替换 |
| 更新 | 非法 | 400 `VALIDATION_FAILED` |
| 读取存量 | 键缺失 / 非字符串 | 归一为 `''`（不报错） |

---

## 3. RuntimeMcpServerConfig（运行环境 `MCP.json` 条目，新增 2 个字段）

物化位置：`admin-backend/src/domain/deploy/materialize.ts` 的 `buildMcpServerEntry`。

| 字段 | 类型 | 物化规则 | 运行期解析（agent-instance） |
| --- | --- | --- | --- |
| `display_name` | `string` | 仅当管理端 `display_name` 非空时写入 | 仅当字符串且 trim 非空时赋给 `displayName`；否则视为未配置（**不抛错**） |
| `description` | `string` | 仅当管理端 `description` 非空时写入 | 同上，赋给 `description` |
| 既有字段 | — | 保持现有物化逻辑不变 | 保持现有解析逻辑不变 |

**示例（`MCP.json` 单个 server 条目）**

```jsonc
{
  "name": "jev_agent",
  "transport": "http",
  "url": "http://...",                 // 既有字段，不下发到前端
  "headers": { "X-MCP-Token": "..." }, // 既有字段，不下发到前端
  "display_name": "排产决策助手",       // 新增，可选
  "description": "提供排产推演与结果查询能力", // 新增，可选
  "allowed_tools": ["run_pipeline", "query_result"],
  "tool_labels": { "run_pipeline": "启动推演", "query_result": "查询结果" }
}
```

**兼容不变量**
- 管理端 `display_name` 与 `description` 均为空时，物化条目不出现这两个键（与现状字节一致）。
- 解析器遇到未列出的新键忽略、不报错（旧运行环境读新 `MCP.json` 兼容）。
- 存在性/类型异常的 `display_name`/`description` 仅导致该字段缺省，不影响配置加载与 MCP 连接。

---

## 4. McpServerCapabilityView（agent-backend 下发，前后端契约）

### 4.1 字段定义

| 字段 | 类型 | 约束 / 来源 |
| --- | --- | --- |
| `name` | `string` | 英文服务名 |
| `transport` | `'http' \| 'stdio'` | 既有 |
| `status` | `'connected' \| 'failed' \| 'unknown'`（**可选**） | 仅快照端点与当前数字人的详情包含；非当前数字人的详情**省略**该键 |
| `display_name` | `string` | `config.displayName ?? ''`，恒存在 |
| `description` | `string` | `config.description ?? ''`，恒存在 |
| `tool_count` | `number \| null` | 计数口径见 4.2；`null` = 未知 |
| `tools` | `McpToolCapability[]` | 工具能力清单；与 `tool_count` 满足不变量（4.3） |

`McpToolCapability`：

| 字段 | 类型 | 约束 / 来源 |
| --- | --- | --- |
| `name` | `string` | 原始工具名（非空） |
| `label` | `string` | 展示名，解析优先级：`tool_labels[name]`（trim 非空）→ 运行期发现工具的 `title`（trim 非空）→ 原始 `name`；恒非空 |
| `description` | `string` | 运行期发现工具的 `description`（trim）；缺失为 `''`；超过 240 字符截断并追加 `…` |

### 4.2 `tool_count` 与 `tools` 派生算法（单一实现：`agent-backend/src/domain/mcp-capability.ts`）

输入：`config`（`allowedTools`、`toolLabels`、`displayName`、`description`）、`discovered?: McpToolInfo[]`（仅当 `toolListCache` 命中时存在）。

```text
1. 白名单 = 去重(config.allowedTools ?? [])
2. 若 白名单 非空：
     tools = 白名单.map(名 → { name: 名, label: 解析label(名), description: 解析desc(名) })
3. 否则若 discovered 存在：
     tools = 去重(discovered, by name).map(工具 → { name, label: 解析label(工具), description: 解析desc(工具) })
4. 否则：
     tools = []
5. tool_count = 若 白名单非空 → 白名单.length；否则若 discovered 存在 → tools.length；否则 null

解析label(名/工具) = 非空(toolLabels[名]) ?? 非空(工具.title) ?? 名
解析desc(名/工具)  = 截断240(trim(工具.description ?? ''))
```

说明：`allowedTools` 元素均为管理端校验过的非空工具名；若白名单中的工具尚未被发现，仍生成卡片（只有 `name` 与 `label`，`description: ''`）。

### 4.3 不变量（测试必须锁定）

1. **数量一致**：`tool_count === null ? tools.length === 0 : tools.length === tool_count`。
2. **标签非空**：任意 `tools[i].label` 非空字符串。
3. **双入口一致**：对于当前选中的数字人（存在实例时），`GET /api/agents/:name` 与 `GET /api/agents/current/mcp`（及 `POST .../warm`、SSE `mcp-status`）对同一服务返回的能力字段（`display_name / description / tool_count / tools / status / transport / name`）逐字段相等。
4. **安全白名单**：视图对象及响应 JSON 不包含 `headers / url / command / args / file_args / rules_fields / confirmation`。
5. **查询无副作用**：所有快照与详情接口在构建能力视图时**不得**发起 `tools/list` 请求；`discovered` 仅取缓存。

---

## 5. McpCapabilityViewModel（agent-frontend 展示归一）

由 `agent-frontend/src/utils/mcp-capability.ts` 的 `toMcpCapabilityView(server)` 产出，供 `McpCapabilityDialog.vue` 直接渲染。

| 字段 | 类型 | 派生规则 |
| --- | --- | --- |
| `displayName` | `string` | 非空(`server.display_name`) ?? `server.name` |
| `name` | `string` | `server.name` |
| `intro` | `string` | 非空(`server.description`) ?? `'暂无介绍'` |
| `dialogTitle` | `string` | `` `${displayName} 能力全景` `` |
| `transportLabel` | `string` | `transport === 'http' ? 'HTTP' : 'stdio'`（未知值兜底 `String(transport)`） |
| `statusLabel` | `string` | `server.status === 'connected'` → `'连接正常'`；`'failed'` → `'连接失败'`；`'unknown'` → `'未连接'`；`status` 缺失（非当前数字人）→ `'未知'`（沿用 `constants/mcp.ts` 的单一映射） |
| `statusTone` | `'success' \| 'error' \| 'pending' \| 'muted'` | 与 `statusLabel` 一一对应，仅用于圆点颜色 |
| `toolCountText` | `string` | `tool_count === null` → `'—'`；否则 `String(tool_count)` |
| `toolCountHint` | `string` | `tool_count === null` → `'未配置工具白名单，连接后可查看'`；否则 `''` |
| `tools` | `Array<{ key; label; description; code }>` | 来自 `server.tools`（缺省 `[]`）：`label` 非空回退 `name`；`description` 非空回退 `'暂无说明'`；`code = name`；`key = name` |
| `emptyText` | `string \| null` | `tool_count === null` → `'未配置工具白名单，连接后可查看'`；`tool_count` 非 `null` 且 `tools` 为空 → `'暂无可用工具'`；否则 `null`（不显示空态） |

> 规范 FR-004 的口径：`tool_count` 由后端给出，前端不再重算；前端仅对缺失字段做类型兜底（`tools ?? []`、`tool_count ?? null`、`display_name ?? ''`、`description ?? ''`），以兼容尚未升级的 agent-backend。

### 5.1 弹窗服务解析 `resolveDialogServer`

由 `agent-frontend/src/utils/mcp-capability.ts` 导出（纯函数，供 `ChatPanel` 处理「数字人」弹窗入口）：

```ts
resolveDialogServer(
  agentName: string,
  server: McpServerRef,
  currentAgentName: string | null,
  mcpServers: readonly McpServiceStatus[],
): McpServerRef
```

| 条件 | 返回值 |
| --- | --- |
| `agentName === currentAgentName` 且 `mcpServers` 中存在 `name === server.name` 的项 | 该实时快照项（优先最新 SSE 的 `status/tools/tool_count` 等） |
| 其它情况（非当前数字人，或实时快照中无同名项） | 入参 `server`（来自数字人详情的配置态能力视图，`status` 缺省 → 前端展示「未知」） |

该函数只做选择、不修改入参对象；聊天头部入口本身已是实时快照，直接使用事件携带的 server。

---

## 6. 状态与转换

| 环节 | 触发 | 数据变化 |
| --- | --- | --- |
| 管理端新建/编辑 MCP 服务 | 管理员保存 | `mcp-services.json` 原子写入，revision +1；`display_name` 按第 2 节规则 |
| 数字人部署 | 管理端保存数字人配置/触发部署 | 物化 `MCP.json` 写入非空 `display_name`/`description`；数字人配置指纹变化 → 运行环境实例下次重建 |
| 运行环境加载 | 创建数字人实例 | `loadMcpServers` 宽松解析得到 `displayName`/`description` |
| MCP 建连/工具发现 | 实例创建、预热、重连 | `McpManager.statusOf` 变化与 `toolListCache` 填充 → 既有 `onStatusChange → mcpEvents → SSE` 推送更新快照 |
| 前端打开弹窗 | 点击聊天头部 MCP 项或数字人弹窗 MCP 项 | `ChatPanel.activeMcpServer` 赋值；零网络请求；弹窗从当前内存数据渲染。从「数字人」弹窗打开当前数字人的服务时，经 `utils/mcp-capability.ts` 的 `resolveDialogServer` 优先采用 `agents.mcpServers` 中的实时快照，保证与聊天头部展示同一份数据 |
| 前端收到 SSE / 快照 | `applyMcpSnapshot` | `agents.mcpServers` 更新；若弹窗正展示对应服务，内容随 props 响应式更新 |

---

## 7. 前端类型变更（`agent-frontend/src/api/types.ts`）

```ts
export interface McpToolCapability {
  name: string
  label: string
  description: string
}

export interface McpServerCapability {
  name: string
  transport: string
  display_name: string
  description: string
  tool_count: number | null
  tools: McpToolCapability[]
}

/** 数字人详情 / 候选列表中的 MCP 服务；当前数字人可能带 status */
export interface McpServerRef extends McpServerCapability {
  status?: McpConnectionStatus
}

/** 快照（current/mcp、warm、SSE）中的 MCP 服务；必有 status */
export interface McpServiceStatus extends McpServerCapability {
  status: McpConnectionStatus
}
```

既有 `McpConnectionStatus = 'connected' | 'failed' | 'unknown'` 保持不变。

## 8. 管理端类型变更（`admin-frontend/src/api/types.ts`）

- `McpServiceListItem`：新增 `display_name: string`
- `McpServiceDetail`：新增 `display_name: string`
- `McpServiceBasics`：新增 `display_name?: string`（新建/保存载荷；缺省 = 新建置空 / 更新保留旧值）
