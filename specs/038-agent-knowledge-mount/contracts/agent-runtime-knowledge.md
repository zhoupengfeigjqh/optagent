# Contract: 运行环境知识库配置与内置工具（agent-backend）

**Feature**: 038-agent-knowledge-mount | **Date**: 2026-12-19

本文件定义 `admin-backend` 物化产物与 `agent-backend` 运行环境之间的文件契约、内置工具契约、服务鉴权与失败/错误语义。知识库**不经过** MCP（不读 `MCP.json`、不建 MCP 客户端、不出现在 MCP 工具前缀命名空间）。

---

## 1. `KNOWLEDGE.json`（部署产物）

**位置**：`.opt-agent/users/{userId}/agents/{agentName}/KNOWLEDGE.json`（与 `SOUL.md`、`MCP.json`、`scenario.json` 同级）。

**写入规则（`admin-backend` `buildAgentArtifact`）**：

- `knowledge_bases.length === 0`：**不生成**该文件（保持未挂载数字人产物与改造前逐字节一致）。
- `knowledge_bases.length > 0`：生成 UTF-8、2 空格缩进、末尾换行的 JSON：

```json
{
  "bases": ["产品手册", "故障排查"],
  "mode": "vector",
  "top_k": 5,
  "summary_threshold": 0.5,
  "text_threshold": 0.5
}
```

**读取规则（`agent-backend` `loadAgentConfig`）**：

| 状态 | 行为 |
|---|---|
| 文件不存在 | `knowledge = undefined`（未挂载，不注入工具；存量部署目录兼容） |
| JSON 解析失败 / 非对象 / `bases` 非字符串数组 / `mode` 非枚举 / `top_k` 非 1..30 整数 / `summary_threshold` 或 `text_threshold` 缺失、非数字或不在 0..1 | 抛 `AgentConfigError`（`KNOWLEDGE.json 配置无效：...`），沿用现有配置损坏口径；**不**静默当作未挂载/不默认补值 |
| `bases` 为空数组 | 视为未挂载（`undefined`），不注入工具 |
| `bases` 含空项/重复 | 由严格校验拒绝（抛 `AgentConfigError`）；物化侧保证不会产生 |
| `bases` 数量 > 20 | 由严格校验拒绝（抛 `AgentConfigError`）；物化侧保证不会产生 |
| 合法非空 | 解析为 `KnowledgeSearchConfig { bases, mode, top_k, summary_threshold, text_threshold }` |

---

## 2. 服务 JWT（`agent-backend` → `admin-backend` 内部端点）

- 算法：HS256，密钥：`AUTH_SECRET`（两服务现有共享环境变量，≥16 字符）。
- 签发（`agent-backend` 每次调用或缓存 ≤30s 复用）：
  - `iss`: `optagent-agent-backend`
  - `aud`: `optagent-admin-internal`
  - `sub`: `agent-backend`
  - `iat`: now（秒）
  - `exp`: now + 60（秒，不超过 60）
  - `jti`: 随机 UUID（`jose` 既有依赖，不新增包）
- 校验（`admin-backend` `POST /internal/knowledge/search` 前置）：签名、`exp`、`iss`、`aud`、`sub` 全匹配；任一失败返回 401 `ADM_UNAUTHENTICATED`。
- `agent-backend` 未配置 `AUTH_SECRET`（legacy 单用户模式）时：不发起请求，工具直接返回可读失败（`未配置内部服务凭据，无法检索知识库`）。

---

## 3. 内置工具 `knowledge_search`

### 3.1 暴露条件

- 仅当 `bundle.knowledge` 存在（挂载 ≥1 个知识库）时，追加到本次运行的 `tools` 数组；未挂载时**不出现**在任何工具清单中（`RunRuntime.availableTools`、模型请求 `tools` 均无）。
- 工具名：`knowledge_search`（无 MCP 服务前缀）。
- 不得在任何情况下由模型通过工具参数改变 `bases`、`mode`、`top_k`、`summary_threshold`、`text_threshold`。

### 3.2 工具定义

```jsonc
{
  "name": "knowledge_search",
  "label": "知识库检索",
  "description": "在数字人已挂载的知识库中检索与问题相关的切片。仅当需要查询平台/业务资料时调用；每次只能传入查询语句 query，系统中的知识库范围与检索参数由配置固定。可用知识库：产品手册、故障排查。",
  "parameters": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "minLength": 1,
        "maxLength": 1000,
        "description": "要在知识库中检索的自然语言问题或关键词"
      }
    },
    "required": ["query"],
    "additionalProperties": false
  }
}
```

- `description` 中的知识库名称由运行期配置动态拼接（不访问网络获取平台清单）；名称过长时按配置原样列出（最多 20 个）。
- 入参校验：`query` 必须为字符串，trim 后非空且长度 ≤1000；否则返回工具失败结果（不发送 HTTP）。其他多余字段即使出现也被忽略（处理器只读取 `query`；服务端固定配置）。

### 3.3 执行契约

处理器取 `bundle.knowledge = { bases, mode, top_k, summary_threshold, text_threshold }`，调用：

```
POST {ADMIN_BACKEND_URL}/internal/knowledge/search
Authorization: Bearer <service-jwt>
X-Request-Id: <本轮 run/request 关联 ID>
Content-Type: application/json

{ "query": "<trim(query)>", "kb_names": bases, "mode": mode, "top_k": top_k,
  "summary_threshold": summary_threshold, "text_threshold": text_threshold }
```

- 超时：`KNOWLEDGE_SEARCH_TIMEOUT_MS = 30_000`（客户端级 `AbortSignal.timeout`，常量定义在 `agent-backend` 知识模块）——必须大于 `admin-backend` 的 `VECTOR_SERVICE_TIMEOUT_MS` 默认 15s。
- 重试：**不做自动重试**（上限 0 次），避免叠加外部长耗时；外部检索失败由 `admin-backend` 以统一错误信封（503 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`）返回，不降级本地。
- 响应状态：
  - `200`：解析为 `KbSearchResult` 并转成工具成功结果（见 3.4）。
  - `400` / `401` / `403` / `404` / `5xx`：读取统一错误信封 `error.message`，返回工具失败结果，错误码按响应 `error.code`（无则 `KNOWLEDGE_SEARCH_FAILED`）。
  - 网络错误 / 超时 / 非 JSON 响应：返回工具失败结果（`KNOWLEDGE_SEARCH_TIMEOUT` / `KNOWLEDGE_SEARCH_FAILED`），消息可读（如"知识库检索超时，请稍后重试或告知用户稍后再试"）。
- **不得**在失败时返回空命中字符串冒充成功。

### 3.4 工具成功结果格式

返回 `textResult(JSON.stringify(payload))`，`payload` 为对模型/前端均友好的稳定 JSON：

```json
{
  "note": "",
  "total_chunks": 24,
  "elapsed_ms": 186,
  "hits": [
    {
      "kb_name": "产品手册",
      "file_name": "管理员操作指南.pdf",
      "chunk_index": 2,
      "score": 0.87,
      "text": "……"
    }
  ]
}
```

约束：

- `hits` 按服务端返回顺序，最多 `top_k` 条；每条必含 `kb_name`、`file_name`、`chunk_index`、`score`、`text`（`summary`、`keywords`、`questions` 透传保留，不额外截断正文——截断策略沿用服务端返回值）。
- 空命中：工具仍为成功结果，`hits: []`，`note` 传递服务端说明（若服务端 `note` 为空则补 `"未命中相关切片"`）；模型须如实告知用户，不编造来源。
- 外部向量服务失败/超时不降级：`admin-backend` 返回 503，工具按 3.5 返回工具失败结果（可读错误 + 错误码）。
- 缺失/失效知识库的说明在 `note` 透传。

### 3.5 工具失败结果与用户可见性

- 使用既有 `toolErrorResult(message, code)` 返回（例如 `TOOL_ERROR` 结构），触发现有失败卡片（红），不得静默消失。
- 对话继续执行（模型收到失败结果后可解释或重试）；不导致整轮对话异常终止。
- 错误消息面向模型/用户均可读：`知识库检索失败：<服务端 message>` / `知识库检索超时，请稍后重试` / `未配置内部服务凭据，无法检索知识库`。

### 3.6 规则/权限闸门

- `knowledge_search` 必须加入 `agent-factory` 的 `builtinNames` 集合，使其按内置工具口径通过工具规则闸门与本体作用域守卫（与既有内置工具一致，不被误判为未授权 MCP 工具）。
- 不加入静态 `BUILTIN_TOOL_CATALOG`；`/api/builtin-tools` 与管理端内置工具目录保持不变。

### 3.7 日志

`agent-backend`（每次工具执行完成，成功/失败/超时均记）：

```json
{
  "event": "agent.knowledge_search",
  "alert": false,
  "user_id": "u001",
  "agent_name": "客服助手",
  "thread_id": "t-abc",
  "x_request_id": "chat-abc",
  "kb_count": 2,
  "mode": "vector",
  "top_k": 5,
  "summary_threshold": 0.5,
  "text_threshold": 0.5,
  "outcome": "ok",
  "hit_count": 5,
  "duration_ms": 213,
  "error": null
}
```

- `outcome`: `ok | empty | timeout | error`（已无 `degraded`）。
- 不记录 `query` 与切片正文（避免敏感数据落日志）；`x_request_id` 与 `admin-backend` 的 `knowledge.agent_search` 日志关联。

### 3.8 未配置/未挂载时的行为对照（SC-007）

| 场景 | 工具清单 | 工具调用 |
|---|---|---|
| 旧部署目录无 `KNOWLEDGE.json` | 与改造前一致（无 `knowledge_search`） | 模型无此工具；伪造调用被运行框架拒绝 |
| 设计态未挂载知识库 | 同上（重新部署后产物无该文件） | 同上 |
| 挂载 1..N 个知识库并重新部署 | 追加 `knowledge_search` 一项 | 仅检索配置的 bases 并集 |
| 管理员修改知识库配置（含召回数/阈值）并重新部署 | `KNOWLEDGE.json` 纳入 `computeConfigFingerprint`，目录替换后下一次请求重建实例 | 新 bases/mode/top_k/summary_threshold/text_threshold |
| 管理员修改配置但未重新部署 | 旧配置（工具照旧） | 旧 bases/mode/top_k/summary_threshold/text_threshold |
