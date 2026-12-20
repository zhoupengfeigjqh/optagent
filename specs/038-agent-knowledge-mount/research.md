# Research: 数字人知识库挂载与内置检索

**Date**: 2026-12-19 | **Plan**: [plan.md](./plan.md) | **Spec**: [spec.md](./spec.md)

本文件记录 Phase 0 的全部决策、理由与被否决方案。无 `NEEDS CLARIFICATION` 遗留。

## R1 知识库作为一等资源（不经 MCP）

- **Decision**: 知识库挂载保存在数字人设计态独立字段中，部署物化为数字人目录下的独立文件 `KNOWLEDGE.json`，运行时以平台内置工具 `knowledge_search` 执行检索；不进入 MCP 服务清单、不写 `MCP.json`、不复用 `McpManager`。
- **Rationale**: 知识库需要服务端强制"挂载的多个库 + 固定 `mode`/`top_k`/阈值"硬约束，而通用 MCP 工具由模型自由传参且服务端无身份，无法限制范围；检索须统一经外部向量服务并受平台检索入口管控，MCP 直连无法做到。
- **Alternatives rejected**:
  - A. 继续当普通 MCP 服务挂载：只能 `kb_name` 单选且留空=全库，存在越权；`mode/top_k` 由模型控制；需管理员手工造 MCP 服务，两套入口漂移。
  - B. MCP + 每数字人固定参数注入：需改造通用 MCP 适配层且依然无本地兜底、配置双写。
- **Non-goal**: 不改变 `McpManager`、MCP 服务管理、MCP 挂载/部署与其他 MCP 服务。

## R2 设计态字段形状

- **Decision**: 在 `AgentDesignDocument` 顶层新增：
  - `knowledge_bases: string[]`（与 `mcp_services`/`skills`/`ontologies` 同构）
  - `knowledge_search: { mode: 'keyword' | 'vector' | 'hybrid'; top_k: number; summary_threshold: number; text_threshold: number }`
  - 默认值：`[]` 与 `{ mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 }`
- **Rationale**: 顶层数组便于引用校验、异常检测与删库影响面统计；检索参数收为一个对象避免两个散落字段；前端 draft/复制逻辑集中处理。
- **Alternatives rejected**:
  - 嵌套 `knowledge: { bases, mode, top_k }`：引用一致性函数直接消费三处既有数组字段，分散成嵌套会改动既有通用逻辑更广。
  - 两个扁平字段 `knowledge_mode`/`knowledge_top_k`：字段命名冗长、后续扩展（如阈值）需再加字段。

## R3 校验口径：保存拒绝 vs 读取收敛

- **Decision**:
  - 保存期（`POST/PUT /api/admin/agents`）：`knowledge_bases` 复用 `normalizeNameList`（拒绝空值/非字符串/重复）并通过 `rejectUnknown` 对照 `index.knowledgeBases` 拒绝不存在项；`knowledge_search` 缺失取默认；`mode` 非法、`top_k` 非整数/越界（1~30）、阈值非数字/越界（0~1）一律 `VALIDATION_FAILED` 拒绝。
  - 读取期（`AgentDesignService.withDefaults`）：缺失/形状错误归一为默认，`bases` 去空去重、`mode` 非法回退 `vector`、`top_k` 截断到 `[1,30]` 非数字回退 5、阈值夹到 `[0,1]` 非数字回退 0.5；不因坏数据让设计页打不开。
  - 阈值来源：全部由前端设计态配置并随请求下发（`summary_threshold`/`text_threshold`），`admin-backend` 不读环境变量/配置文件阈值；命中测试页复用同一检索配置控件（含召回数滑块与两阈值滑块）。
- **Rationale**: 与既有 `withOntologyDefaults`/`normalizeSoulDesign` 口径一致，满足规格 FR-005/FR-007 与边缘场景。
- **Alternatives rejected**: 保存期静默剔除重复/失效项（会掩盖误操作）；读取期严格报错（手改/旧档会把数字人锁死）。

## R4 多库并集检索实现

- **Decision**:
  - 外部：`knowledge-service` `POST /search` 增加可选 `kb_names: string[]`。提供 `kb_names` 时使用 Milvus 过滤 `kb_name in ["a","b"]`（使用既有 `escape_expr`），忽略单 `kb_name`；未提供时保持既有单库/空库逻辑。命中实体已含 `kb_name`（`OUTPUT_FIELDS` 已有），`hit_from_entity` 补返回 `kb_name`。
  - 本地兜底：`admin-backend` 将所选各库的就绪切片合并构建**一个** `KnowledgeIndex` 后执行一次检索；`IndexedChunk` 与 `KbSearchHit` 增加 `kb_name`；hybrid 融合 key 改为 `${kb_name}#${file_id}#${chunk.index}`。
  - 命中列表统一 `score` 降序截断至全局 `top_k`；不按库平分。
- **Rationale**: 一次全局排序保证"全局 top_k"语义；分库各查再合并会破坏 RRF/BM25 的全局可比性，且 hybrid 候选池需要跨库统一。
- **Alternatives rejected**:
  - 在 `admin-backend` 循环逐库调用外部 `/search` 再合并：各库候选截断可能漏掉全局高分项，混合融合分数不可比，且产生 N 次 embedding 调用。
  - 仅改本地兜底不改外部服务：配置外部向量服务时无法多库。

## R5 统一检索入口与内部契约

- **Decision**: 运行环境不直连 `knowledge-service`，一律调用 `admin-backend` 新端点 `POST /internal/knowledge/search`。`admin-backend` 复用 `KnowledgeService` 的统一检索实现（统一外部向量服务/阈值）。
  - 请求：`{ query, kb_names, mode, top_k, summary_threshold, text_threshold }`，服务端按"设计态下发的值"执行，不接受额外字段改变行为（模型无法传入这些字段）。
  - 缺失知识库：所选库在平台已不存在时跳过并在 `note` 说明，不扩大到全部库；全部缺失则 200 + 空命中 + 说明。
  - 响应：`KbSearchResult` 加 `kb_name` 命中归属字段；含 `total_chunks/elapsed_ms/note`（统一外部检索，无 `engine/degraded`）。
- **Rationale**: 命中测试与智能体检索共用同一实现与阈值；统一走外部向量服务（`VECTOR_SERVICE_URL` 必填，不提供本地兜底）；移除直连逻辑重复。
- **Alternatives rejected**:
  - `agent-backend` 直连 `knowledge-service`：阈值/多库合并两套实现且绕过平台统一检索入口；仍需多库能力。
  - 经 `gateway` 暴露内部端点：外部可达面扩大，无必要。

## R6 内部服务鉴权

- **Decision**: 两个 Node 后端已共享 `AUTH_SECRET`（>=16 字符）且均已有 `jose` 依赖。`agent-backend` 每次/缓存签发 HS256 服务 JWT（`iss=optagent-agent-backend`、`aud=optagent-admin-internal`、`sub=agent-backend`、`exp` ≤60s、`jti` 随机）；`admin-backend` 在 `POST /internal/knowledge/search` 前置校验签名、`iss`、`aud`、`sub`、`exp`，失败返回 401 `ADM_UNAUTHENTICATED` 统一错误信封。
- **Rationale**: 不新增密钥/环境变量；短时效签名避免把长期密钥直接放在请求头；严格 claim 可区分用户登录会话 JWT，防止混用。
- **Alternatives rejected**:
  - 直接发送 `Authorization: Bearer <AUTH_SECRET>`：长期密钥进入代理/日志风险高，无法吊销，且容易被误用于其他端点。
  - 新增 `INTERNAL_API_TOKEN` 环境变量：需改部署/文档/配置校验，收益低于复用共享密钥 + 严格 claim。
  - 把内部端点放进 `AUTH_PUBLIC_ROUTES` 无鉴权：任何内网可达者均可查知识库，不可接受。
- **Edge**: `agent-backend` 未配置 `AUTH_SECRET`（legacy 单用户模式）时，知识检索工具返回可读失败结果（"未配置内部服务凭据"），不阻断对话；正常部署两服务共享 `AUTH_SECRET`。

## R7 运行时内置工具与配置加载

- **Decision**:
  - `loadAgentConfig` 读取可选 `KNOWLEDGE.json`：文件不存在 → 未挂载（无工具）；存在但 JSON/字段非法 → 抛 `AgentConfigError`（沿用配置损坏口径）；`bases` 为空 → 视为未挂载。
  - 内置工具名 `knowledge_search`，入参 JSON Schema 仅 `{ query: string }`（1~1000，`additionalProperties: false`）；处理器只读 `query`，`bases/mode/top_k/summary_threshold/text_threshold` 取配置。
  - 工具仅挂载时追加到 `builtinTools` 数组，并把名字加入 `builtinNames`，使其与既有内置工具一样跳过/通过规则与权限闸门；不加入静态 `BUILTIN_TOOL_CATALOG`（避免管理端快速上手中出现"所有数字人都有"的误判，也不改变 `/api/builtin-tools` 输出）。
  - 工具描述包含所选知识库名称与"仅可传 query"的约束；结果文本为 JSON 字符串（命中切片字段见契约），空命中说明明确写入。
  - 失败/超时（含外部向量服务 503）返回 `toolErrorResult(...)`（既有工具失败卡片路径），不静默返回空，不降级本地。
  - 日志：工具侧 `agent.knowledge_search`（`user_id/agent_name/thread_id/kb_count/mode/top_k/summary_threshold/text_threshold/duration_ms/outcome/error`，不记录正文）；`admin-backend` 侧 `knowledge.agent_search`（`req_id`、`x-request-id`、`kb_count/mode/top_k/summary_threshold/text_threshold/hit_count/duration_ms/status`）。
- **Rationale**: 复用现有内置工具体系、失败卡片与日志规范；不改静态目录与能力投影，最小区分未挂载/已挂载数字人。
- **Alternatives rejected**:
  - 加入静态内置目录并按开关启用：管理端快速上手候选与"默认全量内置工具"口径会产生解释成本，且需额外过滤逻辑。
  - 把知识库名称写进 SOUL 提示词让模型调 MCP：即方案 A 的问题，参数不可强约束。

## R8 部署物化策略

- **Decision**: `buildAgentArtifact` 仅当 `knowledge_bases.length > 0` 时追加 `{ relPath: 'KNOWLEDGE.json', content: JSON.stringify({ bases, mode, top_k, summary_threshold, text_threshold }, null, 2) + '\n' }`。`OptAgentWriter` 已是整目录原子替换，因此移除挂载后重新部署会自动删除旧 `KNOWLEDGE.json`；未挂载数字人的现有产物文件集合与字节保持不变。
- **Rationale**: 满足 SC-007（存量部署产物不变）与移除后不残留旧配置；避免给所有数字人凭空新增文件导致差异报告噪音。
- **Alternatives rejected**:
  - 总是写 `KNOWLEDGE.json`（空 bases）：会改变所有存量数字人的部署产物与差异对比。
  - 写入 `MCP.json` 或 `scenario.json`：违反"知识库不进 MCP"且污染既有合约。

## R9 引用一致性、删除保护与错误码

- **Decision**:
  - `ReferenceIndex` 增加 `knowledgeBases: ReadonlySet<string>`；`UnifiedCatalog` 注入 `KnowledgeStore`，`snapshot()` 提供名称集合；`AgentRefSource` 增加 `knowledge_bases`。
  - `references.ts` 增加 `AnomalyCategory = 'knowledge'`（标签"知识库"）与 `agentsReferencingKnowledge`；`GET /api/admin/references` 的 `target_type` 增加 `knowledge`。
  - `DELETE /api/admin/knowledge/:name` 先查 `agentsReferencingKnowledge(ctx.agents.refSources(), name)`：非空则抛 `ApiError(ERROR_CODES.ADM_KB_IN_USE, '知识库 X 被数字人 A、B 引用，请先解除引用后再删除', { agents })`，HTTP 409；知识库数据不变。
  - `ERROR_CODES` 新增 `ADM_KB_IN_USE` 并在 `ERROR_STATUS` 映射 409；`check-error-codes.mjs` 契约校验同步（若其为白名单模式）。
- **Rationale**: 与平台"数字人 in use 不可删"同一保护语义；避免跨数字人共享资源被静默破坏；异常标记覆盖外部删除/手工移除的兜底。
- **Alternatives rejected**: 允许删除后仅标异常（知识库文件/切片/向量不可恢复，损失过大）；级联从设计态剔除引用（隐式修改他人配置）。

## R10 清理知识库 MCP 端点与登记

- **Decision**:
  - `knowledge-service`：删除 `app/mcp_server.py`；`app/main.py` 移除 `FastMCP`/`build_mcp` 与 `/mcp` 挂载及文档说明（保留全部 REST 路由）；`requirements.txt` 移除 `fastmcp`；`tests/test_app_smoke.py` 删除 MCP 用例并新增 `POST/GET /mcp` 返回 404 断言；`tests/` 增加多库检索单测；`Dockerfile`、`docker-compose.yml`、`start-local.bat` 删除 MCP 相关注释（保留 `docker-compose.yml` 中已有的命名卷改动）。
  - `admin-backend/.platform-data/mcp-services.json`：删除 `name: "knowledge-base"` 的整条服务记录，保留其他条目原样（已核对：无任何数字人设计态或已部署 `MCP.json` 引用它）。
  - 不删除 `@modelcontextprotocol/sdk`（`admin-backend`/`agent-backend` 仍用于通用 MCP 功能）。
- **Rationale**: 038 规格第二稿明确清理范围；端点无消费者属死路径且有跨库越权旁路；删除后 REST 检索/切片/管理完全不受影响。
- **Alternatives rejected**: 保留为 deprecated 端点（仍留死代码/依赖与误解）；迁移到新路径（无调用方，无迁移价值）。

## 依赖变更记录（宪章原则六）

- **无新增依赖**。
- 版本锁定不变（`package-lock.json` 未新增条目）。
- **移除**：`knowledge-service/requirements.txt` 的 `fastmcp`（仅被 `mcp_server.py` 使用）。
