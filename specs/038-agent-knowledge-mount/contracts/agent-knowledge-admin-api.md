# Contract: 管理端 HTTP API（admin-backend）

**Feature**: 038-agent-knowledge-mount | **Date**: 2026-12-19

统一约定：

- 业务前缀 `/api/admin`，鉴权沿用现有会话 Cookie + `ADM_UNAUTHENTICATED`/`ADM_FORBIDDEN`。
- 成功直接返回资源对象；失败响应统一信封：

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "可读中文提示", "details": {} } }
```

- 字段命名 snake_case；时间 ISO 8601；错误码定义在 `admin-backend/src/domain/error-codes.ts`。

---

## 1. `GET /api/admin/agents/catalog`（扩展响应）

新增 `knowledge_bases`：**全量**知识库候选（不受 `GET /api/admin/knowledge` 分页 8 条限制）。

响应（新增字段加粗）：

```json
{
  "builtin_tools": [],
  "builtin_tools_error": null,
  "mcp_services": [],
  "skills": [],
  "ontologies": [],
  "knowledge_bases": [
    {
      "name": "产品手册",
      "description": "产品使用说明",
      "created_at": "2026-12-15T08:00:00.000Z",
      "updated_at": "2026-12-18T09:00:00.000Z",
      "chunk_rule": {
        "mode": "token",
        "max_tokens": 300,
        "overlap": 50,
        "separator": "\\n\\n",
        "min_tokens": 10
      },
      "file_count": 3,
      "ready_file_count": 0,
      "chunk_count": 12,
      "active_task_count": 1
    }
  ]
}
```

- 类型与 `admin-frontend/src/api/knowledge-types.ts` 的 `KnowledgeListItem` 一致。
- 无知识库时返回 `[]`（不报错）。

## 2. 数字人设计读写（`/api/admin/agents`、`/api/admin/agents/:name`）

### 2.1 请求体（`POST` / `PUT`）新增字段

```jsonc
{
  "name": "客服助手",
  "soul": { /* 既有，不变 */ },
  "mcp_services": [],
  "skills": [],
  "ontologies": [],
  "scenario": { /* 既有，不变 */ },
  "revision": 3,
  // 新增（均可省略，省略取默认）：
  "knowledge_bases": ["产品手册", "故障排查"],
  "knowledge_search": { "mode": "vector", "top_k": 5, "summary_threshold": 0.5, "text_threshold": 0.5 }
}
```

约束：

| 字段 | 规则 | 错误 |
|---|---|---|
| `knowledge_bases` | 字符串数组；trim 后非空；无重复；数量 0~20；每个值必须存在于当前知识库清单 | 形状/重复/空值/超 20 → 400 `VALIDATION_FAILED`；不存在 → 400 `ADM_AGENT_INVALID_REF`（message 含"知识库"） |
| `knowledge_search.mode` | 省略 → `"vector"`；否则必须为 `"keyword" \| "vector" \| "hybrid"` | 400 `VALIDATION_FAILED` |
| `knowledge_search.top_k` | 省略 → `5`；否则必须为整数 `number`，`1 <= top_k <= 30`（拒绝字符串/小数/非数字） | 400 `VALIDATION_FAILED` |
| `knowledge_search.summary_threshold` | 省略 → `0.5`；否则必须为有限 `number`，`0 <= value <= 1`（拒绝字符串/越界/非数字）；摘要向量召回阈值 | 400 `VALIDATION_FAILED` |
| `knowledge_search.text_threshold` | 省略 → `0.5`；否则必须为有限 `number`，`0 <= value <= 1`（拒绝字符串/越界/非数字）；切片正文向量召回阈值 | 400 `VALIDATION_FAILED` |

> 语义：`summary_threshold` 仅指摘要向量召回阈值、`text_threshold` 仅指切片正文向量召回阈值；`mode=keyword` 时字段仍校验与保存（界面置灰禁用，不清空），关键词检索不使用阈值。

- 字段均省略时行为与改造前一致（老调用方零破坏）。
- `revision` 并发冲突沿用 409 `ADM_CONFIG_REVISION_CONFLICT`。

### 2.2 响应（`GET /api/admin/agents/:name`、`POST`/`PUT` 返回体）

新增字段始终出现（已归一）：

```json
{
  "name": "客服助手",
  "soul": {},
  "mcp_services": [],
  "skills": [],
  "ontologies": [],
  "scenario": {},
  "knowledge_bases": ["产品手册", "故障排查"],
  "knowledge_search": { "mode": "vector", "top_k": 5, "summary_threshold": 0.5, "text_threshold": 0.5 },
  "abnormal": false,
  "abnormal_reason": null,
  "updated_at": "2026-12-19T10:00:00.000Z",
  "revision": 4
}
```

读取归一规则见 `data-model.md` §1.3：旧文档/手改的缺失或越界值自动收敛为合法默认（`[]`、`vector`、`5`、两个阈值 `0.5`）。

### 2.3 列表（`GET /api/admin/agents`）异常字段

- 新增知识库失效时，`abnormal=true`，`abnormal_reason` 追加 `知识库「{name}」已失效`（多类异常仍以 `；` 连接，沿用既有逻辑）。
- `AgentListItem` 响应结构不变。

## 3. `GET /api/admin/references`（扩展 `target_type`）

`target_type` 可选值由 `mcp_service | skill | agent | user` 扩展为：

```
mcp_service | skill | knowledge | agent | user
```

> 说明：本次只新增 `knowledge` 分支，其余类型行为不变：

```
GET /api/admin/references?target_type=knowledge&target_name=产品手册
```

响应（结构不变）：

```json
{
  "target_type": "knowledge",
  "target_name": "产品手册",
  "affected": [{ "user_id": "u001", "agent_name": "客服助手" }]
}
```

匹配来源：所有数字人设计态 `knowledge_bases` 包含 `target_name`，再经用户-数字人链接展开为 `{user_id, agent_name}` 对（无链接时 `affected: []`）。

## 4. `DELETE /api/admin/knowledge/:name`（新增引用保护）

- 当存在任意数字人设计态引用该知识库时：**409**，知识库、文件、切片、任务与向量均不删除：

```json
{
  "error": {
    "code": "ADM_KB_IN_USE",
    "message": "知识库「产品手册」被数字人「客服助手」「售后助手」引用，请先解除引用后再删除",
    "details": { "agents": ["客服助手", "售后助手"] }
  }
}
```

- 校验基于当前已加载设计态（`ctx.agents.refSources()`）；被引用数字人名称去重升序排列；`message` MUST 列出全部受影响数字人名（供前端直接展示），`details.agents` 为同一份去重升序清单。
- 无引用时保持既有行为：删除成功 → 204。
- 错误码增量：`ERROR_CODES.ADM_KB_IN_USE = 'ADM_KB_IN_USE'`，`ERROR_STATUS` 映射 `409`；并同步 `admin-frontend/src/constants/error-messages.ts`（`ADMIN_ERROR_CODES` + `ERROR_MESSAGES`）与 `specs/001-digital-human-platform/contracts/admin-api.md` §0.4（`check:contract` 四处同步）。

## 5. `POST /internal/knowledge/search`（新增内部端点）

> 不在 `/api/admin` 前缀下，不经网关对外暴露；不适用管理端会话鉴权，使用服务 JWT（见 `agent-runtime-knowledge.md` §2）。

**请求头**

| Header | 必填 | 说明 |
|---|---|---|
| `Content-Type` | 是 | `application/json` |
| `Authorization` | 是 | `Bearer <service-jwt>`；`iss=optagent-agent-backend`、`aud=optagent-admin-internal`、`sub=agent-backend`、`exp` 剩余 ≤60s、HS256 由 `AUTH_SECRET` 签名 |
| `X-Request-Id` | 否 | 调用方请求/对话关联 ID，仅写日志 |

**请求体**

```json
{
  "query": "如何重置管理员密码？",
  "kb_names": ["产品手册", "故障排查"],
  "mode": "vector",
  "top_k": 5,
  "summary_threshold": 0.5,
  "text_threshold": 0.5
}
```

| 字段 | 类型 | 校验 |
|---|---|---|
| `query` | `string` | trim 后长度 1..1000 |
| `kb_names` | `string[]` | 长度 1..20；每项 trim 后非空、≤64 字符；无重复 |
| `mode` | `"keyword" \| "vector" \| "hybrid"` | 必填枚举 |
| `top_k` | `number` | 必填整数 1..30 |
| `summary_threshold` | `number` | 必填有限数字 0..1，映射为外部 `thresholds.summary` |
| `text_threshold` | `number` | 必填有限数字 0..1，映射为外部 `thresholds.text` |

任意校验失败 → 400 `VALIDATION_FAILED`（message 指明字段）。单库命中测试请求 `POST /api/admin/knowledge/:name/search` 同样要求 `top_k`、`summary_threshold`、`text_threshold`（前端命中测试面板与数字人设计共用同一检索配置控件）。

**响应 200：`KbSearchResult`（命中含 `kb_name`）**

```json
{
  "mode": "vector",
  "query": "如何重置管理员密码？",
  "total_chunks": 24,
  "elapsed_ms": 186,
  "hits": [
    {
      "kb_name": "产品手册",
      "file_id": "f_abc",
      "file_name": "管理员操作指南.pdf",
      "chunk_index": 2,
      "text": "……",
      "summary": "……",
      "keywords": ["管理员", "密码"],
      "questions": ["……"],
      "score": 0.87,
      "keyword_score": 0.42,
      "vector_score": 0.87,
      "vector_path": "summary"
    }
  ],
  "note": ""
}
```

行为契约：

- 范围严格等于 `kb_names` 中仍存在的知识库并集，**不**扩大到其他库。
- 命中按 `score` 降序，最多 `top_k` 条；`mode` 与相似度阈值语义与命中测试一致，均使用请求显式下发的 `summary_threshold` / `text_threshold`（不读服务端环境变量配置）。
- `kb_names` 中不存在的库被跳过；`note` 追加（如 `以下知识库已失效：x`）；若全部不存在 → 200、`hits: []`、`total_chunks: 0`、`note: "所选知识库均已失效"`。
- 统一使用外部向量服务（`VECTOR_SERVICE_URL` 必填，未配置拒绝启动）；外部失败/超时（`VECTOR_SERVICE_TIMEOUT_MS`，默认 15s）/响应非法 → 503 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE` 统一错误信封，**不降级本地**。
- 检索内部异常 → 500 `INTERNAL_ERROR` 统一信封（不得 200 空命中掩盖）。
- 空命中（库存在但无匹配/无切片）：200、`hits: []`、`note` 给出说明（如 `未命中相关切片` / `所选知识库尚未生成切片`）。
- 响应 `KbSearchResult` 不含 `engine`/`degraded`；单库命中测试接口 `/api/admin/knowledge/:name/search` 同样统一走外部检索、不降级（响应命中新增 `kb_name`，切片详情不再返回 `embedding`，`chunks` 不再含向量字段）。

**错误响应**

| 场景 | HTTP | 错误码 |
|---|---|---|
| 服务 JWT 缺失/签名/claims/过期失败 | 401 | `ADM_UNAUTHENTICATED` |
| 请求体校验失败 | 400 | `VALIDATION_FAILED` |
| 外部检索服务不可用（超时/非 2xx/响应非法） | 503 | `ADM_KB_VECTOR_SERVICE_UNAVAILABLE` |
| 检索内部异常 | 500 | `INTERNAL_ERROR` |

**日志（级别 warn/info，不记录正文与问题内容）**

```json
{
  "event": "knowledge.agent_search",
  "req_id": "r-123",
  "x_request_id": "chat-abc",
  "kb_count": 2,
  "mode": "vector",
  "top_k": 5,
  "summary_threshold": 0.5,
  "text_threshold": 0.5,
  "hit_count": 5,
  "duration_ms": 1521,
  "status": "ok"
}
```

## 6. 运行配置清理（文件变更，无接口）

- 删除 `admin-backend/.platform-data/mcp-services.json` 中 `name === "knowledge-base"` 的整条记录；保留其余条目、数组顺序与文件格式（2 空格缩进 + 末尾换行）。
- 清理后：`GET /api/admin/mcp-services` 不再出现 `knowledge-base`；既有 MCP 探测/调用统计/其他服务不受影响。
- 已核对：`.platform-data/agents/*.json` 与 `.opt-agent/users/*/agents/*/MCP.json` 均未引用 `knowledge-base`。

## 7. 前端类型同步（`admin-frontend`）

- `api/agent-types.ts`：

```ts
export type KbSearchMode = 'keyword' | 'vector' | 'hybrid'   // 可从 knowledge-types 复用/导出

export interface KnowledgeSearchConfig {
  mode: KbSearchMode
  top_k: number
  summary_threshold: number
  text_threshold: number
}

export interface AgentDesign {
  // 既有字段...
  knowledge_bases?: string[]
  knowledge_search?: KnowledgeSearchConfig
}

export interface AgentDesignPayload {
  // 既有字段...
  knowledge_bases?: string[]
  knowledge_search?: KnowledgeSearchConfig
}
```

> 注：为兼容尚未补齐新字段的存量前端测试夹具，TypeScript 侧声明为可选；服务端读写响应**始终**带回归一后的字段（见 §2.2），因此生产运行时可直接使用默认值。

- `api/agents.ts`：`AgentCatalog` 增加 `knowledge_bases: KnowledgeListItem[]`（从 `./knowledge-types` 导入）。
- `api/knowledge-types.ts`：`KbSearchHit` 增加 `kb_name: string`；`KbSearchMode` 供设计态类型复用。
