# 接口契约：数字人 AI 生成草稿（管理端）

**端点**：`POST /api/admin/agents/ai-draft`
**鉴权**：管理端鉴权（沿用 `server.ts` 的 `onRequest` 守卫）：未登录 401 `ADM_UNAUTHENTICATED`，非管理员 403 `ADM_FORBIDDEN`
**请求头**：`Content-Type: application/json`、`Accept: text/event-stream`
**响应（成功）**：`200 text/event-stream`（4 类事件，见 §3）
**错误信封（非流 / 流内）**：`{ "error": { "code": string, "message": string, "details"?: unknown } }`（与 `admin-backend/src/server.ts` 全局错误处理器一致）

> 契约同步要求（宪章原则七）：本文件、`admin-frontend` 类型（`api/agent-ai.ts`）、`admin-backend` 请求/响应结构与测试四处同改；新增错误码须在 `specs/001-digital-human-platform/contracts/admin-api.md` §0.4 登记并经 `npm run check:contract` 验证。**不得定义无消费者字段。**

---

## 1. 请求体 `AgentAiDraftRequest`

```json
{
  "requirement": "根据多源传感器数据预测设备剩余寿命并给出维护建议",
  "name": "立库预测性维护数字人",
  "expected_output": "输出健康指数、剩余寿命区间与带时间窗口的维护建议",
  "style": "专业严谨，先给结论再给依据",
  "input_types": ["excel"],
  "preferred_resources": { "mcp_services": ["predictive-maintenance"], "skills": ["device-maintenance"] },
  "forbidden": ["不要编造数据", "不要修改工具返回的数值"],
  "switches": { "intent_focus": true }
}
```

| 字段 | 类型 | 必填 | 取值/约束 | 失败码 |
|---|---|---|---|---|
| `requirement` | `string` | 是 | 去空白后 10~2000 字（计数按 UTF-16 长度） | 400 `VALIDATION_FAILED` |
| `name` | `string` | 否 | ≤64、`isSafeName`（无 `/` `\` `..` 控制字符）、不与既有数字人重名 | 409 `ADM_AGENT_NAME_TAKEN`（与保存路径同码：名称非法或已存在） |
| `expected_output` | `string` | 否 | ≤500 | 400 `VALIDATION_FAILED` |
| `style` | `string` | 否 | ≤200 | 400 `VALIDATION_FAILED` |
| `input_types` | `Array<'excel'\|'image'\|'text'\|'none'>` | 否 | 去重；未知值或 `none` 与其他值共存 → 拒绝 | 400 `VALIDATION_FAILED` |
| `preferred_resources` | `{ mcp_services?: string[]; skills?: string[] }` | 否 | 数组元素必须存在于当前目录（`ctx.catalog.snapshot()` 同源）；未知值拒绝并在 `details` 列出 | 400 `VALIDATION_FAILED` |
| `forbidden` | `string[]` | 否 | 去重；单条 ≤100；≤20 条 | 400 `VALIDATION_FAILED` |
| `switches` | `{ intent_focus?, input_rewrite?, term_normalize?, task_planning?, next_action_hints? }` | 否 | 布尔，缺省 `false`；归一规则见 `data-model.md` §5 | 400 `VALIDATION_FAILED` |

其他：
- 未知顶层字段忽略（沿用既有宽松入参口径）。
- 不接收目录白名单（服务端自行读取 `ctx.catalog` / `ctx.agents.names()`）。
- 目录白名单中的 `builtin_tools` 仅作为模型上下文参考（提示词内说明），**不进入草稿任何字段**（`draft` 无内置工具字段，`soul.starters[].tools` 恒为 `[]`）；`builtin_tools` 读取异常只影响提示词上下文，不影响生成与草稿结构。

## 2. 非流式响应（开流前失败）

`hijack` 之前发生的失败返回普通 JSON 错误信封：

| HTTP | code | 语义 |
|---|---|---|
| 400 | `VALIDATION_FAILED` | 请求参数非法（含未知 `preferred_resources`、非法 `input_types`、需求长度越界） |
| 401 | `ADM_UNAUTHENTICATED` | 未登录 |
| 403 | `ADM_FORBIDDEN` | 非管理员 |
| 409 | `ADM_AGENT_NAME_TAKEN` | 用户填写的 `name` 非法或已存在 |
| 503 | `ADM_AGENT_AI_UNAVAILABLE` | 未配置生成模型（`AGENT_AI_LLM_API_URL` 为空） |
| 503 | `SERVICE_UNAVAILABLE` | 读取目录 / 数字人清单 / 运行环境目录失败（目录不可读；消息可读） |

## 3. 流式事件（`200 text/event-stream`）

**响应头（200）**：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`Connection: keep-alive`、`X-Accel-Buffering: no`（禁止反向代理缓冲；集成测试按此断言）。

事件编码：`event: <name>\ndata: <单行 JSON>\n\n`；保活：每 10s `: keep-alive\n\n`（注释行，客户端忽略）。

### 3.1 `step`

```json
{ "step": "parse", "status": "start", "message": "解析需求描述" }
```

- `step`：`parse | match | soul | capabilities | validate`；`status`：`start | done | failed`。
- 顺序与语义（服务端处理阶段，均真实发生）：
  1. `parse`：请求校验、构建提示词上下文（用户文本按数据块提供）；**首个 `start` 必须在开流后立即发送**（≤1s）。
  2. `match`：读取目录与数字人清单快照，组装白名单与用户预选锁定集合。
  3. `soul`：调用模型（等待期间保持流保活）；返回后解析并逐字段下发 `soul_delta`。
  4. `capabilities`：白名单过滤模型资源选择、合并用户预选；推导开关/知识检索/场景。
  5. `validate`：裁剪、开关归一、保存同源整份校验；汇总 `warnings`。
- 任一步失败：先发 `step`（`status: "failed"`），随后发 `error` 并关闭流。

### 3.2 `soul_delta`

```json
{ "field": "mission", "delta": "你是一名……" }
```

- `field` 取 `intro | welcome | mission | capability_tags | forbidden | prompt_extra | starters`。
- 每字段**只发一次**整段值：`delta` 为该字段完整值（`capability_tags`/`forbidden`/`starters` 为数组，其余为字符串）。
- 客户端消费约定：按字段**整段赋值**（`streamed[field] = delta`），**不累加**；本版本不定义分片语义，若未来引入分片必须修订本契约并同步前端实现与测试。
- 顺序：`soul` 步骤 `start` 之后、`soul` 步骤 `done` 之前各字段各发一次。

### 3.3 `draft`（成功终态）

```json
{
  "draft": {
    "name": "立库预测性维护数字人",
    "soul": {
      "intro": "设备健康与剩余寿命分析专家",
      "welcome": "您好，我是立库预测性维护数字人！请上传传感器数据……",
      "starters": [{ "prompt": "请帮我分析我上传的文件。", "tools": [] }],
      "mission": "根据用户上传的多源传感器时序数据……",
      "capability_tags": ["预测性维护"],
      "forbidden": ["不要编造数据", "不要修改工具返回的数值"],
      "prompt_extra": "根据问题调用已挂载工具……\n仅依据工具返回结果作答；无法回答时直接说明，不要编造。",
      "next_action_hints": false,
      "next_action_hints_count": 3,
      "intent_focus": true,
      "intent_focus_depth": 0,
      "intent_focus_mode": "non_llm",
      "input_rewrite": false,
      "term_normalize": false,
      "task_planning": false
    },
    "mcp_services": ["predictive-maintenance"],
    "skills": ["device-maintenance"],
    "ontologies": [],
    "knowledge_bases": [],
    "knowledge_search": { "mode": "vector", "top_k": 5, "summary_threshold": 0.5, "text_threshold": 0.5 },
    "scenario": {
      "scenario": "立库预测性维护",
      "data_prep_dirs": ["算法规则", "立库预测性维护数据"],
      "data_prep_fields": {},
      "data_prep_uploads": { "立库预测性维护数据": [".xlsx", ".xls"] }
    }
  },
  "warnings": [
    { "code": "resource_unmatched", "field": "knowledge_bases", "message": "未匹配到可用的知识库，已留空，请在设计器按需挂载。" }
  ]
}
```

- `draft` 与 `AgentDesignPayload`（`admin-frontend/src/api/agent-types.ts`）同形；**不含** `code`、`revision`、`abnormal`、`abnormal_reason`、`updated_at`，也**不含**任何契约外字段。
- 字段值、兜底、归一、裁剪规则见 `data-model.md` §4~§6；`warnings` 为 `AgentAiWarning[]`（字段见 `data-model.md` §4）。
- 本端点**不落库**：不创建数字人、不生成 `code`、不写任何文件；落库仍由设计器保存调用 `POST /api/admin/agents`（新建）完成。

### 3.4 `error`（失败终态）

```json
{ "error": { "code": "ADM_AGENT_AI_TIMEOUT", "message": "生成超时，请重试或改用手动创建", "details": { "timeout_ms": 60000 } } }
```

`error.code` 取值：

| code | 语义（HTTP 状态码映射，用于非流式同一码时） | 触发 |
|---|---|---|
| `ADM_AGENT_AI_UNAVAILABLE` | 503 | 模型调用失败、上游非 2xx、网络错误、响应体缺 `choices[0].message.content`（模型层面不可用） |
| `ADM_AGENT_AI_TIMEOUT` | 504 | 模型调用超过 `AGENT_AI_LLM_TIMEOUT_MS` |
| `ADM_AGENT_AI_INVALID_OUTPUT` | 502 | 模型输出无法解析为协议 JSON / 缺必填内容字段 / 类型错误 / 最终整份校验仍失败（`details` 附校验消息） |

> 流已建立后 HTTP 状态码固定为 200；`error` 事件即终态失败，前端 MUST 按失败处理（不得当作成功）。这是 SSE 传输形态的必然，不是"以 2xx 掩盖失败"（接口契约明确：出错必须发 `error` 事件，且不发送 `draft`）。

关闭语义：`draft` 或 `error` 事件发出后服务端结束响应流。

### 3.5 取消与超时

- 客户端断开连接（`AbortController.abort()` / 关闭弹窗 / 取消生成）：服务端在 `req.raw` `close` 事件上中止上游模型请求，**不产生任何输出与副作用**。
- 模型超时：由 `AGENT_AI_LLM_TIMEOUT_MS` 控制（默认 60000，范围 5000~120000，越界按配置校验失败启动即报错）。
- 服务端不自动重试模型调用；重试由用户显式发起新请求。

### 3.6 日志字段（实现约束）

每次请求记录：`req_id`、管理员 ID、结果（`ok | error`）、错误码、耗时、warnings 数量、需求长度（不记录需求原文）、模型名、模型 token 用量（若上游返回）。失败记录上游错误摘要（不含模型请求全文）。

## 4. 配置项（`admin-backend`）

| 环境变量 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `AGENT_AI_LLM_API_URL` | `string`（完整 `/chat/completions` 地址） | 无（空 = 未配置） | 未配置 → 本端点 503 `ADM_AGENT_AI_UNAVAILABLE` |
| `AGENT_AI_LLM_API_KEY` | `string`（可选） | 无 | 若配置则 `Authorization: Bearer <key>` |
| `AGENT_AI_LLM_MODEL` | `string` | `deepseek-chat` | 请求体 `model` |
| `AGENT_AI_LLM_TIMEOUT_MS` | `int` | `60000` | 范围 `5000~120000`；超时 → `ADM_AGENT_AI_TIMEOUT` |

不与 `KB_LLM_*` 复用（见 `research.md` R3）。

## 5. 错误码登记（实现时四处同步）

新增 3 个错误码，需同步：

1. 本文件 §3.4 与 §2；
2. `specs/001-digital-human-platform/contracts/admin-api.md` §0.4 错误码总表（加三行）；
3. `admin-backend/src/domain/error-codes.ts`：`ERROR_CODES` 新增三键并在 `ERROR_STATUS` 映射 `503 / 504 / 502`；
4. `admin-frontend/src/constants/error-messages.ts`：`ADMIN_ERROR_CODES` 与 `ERROR_MESSAGES` 新增三键与可读文案；
5. 测试：`admin-backend` `npm run check:contract`、单测断言 `ERROR_STATUS`，前端单测断言 `ERROR_MESSAGES` 存在。

既有错误码复用（不新增）：`VALIDATION_FAILED`(400)、`ADM_AGENT_NAME_TAKEN`(409)、`SERVICE_UNAVAILABLE`(503)、`ADM_UNAUTHENTICATED`(401)、`ADM_FORBIDDEN`(403)。

## 6. 前端消费契约（`admin-frontend/src/api/agent-ai.ts`）

- 导出类型：`AgentAiDraftRequest`、`AgentAiStep`、`AgentAiSseEvent`（`step | soul_delta | draft | error`）、`AgentAiWarning`、`AgentAiDraftResult`（`draft: AgentDesignDraft; warnings: AgentAiWarning[]`，字段结构与后端 `draft` 同形，来自 `api/agent-types.ts`）。
- 函数签名：`streamAgentAiDraft(payload: AgentAiDraftRequest, options: { signal?: AbortSignal; onEvent: (event: AgentAiSseEvent) => void }): Promise<AgentAiDraftResult>`
  - 非 2xx：复用 `parseErrorResponse` 解析为 `ApiError`；
  - 流内 `error` 事件：转为 `ApiError` 抛出（`code`/`message`/`details` 取自 `error` 对象）；
  - 流结束但未收到 `draft`/`error`：抛出 `ApiError({ code: 'INVALID_RESPONSE', message: '生成连接意外中断，请重试' })`；
  - 正常结束：返回 `{ draft, warnings }`。
- 前端 MUST 不把目录白名单随请求上传，不用前端推导替代服务端校验结果。

## 7. 契约同步矩阵

| 契约点 | 文档 | 前端类型 | 后端结构 | 测试 |
|---|---|---|---|---|
| 请求/响应/事件 | 本文件 §1~§3 | `api/agent-ai.ts`、`api/agent-types.ts` | `admin-backend/src/domain/agent-ai/types.ts`、`routes/agent-ai.ts` | 后端 `tests/integration/agent-ai.spec.ts`、前端 `api/agent-ai.spec.ts` |
| 模板字段产出与兜底 | `data-model.md` §4~§6 | `composables/useAgentAiDraft.ts`、表单组件 | `domain/agent-ai/draft-builder.ts` | 两侧单测 |
| 错误码三枚 | 本文件 §5 + 001 契约 §0.4 | `constants/error-messages.ts` | `domain/error-codes.ts` + `ERROR_STATUS` | `npm run check:contract` + 集成断言 |
| 配置项 | 本文件 §4 | 不涉及 | `src/config.ts` | 单测（默认/越界） |
