# Research: 数字人 AI 生成（041-agent-ai-design）

> 本文件固化规格中所有待定决策的结论与备选方案。实现阶段不得偏离；如需变更，回写本文件与 `spec.md` 修订记录。

## R1 端点形态：`POST /api/admin/agents/ai-draft` + SSE 流式

- **结论**：新增管理端端点 `POST /api/admin/agents/ai-draft`，响应 `text/event-stream`；事件集：`step`、`soul_delta`、`draft`、`error`（见 `contracts/admin-agent-ai-draft.md`）。
- **理由**：需要"实时过程 + 可取消 + 首事件快"；生成是外部长耗时调用，同步等待无反馈、无法中途取消。
- **备选与否决**：
  - 同步 JSON（等模型返回后一次性响应）：无过程、不可取消、长等待体验差，且不满足用户对"实时设计过程"的预期。
  - 任务 ID + 轮询：引入任务态与存储（违反"生成无副作用"），复杂度不成比例。
  - 复用 WebSocket：管理端现有全为 HTTP，引入第二套传输无必要。
- **实现要点**：Fastify 5 原生 `reply.hijack()` + `reply.raw.writeHead`，事件以 `event: <name>\ndata: <json>\n\n` 编码；开流后每 10s 写 `: keep-alive\n\n` 注释行防止代理超时；`req.raw.on('close')` 触发 `AbortController.abort()` 中止上游模型请求。
- **说明**：`admin-backend` 此前没有 SSE 端点，本特性首次引入；SSE 编码与解析均为手写（宪章原则六允许：原生能力替代封装库）。

## R2 模型输出形态：单次非流式调用 + 结构化 JSON，逐字段下发

- **结论**：一次模型调用（`/chat/completions`，`stream` 缺省 false）产出结构化 JSON（内容字段 + 资源选择）；服务端逐字段发送 `soul_delta`（每字段一次整段值），前端负责逐字展示动画（受 `prefers-reduced-motion` 降级）。
- **理由**：① 模型直接流式输出 JSON 文本碎片，前端无法安全解析与展示，且在解析前拿不到结构化字段；② 一次调用降低延迟与成本；③ 首事件（`step: parse`）在本地即时发出，满足 SC-005 首事件 ≤1s；④ `soul_delta` 定义为增量，未来若改为上游流式可发多次，兼容。
- **备选与否决**：
  - 上游流式透传 `content_delta`：JSON 碎片无法直接渲染为"灵魂设定"字段，需二次缓冲，复杂度高且无实际收益。
  - 两次调用（先选资源、再写内容）：资源选择可由同一次输出携带并经服务端白名单校验，增加一次调用只增延迟与失败面。

## R3 模型配置：新增独立 `AGENT_AI_LLM_*`，不复用 `KB_LLM_*`

- **结论**：`admin-backend/src/config.ts` 新增：
  - `AGENT_AI_LLM_API_URL`（OpenAI 兼容 `/chat/completions` 完整地址；未配置 = 功能不可用）
  - `AGENT_AI_LLM_API_KEY`（可选）
  - `AGENT_AI_LLM_MODEL`（默认 `deepseek-chat`）
  - `AGENT_AI_LLM_TIMEOUT_MS`（默认 `60000`，范围 `5000~120000`）
- **理由**：知识库切片标签生成（`KB_LLM_*`，30s）与数字人生成（60s，输出体量大）超时与模型诉求不同；共用会使调超时互相牵连，也不利于独立关闭/观测。
- **备选与否决**：复用 `KB_LLM_*`（变更影响标签生成行为，且语义漂移，违反宪章原则七「语义统一与准确」）。
- **实现要点**：沿用 `labels.ts` 的 `fetch` 调用方式（不引入 SDK/新依赖）；未配置时接口以 503 `ADM_AGENT_AI_UNAVAILABLE` 结束。

## R4 三层产出分工：内容由模型写、引用模型选、参数由规则推导

- **结论**：
  - 内容字段（`intro`/`welcome`/`mission`/`capability_tags`/`forbidden`/`prompt_extra`/`starters[].prompt`）：模型生成，服务端按 `SOUL_LIMITS` 校验与裁剪。
  - 引用字段（`mcp_services`/`skills`/`ontologies`/`knowledge_bases`）：模型只能从服务端注入的目录白名单选择，服务端逐项校验并剔除越界值。
  - 参数字段（6 个开关与 3 个计数/枚举参数、`knowledge_search`、`scenario` 四项、`name` 合法性、扩展名映射）：全部由确定性规则推导与默认值补齐，模型不参与。
- **理由**：让模型产出完整 payload 极易在枚举/开关/互斥/引用/路径名上越界，形成"预览通过、保存被拒"或运行期行为与配置不符；参数类内容规则推导既稳定又可测。
- **备选与否决**：让模型直接生成 `AgentDesignPayload` 整份 JSON（无法保证合法性，且每次升级模板需重训提示词）。

## R5 目录白名单：服务端单次快照 + 预选锁定 + 模型选择过滤

- **结论**：
  - 每次生成在 `parse`/`match` 阶段读取一次 `ctx.agents` 与 `catalog` 快照（`ctx.catalog.snapshot()`），白名单即 `GET /api/admin/agents/catalog` 同源数据：`builtin_tools`、`mcp_services`（`name`/`title`/`description`/`allowed_tools`）、`skills`、`ontologies`（`metadata.scenario_name` + `metadata.ontology_name` → `场景名/本体名`）、`knowledge_bases`。
  - 用户 `preferred_resources` 必须先在白名单内，否则 400 `VALIDATION_FAILED`；合法的用户预选视为"锁定"，与模型选择合并去重后进入草稿（用户预选优先）。
  - 模型返回的引用值不在白名单 → 剔除并记录 warning `resource_pruned`（details 含被剔除值）。
- **理由**：目录绝不信任客户端；无目录值不得进入草稿（等价于保存期 `rejectUnknown` 的前置把关）。
- **备选与否决**：前端上传目录白名单（可篡改且与服务端不一致）；让模型自检（不可靠）。

## R6 开关归一：生成期自动收敛并告知，保存期仍拒绝式

- **结论**：
  - 请求 `switches` 未提供的开关一律取 `emptySoulDesign()` 默认（全 false；`next_action_hints_count=3`、`intent_focus_depth=0`、`intent_focus_mode='non_llm'`）；模型不参与开关决策。
  - `task_planning=true` 且 `next_action_hints=true` → 置 `next_action_hints=false`，warning `switch_conflict_fixed`（与后端 `normalizeSoulDesign` 的互斥判据一致：保留任务规划）。
  - `task_planning`/`next_action_hints`/`input_rewrite`/`term_normalize` 任一为 true 而 `intent_focus=false` → 置 `intent_focus=true`，warning `switch_dependency_fixed`（四个子开关在 `renderSoulMd` 物化时均要求 `intent_focus` 为真；不补开会导致"界面开、运行不生效"）。
  - 不改动保存期的拒绝式校验（`normalizeSoulDesign` 仍对同开抛 `VALIDATION_FAILED`）。
- **备选与否决**：生成期直接返回错误（用户只是勾了两个互不兼容的选项，应得到可用草稿 + 明确告知）；放宽保存期校验（违反既有"配置不做隐式协商"口径）。

## R7 名称与场景名：合法化 + 重名去重

- **结论**：
  - 用户填写 `name`：前端用 `validateNewAgentName` 预检；服务端非法/已存在 → 409 `ADM_AGENT_NAME_TAKEN`（与保存路径同码同语义），消息写明原因。
  - 未填写名称：取模型建议名（若提供）→ 经 `isSafeName` 清洗不通过则丢弃；否则由需求提炼：去首尾空白与句末标点，截取前 12 字，拼接「数字人」，逐项清洗（去掉 `/`、`\`、`..` 与控制字符，`≤64`）。若仍为空用「智能助手数字人」。
  - 重名（与 `ctx.agents.names()` 比对）：追加 `-2`、`-3`…（总长 ≤64），warning `name_deduplicated`；自动命名本身另记 `auto_named`。
  - `scenario.scenario`（场景名）：优先取最终名称去掉尾部「数字人」；再按 `isSafeName` 清洗；为空用「业务场景」。
  - `data_prep_dirs`：恒含预定义目录「算法规则」；当 `input_types` 含 `excel`/`image`/`text` 时追加一个数据目录 `${场景名}数据`（清洗、重名去重、`isSafeName`），并对该目录配置 `data_prep_uploads`：`excel→['.xlsx','.xls']`、`image→['.png','.jpg','.jpeg']`、`text→['.txt','.csv']`（并集去重，全部在 `DATA_PREP_UPLOAD_EXTS` 内）。`input_types` 为空或仅 `none` 时不追加目录、`data_prep_uploads={}`。
  - `data_prep_fields` 恒为 `{}`（AI 不编造字段约束，管理员按需补充）。
- **理由**：名称与场景名其实是路径段（设计态文件、部署目录），必须在生成期就满足 `isSafeName`，否则"采用后不可保存"。

## R8 缺省兜底与"不编造"

- **结论**：见 `data-model.md` §4 的兜底表，要点：
  - `forbidden` 为空 → 默认 `['不要编造数据', '不要未经同意修改数据']`（`default_forbidden`）。
  - `prompt_extra` 若未包含"不要编造"类约束 → 追加固定约束句 `仅依据工具返回结果作答；无法回答时直接说明，不要编造。`（`default_prompt_constraint`）。
  - `capability_tags` 为空 → `['业务分析']`（`default_capability_tags`）。
  - 目录未匹配到资源 → 引用留空 + `resource_unmatched`（不硬凑）。
  - `knowledge_search` 恒为默认对象 `{mode:'vector', top_k:5, summary_threshold:0.5, text_threshold:0.5}`（与 `useAgentDesign.emptyDraft` 同值）。
  - `starters`：模型生成 0~4 条，服务端裁剪至 ≤4 条、每条 prompt ≤150；若模型未给出则服务端补 2 条通用开场问题（基于已挂载资源/场景，`default_starters` 兜底不作为失败）；`starters[].tools` 恒为 `[]`（不自动绑定工具，管理员在设计器里绑定）。
- **理由**：只给需求也能得到完整可保存草稿；所有"替你补的"必须进 `warnings` 让管理员知晓。

## R9 失败与降级：可感知、可观测、不掩盖、不伪装

- **结论**：
  - 开流前失败：未登录/无权限（既有 401/403）、参数非法（400 `VALIDATION_FAILED`）、名称占用/非法（409 `ADM_AGENT_NAME_TAKEN`）、模型未配置（503 `ADM_AGENT_AI_UNAVAILABLE`）、目录/清单读取失败（503 `SERVICE_UNAVAILABLE`）。
  - 开流后失败（`event: error`，`data: { error: { code, message, details? } }`）：模型不可用/调用失败（`ADM_AGENT_AI_UNAVAILABLE`）、模型超时（`ADM_AGENT_AI_TIMEOUT`，504 语义）、模型输出无法解析或未通过保存同源校验（`ADM_AGENT_AI_INVALID_OUTPUT`，502 语义）。
  - 不自动重试（失败即失败，用户可点重试或改需求重发）；不使用本地规则草稿冒充成功；不返回"看起来正常但保存会被拒"的草稿。
  - 日志：每次生成记录 `req_id`、管理员、耗时、模型 token 用量（若上游返回）、结果状态、错误码、warnings 数量、需求长度（不记需求原文）；失败日志含上游错误摘要。
  - 前端：失败态给出可读原因与重试/返回修改提示词入口；生成中禁用重复提交并支持取消（取消后 AbortController 中止请求且不保留草稿）。
- **相关错误码**（实现时四处同步，见 `contracts/admin-agent-ai-draft.md` §5）：`ADM_AGENT_AI_UNAVAILABLE` → 503、`ADM_AGENT_AI_TIMEOUT` → 504、`ADM_AGENT_AI_INVALID_OUTPUT` → 502。

## R10 前端 SSE 消费：`fetch` + `ReadableStream` + 手写解析，无新依赖

- **结论**：新增纯函数模块 `admin-frontend/src/utils/sse.ts`（逐行解析 `event:`/`data:`/注释行/空行分隔/CRLF/跨 chunk 半行缓冲），新增 `admin-frontend/src/api/agent-ai.ts`（`streamAgentAiDraft(payload, { signal, onEvent })`：POST JSON、`Accept: text/event-stream`、读 `response.body.getReader()`、`TextDecoder`、非 2xx 复用 `parseErrorResponse` 现有错误解析、流内 `error` 事件转 `ApiError`）。
- **理由**：宪章原则六明确以原生 `fetch` + `ReadableStream` 替代 EventSource 封装/解析库；`admin-frontend` 运行时零第三方库。
- **备选与否决**：`EventSource`（只支持 GET、不能带 body、不能自定义 header，无法传需求）；引 SSE 解析库（新增依赖，无必要）。

## R11 目录加载与弹窗耦合

- **结论**：`CreateAgentDialog` 内「AI 生成」页签首次激活时调用 `getAgentCatalog()`（三态：加载中/失败可重试/空），不复用 `AgentArea` 的 props（独立重试，避免与列表页目录加载失败状态耦合）；`AgentArea` 的目录 props 仍供手动创建与设计器使用。服务端 `ai-draft` 自行读取目录，不采用前端上传的目录。
- **理由**：目录可用性是生成体验的一部分（失败仍可用文本生成、工具留空+warning），需要自己的加载状态与重试入口。

## R12 采用预填装配：扩展 `initial` + `resetToDraft`

- **结论**：
  - `CreateAgentDialog` 的 `confirm` 事件载荷扩展为 `{ name, copyFrom, prefill?: AgentDesignDraft }`（AI 采用时 `copyFrom=null`、`prefill` 为服务端 `draft` 的深拷贝副本）。
  - `AgentArea.pendingNew` 类型扩展加入 `prefill?: AgentDesignDraft`，原样透传给 `AgentDesigner` 的 `initial` prop。
  - `AgentDesigner.bootstrap()`：`initial.prefill` 存在时调用 `useAgentDesign.resetToDraft(prefill)`（新增方法：深拷贝、`revision=null`、视为新建态）并显示顶部 AI 预填提示条；否则保持现有 `resetToCopy` / `resetToNew` 分支。
  - 提示条文案：「AI 已生成并预填以下设计，请逐项检查后保存。未自动落库，可自由修改。」
- **备选与否决**：把草稿写入 URL/localStorage（草稿本来不落盘、刷新即丢，与既有 `pendingNew` 设计一致）；让 AI 直接调 `createAgent` 保存（违反"采用是建议、保存由管理员确认"）。

## R13 测试策略

- **后端**：与既有测试一致，用 `vi.stubGlobal('fetch', ...)` 打桩模型调用（不接真实 LLM）；单元测试覆盖：请求校验、提示词构造（白名单注入 + 需求按数据块处理）、模型输出解析（代码围栏/前后废话/缺字段/非 JSON）、草稿构建（三层分工、兜底表、资源过滤、开关归一、名称与场景推导、裁剪）、客户端（成功/非 2xx/超时 abort/缺 choices/非法 JSON）。集成测试 `tests/integration/agent-ai.spec.ts`：正常 SSE 事件序列与 `draft` 结构、各类 4xx/503、模型超时/失败/非法输出（流内 `error`）、目录为空、名称重名、**无副作用**（`.platform-data/agents` 目录与既有数字人数不变）。SSE 响应优先用 `app.inject` 收集流文本断言；如 `hijack` 下不可行，改用 `app.listen({ port: 0 })` + 原生 `fetch` 读流（实现时以能否断言到事件顺序与取消为准）。
- **前端**：`utils/sse.spec.ts`（解析边界）、`api/agent-ai.spec.ts`（`ReadableStream` 打桩）、`composables/useAgentAiDraft.spec.ts`（状态机/取消/重试/目录三态）、组件同名 spec（表单必填校验、三态、过程视图取消、结果预览警告、采用 emit `prefill`）、`useAgentDesign.spec.ts`（`resetToDraft` 深拷贝与新建态）、`AgentDesigner.spec.ts`（横幅与分支）、`AgentArea.spec.ts`（pendingNew 透传与导航）。
- **覆盖率**：新增 `api/`、`composables/`、`utils/` 文件自动落入 `vite.config.ts` 覆盖率 include；按现有做法在 `thresholds` 中为新文件登记 80/80/80/80；后端为新 domain 文件在 `admin-backend/vitest.config.ts` `thresholds` 中登记 80。

## R14 性能与测量口径

- **结论**：
  - 本端点属"LLM 推理类流式接口"（宪章原则五已豁免 500ms 口径），见 `plan.md` Complexity Tracking CT-1。
  - 首事件（`step: parse start`）≤1s：由本地即时发出保证（先于模型调用）。
  - 完整生成 P95 ≤30s（模型正常可达，SC-005 口径）；`AGENT_AI_LLM_TIMEOUT_MS` 有界（默认 60s，上限 120s）。
  - 前端本地交互（页签切换、表单输入、取消响应）≤100ms；取消后回到表单 ≤1s。
  - 测量方式：集成测试（模型打桩 0ms）测量首事件与本地阶段耗时；真实模型耗时不作为自动化门禁，记录于 `quickstart.md` 验收步骤。
