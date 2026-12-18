# 接口契约：MCP 服务能力视图（管理端配置 + 物化 + 运行期接口）

**Feature**: `037-mcp-capability-dialog` | **Date**: 2026-12-18

本契约覆盖 4 个交换面：管理端 MCP 服务配置接口、部署物化 `MCP.json`、运行期 `MCP.json` 解析、agent-backend 对 agent-frontend 的输出。所有新增字段均为**可选增量**，向后兼容矩阵见 §5。四个子项目（admin-backend / admin-frontend / agent-backend / agent-frontend）与 `specs/001-digital-human-platform/contracts/{admin-api,runtime-api-delta}.md` 必须同源同改。

---

## 1. 管理端：MCP 服务配置新增 `display_name`（中文名）

### 1.1 持久化结构（`platform-data/mcp-services.json`）

```jsonc
{
  "items": {
    "jev_agent": {
      "name": "jev_agent",
      "display_name": "排产决策助手",          // 新增：可选；缺省/未配置为 ""
      "description": "提供排产推演与结果查询能力", // 既有：中文介绍
      "transport": "http",
      "url": "http://...",
      "allowed_tools": ["run_pipeline"],
      "tool_labels": { "run_pipeline": "启动推演" },
      "headers": { "X-MCP-Token": "..." },
      "updated_at": "2026-12-18T08:00:00.000Z"
    }
  }
}
```

- 读取存量文档时，`display_name` 缺失 / 非字符串 → 归一为 `''`（`sanitize`）。
- 写入沿用既有 `PlatformStore` 原子替换与 revision 乐观并发（409 `ADM_REVISION_CONFLICT` 语义不变）。

### 1.2 字段校验与更新语义

| 输入 | 结果 |
| --- | --- |
| 创建时缺省 / `""` | 存储 `""` |
| 创建时字符串 `s` | `s.trim()`，须为单行（不含换行与控制字符）且码点数 ≤ 40，否则 400 `VALIDATION_FAILED` |
| 更新时缺省（`undefined`） | **保留原值**（旧客户端编辑不丢中文名） |
| 更新时 `""` | 清空为 `""` |
| 更新时合法字符串 | trim 后替换 |
| 非字符串 / 控制字符 / >40 字 | 400 `VALIDATION_FAILED`，message 指明 `display_name` 约束（中文） |

错误响应保持全站统一 `{ code, message, detail }`，沿用既有 `ADM/VALIDATION_FAILED` 等错误码，**不新增错误码**（`check:contract` 需保持通过）。

### 1.3 接口增量

| 接口 | 变更 |
| --- | --- |
| `POST /api/admin/mcp/services` 请求体 | 新增可选 `display_name?: string` |
| `PUT /api/admin/mcp/services/:name` 请求体 | 新增可选 `display_name?: string`（缺省保留原值） |
| `GET /api/admin/mcp/services`（列表项） | 响应项新增 `display_name: string`（恒存在，未配置为 `""`） |
| `GET /api/admin/mcp/services/:name`、创建/保存响应 | 响应新增 `display_name: string` |

其余既有字段、状态码、错误码、revision 语义与探测接口（`/probe`、`/:name/test`、`/stats`）零变更。

---

## 2. 部署物化：`MCP.json` 条目新增 `display_name` / `description`

由 `admin-backend/src/domain/deploy/materialize.ts` 的 `buildMcpServerEntry` 生成：

```jsonc
{
  "name": "jev_agent",
  "transport": "http",
  "url": "http://...",
  "headers": { "X-MCP-Token": "..." },
  "display_name": "排产决策助手",           // 仅管理端非空时写入
  "description": "提供排产推演与结果查询能力", // 仅管理端非空时写入
  "allowed_tools": ["run_pipeline"],
  "tool_labels": { "run_pipeline": "启动推演" }
}
```

- 两个键均**仅在非空时写入**；管理端为空的存量服务物化产物与现状一致（不含这两个键）。
- 其它键的物化规则（`headers` 非空写、`file_args` 非空写、`confirmation !== never` 写、`tool_labels` 按白名单过滤孤儿键等）保持现状不变。

---

## 3. 运行期解析（agent-backend `loadMcpServers`）

- `McpServerConfig` 新增 `displayName?: string`、`description?: string`。
- 解析规则：
  - 键缺失、`null`、非字符串、trim 后为空 → **字段缺省**（不赋值）。
  - trim 后非空字符串 → 赋值（trim 后）。
  - 两字段的任何取值问题 **MUST NOT** 抛出 `AgentConfigError`，不影响该数字人加载与 MCP 建连。
- 既有字段解析（含未知键忽略、`allowed_tools` / `tool_labels` / `headers` 严格校验）原样保留。

---

## 4. agent-backend 对 agent-frontend 的输出增量

### 4.1 能力视图对象（统一形状）

```jsonc
// McpServerCapabilityView（全部字段由显式白名单构造；不含 headers/url/command/args 等）
{
  "name": "jev_agent",
  "transport": "http",
  "display_name": "排产决策助手",      // "" = 未配置（前端回退英文名）
  "description": "提供排产推演与结果查询能力", // "" = 未配置（前端显示「暂无介绍」）
  "tool_count": 2,                    // number | null；null = 未配置白名单且尚无已发现工具
  "tools": [
    {
      "name": "run_pipeline",
      "label": "启动推演",            // tool_labels → 发现工具 title → 原始 name，恒非空
      "description": "启动一次排产推演流程" // 运行期发现工具 description（trim，≤240 字符，缺失为 ""）
    }
  ]
}
```

派生规则与不变量以 [data-model.md](../data-model.md) §4 为准：`tool_count === null ? tools.length === 0 : tools.length === tool_count`。

### 4.2 `GET /api/agents/:name`（数字人详情）

- `mcp_servers[]` 由 `{ name, transport }` 扩展为能力视图 + 可选 `status`：

```jsonc
{
  "agent_name": "demo",
  "intro": "...",
  "welcome": "...",
  "starters": [],
  "soul": "...",
  "skills": [],
  "enabled_tools": [],
  "mcp_servers": [
    {
      "name": "jev_agent",
      "transport": "http",
      "display_name": "排产决策助手",
      "description": "提供排产推演与结果查询能力",
      "tool_count": 2,
      "tools": [{ "name": "run_pipeline", "label": "启动推演", "description": "..." }],
      "status": "connected" // 仅当前选中且池中有实例时出现；非当前数字人省略此键
    }
  ]
}
```

- **当前选中数字人且实例存在**：`status` 与运行期发现工具（含说明）一并合并，结果与 §4.3 快照逐字段一致。
- **非当前数字人或无实例**：无 `status` 键；`tools` 由配置白名单与 `tool_labels` 生成（`description` 为 `""`，`tool_count` 按白名单长度；白名单为空 → `tool_count: null, tools: []`）。
- 其它字段（`intro / skills / starters / enabled_tools / soul` 等）零变更。

### 4.3 快照端点与 SSE

涉及：`GET /api/agents/current/mcp`、`POST /api/agents/current/mcp/warm`、SSE `GET /api/agents/current/mcp/events`（事件 `mcp-status`）。

```jsonc
{
  "agent_name": "demo",
  "mcp_servers": [
    {
      "name": "jev_agent",
      "transport": "http",
      "status": "connected",
      "display_name": "排产决策助手",
      "description": "提供排产推演与结果查询能力",
      "tool_count": 2,
      "tools": [
        { "name": "run_pipeline", "label": "启动推演", "description": "..." }
      ]
    }
  ]
}
```

- 每一项均包含 `status`（`connected | failed | unknown`）与全部能力字段；`agent_name: null` 时 `mcp_servers: []` 不变。
- 三个来源使用同一投影函数，形状完全一致；`warm` 的幂等/超时/不抛业务错语义不变。
- **只读约束**：构建快照时不得调用 MCP `tools/list` 或任何网络请求；`tools` 仅来自实例内 `toolListCache` 缓存。
- 推送触发沿用既有 `onStatusChange → mcpEvents` 机制；本次不新增独立轮询或推送通道。

### 4.4 安全与隐私约束

- 上述任何响应 / SSE 载荷 **MUST NOT** 包含 MCP 配置的 `headers`（访问令牌）、`url`、`command`、`args`、`file_args`、`rules_fields`、`confirmation` 等内部字段。
- 投影必须显式构造返回对象（禁止对象展开整份配置）。
- 工具说明来自 MCP 服务端 `tools/list` 的 `description`（仅此一个字段），不带 `inputSchema` 等参数结构。

---

## 5. 兼容矩阵与验证点

| 组合 | 预期 | 必须有的自动化用例 |
| --- | --- | --- |
| 新 admin-backend + 旧 `mcp-services.json` | 读取成功，`display_name` 归一为 `""` | `admin-backend` 配置读取单测 |
| 旧 admin-frontend + 新 admin-backend | PUT 不带 `display_name` 时保留原值 | `admin-backend` 更新语义单测 |
| 新 `MCP.json` + 旧 agent-backend | 新键被忽略、不报错 | `agent-backend` 解析兼容用例（含未知键） |
| 旧 `MCP.json` + 新 agent-backend | `display_name`/`description` 缺省，回退展示 | `agent-backend` 解析用例 + 前端回退用例 |
| 新 agent-backend + 旧 agent-frontend | 旧前端忽略新增字段，既有 `{name,transport,status}` 消费不变 | 契约文档 + 既有响应字段不变断言 |
| 新 agent-frontend + 旧 agent-backend | 缺失字段全部兜底，不报错、不空白 | `utils/mcp-capability.spec.ts` 兜底用例 |
| 当前数字人两个入口 | 能力字段逐字段一致 | `agent-backend` 路由一致性集成测试 |

---

## 6. 需同步更新的既有契约文档

- `specs/001-digital-human-platform/contracts/admin-api.md`：MCP 服务配置字段表/示例补充 `display_name`（可选、中文名、校验规则、更新保留语义）。
- `specs/001-digital-human-platform/contracts/runtime-api-delta.md`：追加 `R25 MCP 能力视图`（新增配置字段 + 物化键 + 详情/快照/SSE 字段 + 兼容矩阵），更新 `GET /api/agents/:name` 与 `GET /api/agents/current/mcp` 既有示例中的 `mcp_servers` 形状（标注增量字段与缺省省略规则）。
