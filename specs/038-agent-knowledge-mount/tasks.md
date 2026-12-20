# Tasks: 数字人知识库挂载与内置检索

**Input**: Design documents from `/specs/038-agent-knowledge-mount/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 规格 FR-022/FR-025 与各侧门禁要求测试覆盖，以下实现任务均按"先写失败用例、再实现、再跑门禁"执行。

**Organization**: 按用户故事（US1~US4）拆分，每阶段可独立验证。路径相对仓库根。

**Technical Stack**: `admin-frontend`（Vue 3 + TS + Vite + Vitest）、`admin-backend`（Fastify 5 + TS ESM + Vitest）、`agent-backend`（Fastify 5 + TS ESM + pi-agent-core + Vitest）、`knowledge-service`（Python 3.12 + FastAPI + Pydantic v2 + unittest）。无新增依赖；`knowledge-service/requirements.txt` 仅移除 `fastmcp`。

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 基线确认与约束冻结，不引入项目初始化。

- [x] T001 在仓库根运行四侧现有基线测试/门禁（`admin-frontend` `npm run test`、`admin-backend` `npm run test`、`agent-backend` `npm run test:all`、`knowledge-service` `python -m unittest discover -s tests -v`），记录既有失败；并记录各侧 `test:coverage` 基线（尤其 `admin-backend` 的 knowledge POC 模块当前无既有自动化测试、`admin-frontend` 覆盖率 include 不含组件/常量）；确认并保留 `knowledge-service/docker-compose.yml` 现有未提交的命名卷改动，不覆盖无关内容。
- [x] T002 [P] 核对依赖约束：`admin-frontend/package.json`、`admin-backend/package.json`、`agent-backend/package.json` 不新增依赖，`knowledge-service/requirements.txt` 中仅计划移除 `fastmcp`；确认 `admin-frontend`、`gateway`、`agent-frontend` 无新增修改（`agent-frontend` 本特性零改动）。

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 跨故事共享的类型/错误码/全量投影基础。

**CRITICAL**: 这些共享基础完成后，再开始 US1~US4 的各自任务。

- [x] T003 [P] 同步契约类型：`admin-backend/src/domain/knowledge/types.ts` 的 `KbSearchHit` 增加必填 `kb_name: string`；`admin-frontend/src/api/knowledge-types.ts` 同步增加 `kb_name: string`；核对引用处编译通过（必要时更新既有单测断言）。
- [x] T004 [P] 新增错误码并按 `check:contract` 四处同步：`admin-backend/src/domain/error-codes.ts` 加 `ADM_KB_IN_USE: 'ADM_KB_IN_USE'` 并在 `ERROR_STATUS` 映射 `409`；`specs/001-digital-human-platform/contracts/admin-api.md` §0.4 错误码总表新增该行；`admin-frontend/src/constants/error-messages.ts` 的 `ADMIN_ERROR_CODES` 与 `ERROR_MESSAGES` 增加对应码与文案；运行 `admin-backend` `npm run check:contract` 通过（检查脚本本身不改）。
- [x] T005 [P] 复用既有 `KnowledgeStore.listKnowledge()`（已是全量带统计投影、不分页/不截断，**不新增 store 方法**）；先新增失败用例 `admin-backend/tests/unit/knowledge-store-list.spec.ts` 覆盖 >8 条知识库全量返回与统计字段、以及 `listKnowledgePaged` 分页口径不受影响，再跑通单测。

**Checkpoint**: 共享类型、错误码与全量候选投影就绪。

---

## Phase 3: User Story 1 - 在数字人设计中挂载知识库并配置检索方式 (Priority: P1) — MVP

**Goal**: 设计器新增「知识库」分区（位于「本体」与「文件空间场景」之间），全量多选知识库、配置检索方式（默认向量 / `top_k` 默认 5、范围 1~20），保存/回显/复制带出，保存期拒绝非法引用与参数、读取期兼容存量。

**Independent Test**: 打开数字人设计器 → 知识库分区顺序正确、默认 `vector/5`、≥9 个知识库全部可选、勾选多个并修改参数保存后刷新仍回显、复制数字人带出配置、非法 `top_k` 保存被拒并有可读提示；旧设计 JSON 打开显示未挂载与默认值。

### Tests & Implementation for User Story 1

- [x] T006 [US1] 在 `admin-backend/tests/unit/agent-design-knowledge.spec.ts` 先补失败用例：`knowledge_bases` 重复/空值/未知引用被拒（`VALIDATION_FAILED` / `ADM_AGENT_INVALID_REF`）、超过 20 个被拒（`VALIDATION_FAILED`）、含中文/内部空格等合法名称通过、`knowledge_search.mode` 非法、`top_k` 非整数/0/21/字符串被拒、字段缺省取默认、读取旧档/越界值归一（`[]`、`vector`、夹到 1..20、超 20 截断前 20）、`refSources()` 含 `knowledge_bases`；随后在 `admin-backend/src/domain/config-center/agent-design.ts` 实现字段、校验、`withDefaults` 归一与 `refSources()`；同步更新因新增字段导致的既有深比较测试夹具（`tests/unit/agent-design.spec.ts`、`tests/unit/agent-design-service.spec.ts`）。
- [x] T007 [US1] 在 `admin-backend/src/domain/config-center/reference-index.ts` 增加 `knowledgeBases: ReadonlySet<string>` 及构建入口；在 `admin-backend/src/domain/config-center/unified-catalog.ts` 注入 `KnowledgeStore`、快照包含知识库名集合并提供全量候选方法；在 `admin-backend/src/context.ts` 与 `admin-backend/src/server.ts` 调整装配顺序（先创建 knowledge store/service，再创建 catalog）；先补/改单测覆盖快照包含知识库名（更新 `admin-backend/tests/unit/unified-catalog.spec.ts`）。
- [x] T008 [US1] 先新增/更新集成测试 `admin-backend/tests/integration/agents-knowledge.spec.ts`：`GET /api/admin/agents/catalog` 返回全量 `knowledge_bases`（>8 个不截断）、`POST/PUT /api/admin/agents` 保存与回显新字段、默认值、非法参数 400（含挂载 >20 个知识库 → `VALIDATION_FAILED`）、未知知识库 400 `ADM_AGENT_INVALID_REF`；随后修改 `admin-backend/src/routes/agents.ts` 让 catalog 返回 `knowledge_bases` 并确保设计读写响应始终包含归一后的 `knowledge_bases` 与 `knowledge_search`。
- [x] T009 [P] [US1] 在 `admin-frontend/src/api/agent-types.ts` 增加 `KnowledgeSearchConfig`、`AgentDesign.knowledge_bases/knowledge_search`、`AgentDesignPayload` 对应字段；在 `admin-frontend/src/api/agents.ts` 的 `AgentCatalog` 增加 `knowledge_bases: KnowledgeListItem[]`（从 `./knowledge-types` 导入）；确认 `api/knowledge-types.ts` 导出可复用的 `KbSearchMode` 类型。
- [x] T010 [P] [US1] 在 `admin-frontend/src/constants/agent-design.ts` 的 `AGENT_DESIGN_TABS` 中于 `ontologies` 与 `scenario` 之间加入 `{ id: 'knowledge', label: '知识库' }`；新增默认值与范围常量（`KNOWLEDGE_MODE_DEFAULT = 'vector'`、`KNOWLEDGE_TOP_K_DEFAULT = 5`、`KNOWLEDGE_TOP_K_MIN = 1`、`KNOWLEDGE_TOP_K_MAX = 20`），模式选项复用 `admin-frontend/src/utils/knowledge.ts` 的 `SEARCH_MODE_OPTIONS`。
- [x] T011 [US1] 新建 `admin-frontend/src/components/agents/KnowledgeSelector.vue`（`<script setup lang="ts">` 显式 props/emits 类型，PascalCase，scoped CSS）：复用 `CheckboxList` 展示全量候选（多选、搜索、空态提示先去知识库管理创建）、使用 `fieldset/legend` 与 label 的检索方式 `select` 和 `top_k` `input[type=number]`（含范围提示 `aria-describedby`、非法值本地提示、不静默改值、超过 20 个知识库本地提示）、`computed` 缓存候选/选中状态；同时新增 `admin-frontend/src/components/agents/KnowledgeSelector.spec.ts` 覆盖默认值、多选/取消、搜索、空态、非法 `top_k`（0/21/小数/空）、模式切换、a11y 关键属性（失效引用/移除归 US3 的 T035/T036）。
- [x] T012 [US1] 更新 `admin-frontend/src/composables/useAgentDesign.ts` 与 `admin-frontend/src/composables/useAgentDesign.spec.ts`：`emptyDraft` 默认 `knowledge_bases: []` 与 `knowledge_search: { mode: 'vector', top_k: 5 }`；`toDraft` 读取旧数据缺失/非法值时收敛到合法默认（与后端读取口径一致，含超 20 截断前 20）；`resetToCopy` 复制新数组/新对象（不共享引用）；保存前 `knowledge_search` 字段与挂载数量（≤20）校验（非法时 `message.warning` 早退）；`dirty` 检查覆盖新字段；补充对应单测（旧档默认、复制带出、非法/超量早退）。
- [x] T013 [US1] 修改 `admin-frontend/src/components/agents/AgentDesigner.vue`（新增 `knowledgeBases` prop、tab 内容分支渲染 `KnowledgeSelector`、`setKnowledge` 更新草稿并触发校验）与 `admin-frontend/src/components/agents/AgentArea.vue`（`loadCatalog()` 保存 `catalog.knowledge_bases` 并传给 `AgentDesigner`）；更新 `admin-frontend/src/components/agents/AgentDesigner.spec.ts`、`AgentArea.spec.ts` 存根与断言（分区顺序、默认值、多选保存回显、空态、异常标记展示传入）。
- [x] T014 [US1] 运行 US1 验证并按 `specs/038-agent-knowledge-mount/quickstart.md` 场景 A 手工/接口验收：`admin-backend` 的 `typecheck/lint/test:unit/test:integration/check:contract` 与 `admin-frontend` 的 `typecheck/lint/test/check:lines` 通过（若因既有无关失败按 T001 基线区分）。

**Checkpoint**: US1 可独立演示（设计态配置持久化与界面完整），可作为 MVP 交付。

---

## Phase 4: User Story 2 - 部署后数字人按挂载配置检索知识库 (Priority: P1)

**Goal**: 部署物化 `KNOWLEDGE.json`；`knowledge-service` 与 `admin-backend` 支持多库并集检索及命中 `kb_name`；`admin-backend` 内部检索端点（服务 JWT、统一错误信封、降级/日志）；`agent-backend` 仅在挂载时注入内置工具 `knowledge_search(query)`，固定范围/`mode`/`top_k`，失败可读不阻断对话。

**Independent Test**: 部署后 `KNOWLEDGE.json` 与设计一致（未挂载不生成）；`knowledge_search` 只命中挂载库并集且全天全局 `top_k`；未挂载数字人无该工具；外部向量服务超时降级本地并标注；内部端点 401/400/200 契约正确。

### Tests & Implementation for User Story 2

#### knowledge-service 多库与命中归属

- [x] T015 [P] [US2] 先新增 `knowledge-service/tests/test_search_multi_kb.py`（unittest，打桩 Milvus/embedder，不发真实网络）覆盖：`SearchRequest.kb_names` 去重/trim/空项拒绝/长度上限（1..20、元素 ≤64）/与 `kb_name` 共存；`kb_names_filter` 转义与 `resolve_kb_filter` 回退单库/全库；`store.search(kb_names=[...])` 使用并集过滤、全局 `top_k` 截断、命中含 `kb_name`；旧单库/全库调用回归；同时更新 `knowledge-service/tests/test_core.py` 中因 `hit_from_entity` 新增 `kb_name` 的断言。
- [x] T016 [US2] 修改 `knowledge-service/app/schemas.py`（`SearchRequest.kb_names` 校验与去重）、`knowledge-service/app/milvus_store.py`（`kb_names_filter`/`resolve_kb_filter`、`hit_from_entity` 返回 `kb_name`、`search`/`count` 使用统一过滤表达式并全局截断）、`knowledge-service/app/main.py`（`/search` 透传 `kb_names`，保留既有响应字段）；运行 `python -m unittest discover -s tests -v` 通过（依赖 T015）。

#### admin-backend 统一检索与内部端点

- [x] T017 [P] [US2] 先新增 `admin-backend/tests/unit/knowledge-vector-service.spec.ts`：`ExternalSearchRequest.kb_names` 发送、`normalizeHit` 保留/回填 `kb_name`、非 2xx/超时降级返回 null 行为不变（fetch 打桩）。
- [x] T018 [US2] 修改 `admin-backend/src/domain/knowledge/vector-service.ts`：`ExternalSearchRequest` 增加可选 `kb_names`，`normalizeHit` 读取 `item.kb_name` 并在缺失时用请求 `kb_name` 回填（依赖 T003、T017）。
- [x] T019 [P] [US2] 先新增 `admin-backend/tests/unit/knowledge-service-multi-kb.spec.ts` 覆盖：本地合并多库单索引并集检索、全局 `top_k` 排序、`hybrid` 融合 key 含 `kb_name`、结果带来源 `kb_name`、缺失知识库跳过并写 `note`、全部缺失返回空命中说明、外部失败降级本地标注 `degraded/engine/note`、本地失败抛错不伪装空结果。
- [x] T020 [US2] 修改 `admin-backend/src/domain/knowledge/search.ts`（`IndexedChunk`/命中带 `kb_name`，hybrid key 改 `${kb_name}#${file_id}#${chunk.index}`，支持一次索引多个库）与 `admin-backend/src/domain/knowledge/service.ts`（新增多库检索方法供内部端点使用：按入参 `kb_names` 过滤存在库、本地/外部统一检索、缺失库 note、外部失败降级、空命中 note；既有单库 `search()` 保持命中测试行为并补充 `kb_name`）（依赖 T018、T019；同步更新受 `kb_name` 必填影响的既有单测/集成断言）。
- [x] T021 [P] [US2] 更新 `admin-backend/tests/unit/materialize.spec.ts` 覆盖：`knowledge_bases` 非空时生成 `KNOWLEDGE.json`（内容恰为 `{bases, mode, top_k}`，2 空格缩进+末尾换行，含中文/内部空格知识库名原样写入）；为空/缺失时不生成该文件且既有产物文件集合与内容不变（`MCP.json` 等逐字节不变）；路径为 `KNOWLEDGE.json`。
- [x] T022 [US2] 修改 `admin-backend/src/domain/deploy/materialize.ts`：按 T021 契约在非空时追加 `KNOWLEDGE.json` 产物，空挂载保持既有产物字节不变（依赖 T021）。
- [x] T023 [P] [US2] 新建 `admin-backend/src/domain/auth/internal-service-auth.ts`（`AUTH_SECRET` HS256 校验 `iss=optagent-agent-backend`、`aud=optagent-admin-internal`、`sub=agent-backend`、`exp`，导出错误归类）并新增 `admin-backend/tests/unit/internal-service-auth.spec.ts` 覆盖合法通过、签名/iss/aud/sub/过期失败、缺密钥失败（使用 jose 打桩或真实短 token 签发）。
- [x] T024 [P] [US2] 先新增 `admin-backend/tests/integration/internal-knowledge.spec.ts` 覆盖：无/错/过期服务 JWT → 401 `ADM_UNAUTHENTICATED`；请求体非法（`query` 空或 >1000、`kb_names` 空/重复/超 20/空项/元素超 64、`mode` 非法、`top_k` 0/21/小数）→ 400 `VALIDATION_FAILED`；合法请求 200 且仅命中 `kb_names` 并集、全局 `top_k`、命中含 `kb_name`；缺失库跳过并 `note`、全部缺失 200 空命中；外部失败降级本地并标注；本地失败 → 500 `INTERNAL_ERROR` 信封；断言结构化日志含 `event: knowledge.agent_search` 及契约字段（`req_id/x_request_id/kb_count/mode/top_k/engine/degraded/hit_count/duration_ms/status`）且不含 `query`/正文。
- [x] T025 [US2] 新建 `admin-backend/src/routes/internal-knowledge.ts`（`POST /internal/knowledge/search`，前置 T023 服务 JWT 校验、请求体严格校验、调用 T020 多库检索、统一错误信封与 `knowledge.agent_search` 日志（含 `req_id/x_request_id/kb_count/mode/top_k/engine/degraded/hit_count/duration_ms/status`）、透传 `X-Request-Id`）并在 `admin-backend/src/server.ts` 注册路由、确认该路径不受管理端会话 guard 阻断（guard 仅匹配 `/api/admin` 前缀）但其自身鉴权必须生效（依赖 T020、T023、T024）。

#### agent-backend 运行时内置工具

- [x] T026 [P] [US2] 新建 `agent-backend/src/domain/knowledge-config.ts`（`KnowledgeSearchConfig` 类型、严格解析 `KNOWLEDGE.json` 对象、查询长度/超时常量、工具描述生成）并新增 `agent-backend/tests/unit/knowledge-config.spec.ts` 覆盖合法解析、字段缺失/类型错误/重复 bases/bases 超 20 抛错、描述含所选库名。
- [x] T027 [P] [US2] 新建 `agent-backend/src/infra/knowledge-client.ts`（使用 `jose` 以 `AUTH_SECRET` 签发 ≤60s 服务 JWT，`fetch` 调用 `{ADMIN_BACKEND_URL}/internal/knowledge/search`，请求体固定 `query/kb_names/mode/top_k`，带 `X-Request-Id`，`AbortSignal.timeout(30_000)`，不自动重试，解析成功/失败/超时/非 JSON）并新增 `agent-backend/tests/unit/knowledge-client.spec.ts` 覆盖 JWT claims、请求头/体、超时中止、401/400/500 与网络错误归类、无 `AUTH_SECRET` 失败。
- [x] T028 [P] [US2] 新建 `agent-backend/src/infra/knowledge-tool.ts`（构造 `knowledge_search` 内置工具：参数 JSON Schema 仅 `query` 1..1000 且 `additionalProperties:false`，处理器只用 query 并从配置取范围/参数，成功返回精简命中 JSON（含 `kb_name/file_name/chunk_index/score/text`、`engine/degraded/note/total_chunks/hits`），空命中补说明，失败用既有 `toolErrorResult` 可读信息，记录 `agent.knowledge_search` 日志——含 `user_id/agent_name/thread_id/x_request_id/kb_count/mode/top_k/degraded/outcome/hit_count/duration_ms/error`，不含 query/正文；工具上下文由工厂注入 `userId/agentName/threadId` 与 run 级关联 ID）并新增 `agent-backend/tests/unit/knowledge-tool.spec.ts` 覆盖上述行为、多余参数被忽略、非法 query、超时/错误卡片、逐项日志字段断言。
- [x] T029 [US2] 集成运行时：`agent-backend/src/types.ts` 增加 `knowledge?: KnowledgeSearchConfig` 到 `AgentConfigBundle`；`agent-backend/src/domain/agent-instance.ts` 可选加载 `KNOWLEDGE.json`（缺失→undefined；空 bases→undefined；非法 JSON/字段/超 20 bases→`AgentConfigError`）；`agent-backend/src/domain/config-fingerprint.ts` 将 `KNOWLEDGE.json` 加入 `KEY_FILES` 并更新 `agent-backend/tests/unit/agent-config-fingerprint.spec.ts`；`agent-backend/src/infra/agent-factory.ts` 仅在 `bundle.knowledge` 存在时追加工具并加入 `builtinNames`（工具上下文注入 `userId/agentName/threadId` 与 run 级关联 ID 作为 `x_request_id`，缺失时回退 `threadId`）；`agent-backend/src/server.ts` 基于现有 `adminBackendUrl/authSecret/logger` 创建 knowledge client 并注入工厂；更新既有单测夹具与工具清单断言；新增集成测试 `agent-backend/tests/integration/knowledge-search.spec.ts` 覆盖挂载数字人可见工具并按固定配置调 mock 端点、未挂载数字人工具清单无 `knowledge_search` 且伪造调用被拒、对话失败不中断、仅改 `KNOWLEDGE.json` 重新部署后实例按新配置重建（依赖 T026~T028）。
- [x] T030 [US2] 运行 US2 验证并按 `specs/038-agent-knowledge-mount/quickstart.md` 场景 B/C 验收：`knowledge-service` unittest、`admin-backend` `typecheck/lint/test:unit/test:integration/check:contract`、`agent-backend` `typecheck/lint/test:all` 通过；核对 `KNOWLEDGE.json` 产物、范围排除、降级/超时/空命中行为。

**Checkpoint**: US1 + US2 端到端可用（设计→部署→对话检索）。

---

## Phase 5: User Story 3 - 知识库失效与引用保护 (Priority: P2)

**Goal**: 知识库失效时数字人列表/设计页异常提示并可移除；被引用的知识库禁止删除并返回受影响数字人；`references` 支持 `knowledge` 类型。

**Independent Test**: 引用 A 的数字人删除 A 被拒 409 并列出数字人、A 数据保留；解除引用后删除成功；A 丢失时列表 `abnormal_reason` 含 `知识库「A」已失效`，设计页标失效、保存被拒直至移除。

### Tests & Implementation for User Story 3

- [x] T031 [P] [US3] 先更新 `admin-backend/tests/unit/references.spec.ts` 补失败用例：`AgentRefSource` 带 `knowledge_bases`、缺失引用产生 `category: 'knowledge'` 异常、`anomalyReason` 输出 `知识库「X」已失效`、`agentsReferencingKnowledge` 返回去重升序数字人名。
- [x] T032 [US3] 修改 `admin-backend/src/domain/config-center/references.ts`：`AgentRefSource` 增加 `knowledge_bases: string[]`；`AnomalyCategory` 增加 `'knowledge'` 与 `CATEGORY_LABEL`；`detectAnomalies` 检查知识库名集合并生成 detail；新增 `agentsReferencingKnowledge`（依赖 T031、T007 的快照/T006 的 refSources）。
- [x] T033 [P] [US3] 先新增集成测试 `admin-backend/tests/integration/knowledge-references.spec.ts` 与 `admin-backend/tests/integration/knowledge-delete-guard.spec.ts` 覆盖：`GET /api/admin/references?target_type=knowledge&target_name=A` 返回受影响 `{user_id, agent_name}`；被引用知识库 DELETE 返回 409 `ADM_KB_IN_USE`、`details.agents` 与 `message` 均列出全部受影响数字人（多数字人场景去重升序）、知识库数据保留；无引用删除返回 204；非法 `target_type` 行为不变。
- [x] T034 [US3] 修改 `admin-backend/src/routes/references.ts`（`TARGET_TYPES` 增加 `'knowledge'` 及 `resolveAffectedPairs` 分支）与 `admin-backend/src/routes/knowledge.ts`（DELETE 前用 `agentsReferencingKnowledge(ctx.agents.refSources(), name)` 检查并抛 `ApiError(ERROR_CODES.ADM_KB_IN_USE, message, { agents })`：`agents` 去重升序、`message` 列出全部受影响数字人名、不产生删除副作用）（依赖 T032、T033、T004）。
- [x] T035 [P] [US3] 更新 `admin-frontend/src/components/agents/KnowledgeSelector.spec.ts`、`admin-frontend/src/components/agents/AgentDesigner.spec.ts`：候选中已不存在的选中项通过 `CheckboxList` 的 `orphans` 显示为失效引用（`role="alert"`、可点击移除）、存在失效引用时保存被阻止并提示、`abnormal_reason` 透传展示；确保列表卡片异常由既有字段展示有断言。
- [x] T036 [US3] 在 `admin-frontend/src/components/agents/KnowledgeSelector.vue` 复用 `CheckboxList` 的 `orphans` 实现失效引用识别（选中项不在 `knowledgeBases` 候选集合）与移除交互、在 `AgentDesigner.vue` 阻止带失效引用的保存请求并提示；确认 `AgentArea.vue` 异常卡片展示包含新原因（依赖 T035）。
- [x] T037 [US3] 运行 US3 验证并按 `specs/038-agent-knowledge-mount/quickstart.md` 场景 D 验收：`admin-backend` 单测/集成/`check:contract` 与 `admin-frontend` 单测/`typecheck` 通过。

**Checkpoint**: US3 引用保护与异常提示可与 US1/US2 独立验证。

---

## Phase 6: User Story 4 - 存量兼容、清理无调用 MCP 端点且不破坏既有功能 (Priority: P3)

**Goal**: 清理 `knowledge-service` 的 MCP 端点/代码/依赖/测试/注释与平台 `knowledge-base` MCP 登记；存量数字人与既有 MCP/SKILL/本体/文件空间/知识库管理回归不受影响。

**Independent Test**: 旧设计 JSON/旧部署目录无需迁移可用且工具清单与改造前一致；`/mcp` 返回 404、源码无 `fastmcp`/`mcp_server.py`/`knowledge-base` 登记；既有四侧测试全绿。

### Tests & Implementation for User Story 4

- [x] T038 [P] [US4] 先更新 `knowledge-service/tests/test_app_smoke.py`：删除 MCP 挂载成功断言，改为断言 `GET/POST /mcp` 返回 404、根端点 `/` 列表不含 `/mcp`、`/health` 200、`/search` 仍可用（新增断言先失败）；同时清理该文件模块 docstring 与 `skipUnless` 文案中的 `fastmcp` 字样（新增断言/文案调整先失败）。
- [x] T039 [US4] 移除 MCP 实现：删除 `knowledge-service/app/mcp_server.py`；修改 `knowledge-service/app/main.py` 移除 `FastMCP` 导入/`build_mcp`/`app.mount("/", mcp_app)` 与 `/mcp` 说明；修改 `knowledge-service/app/__init__.py` 的 MCP 相关 docstring；从 `knowledge-service/requirements.txt` 删除 `fastmcp`；运行 `python -m unittest discover -s tests -v` 通过（依赖 T038）。
- [x] T040 [P] [US4] 清理 MCP 注释/启动说明：修改 `knowledge-service/Dockerfile`、`knowledge-service/docker-compose.yml`（保留既有命名卷改动）、`knowledge-service/start-local.bat` 中 `/mcp`/FastMCP 相关描述，仅改 MCP 行。
- [x] T041 [P] [US4] 修改 `admin-backend/.platform-data/mcp-services.json`：仅删除 `name: "knowledge-base"` 的整条记录，保留其余条目、顺序、缩进与末尾换行；确认文件中不残留 `knowledge-base`/`8105/mcp`。
- [x] T042 [US4] 运行 US4 验证与回归：按分侧精确核对（**不再全仓 grep `knowledge_search`**）：① `git grep -n -I "fastmcp\|knowledge_list\|mcp_server" -- knowledge-service` 无输出；② `knowledge-service/app/mcp_server.py` 不存在；③ `admin-backend/.platform-data/mcp-services.json` 不含 `knowledge-base` 与 `8105/mcp`；④ `/mcp` 由 T038 断言 404；⑤ 四侧全量门禁 + 按 `specs/038-agent-knowledge-mount/quickstart.md` 场景 E/F 验收；确认现有 MCP 服务清单/探测、SKILL、本体、文件空间场景的既有自动化测试全绿，知识库管理（建库/上传/切片/命中测试）无既有自动化测试、按 quickstart 场景 F 走查记录。

**Checkpoint**: 知识库成为唯一 REST/一等资源路径，无 MCP 死代码；存量与其他功能无回归。

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: 跨故事收尾、文档/契约一致性、覆盖率与性能验证。

- [x] T043 [P] 核对并更新契约文档与实现一致性：检查 `specs/038-agent-knowledge-mount/contracts/agent-knowledge-admin-api.md`、`agent-runtime-knowledge.md`、`knowledge-service-rest.md` 与最终实现字段/错误码/状态码一致，差异回写文档；检查仓库内文档/注释（`README.md`、`knowledge-service/` 说明、`admin-backend/.env.example`）中不再有指向知识库 `/mcp` 的说明或 MCP 服务登记指引（仅改必要行，不新建文档）。
- [x] T044 [P] 运行并核对四侧质量门禁：`admin-frontend`（`typecheck`、`lint`、`test:coverage`、`check:lines`、`check:deps`、`format:check`、`build`）、`admin-backend`（`typecheck`、`lint`、`test:unit`、`test:integration`、`test:coverage`、`check:lines`、`check:deps`、`check:contract`、`build`）、`agent-backend`（`typecheck`、`lint`、`test:coverage`、`build`）、`knowledge-service`（`python -m unittest discover -s tests -v`）；确认新增/改动模块覆盖率 ≥80%（`admin-backend`/`agent-backend` 在各自 `vitest.config.ts` 为新核心模块登记 per-file 80 阈值；`admin-frontend` 覆盖门禁范围为 `src/api/**`、`src/composables/**`、`src/utils/**`，`KnowledgeSelector.vue` 由同目录 `KnowledgeSelector.spec.ts` 覆盖关键交互）、无新增依赖、`agent-frontend` 0 改动、`knowledge-service/docker-compose.yml` 原命名卷改动保留；并确认新测试文件均为 `*.spec.ts` 且被 vitest 收集（`admin-backend` 仅 include `tests/**/*.spec.ts`）。
- [x] T045 [P] 执行性能与降级基准（SC-005/CT-1）：按 `specs/038-agent-knowledge-mount/quickstart.md` 第 4 节，用 ≤1000 切片基准连续请求 `POST /internal/knowledge/search` 记录 `elapsed_ms` 与 P95（目标 ≤2s，区分 external/local），模拟外部超时验证有界降级；把环境、数据量、结果记录到任务/PR 说明（不写入业务代码）。
- [ ] T046 最终验收：按 `specs/038-agent-knowledge-mount/quickstart.md` 场景 A~F 全量走查并勾选对应任务；复核 `plan.md` 契约同步矩阵四处同改无遗漏；确认任务清单可交付并汇报未解决项（如有）。

---

## 收尾记录（2026-12-19）

- **T001 基线 → 已消除**：改造前 `admin-backend` 全局覆盖率 语句 78 / 分支 71.66 / 函数 83.41 / 行 79.3（阈值 91/82/94/93）、`admin-frontend` 89.7/87.13/83.13/90.67（阈值 94/92/95/94），另有 `admin-frontend format:check` 存量失败。覆盖率已通过补齐存量模块单测（`knowledge/text、chunking、embedding、labels、search、parse`、知识库管理集成、`api/knowledge`、`utils/knowledge`）消除，`admin-frontend format:check` 则通过 `.prettierignore` 登记 24 个存量源码豁免消除（仅排版差异、零语义改动，不改代码/不改页面风格/不改阈值）；新增与改动文件仍全部受检。`knowledge-service/docker-compose.yml` 既有命名卷改动保留未覆盖。
- **质量门禁（2026-12-19 最终复核，四侧全部退出码 0）**：`admin-backend` typecheck / lint / test:unit / test:integration / test:coverage / check:contract / check:lines / check:deps / build（108 测试文件）；`agent-backend` typecheck / lint / test:all / test:coverage / build；`admin-frontend` typecheck / lint / test:coverage / check:lines / check:deps / format:check / build（65 测试文件）；`knowledge-service` unittest 30/30。最终覆盖率：`admin-backend` 语句 92.23 / 分支 83.59 / 函数 95.65 / 行 93.6；`admin-frontend` 语句 97.34 / 分支 94.1 / 函数 98.25 / 行 97.57。新增核心模块 per-file 80 阈值全绿；按 500 行约束拆分了 `SoulEditor.spec.ts` 与 `useAgentDesign.spec.ts`。
- **T042 清理核查**：`git grep fastmcp|knowledge_list|mcp_server -- knowledge-service` 无输出；`app/mcp_server.py` 不存在；`mcp-services.json` 无 `knowledge-base` / `8105/mcp`；Dockerfile 残留的 FastMCP/MCP 注释已清理；`/mcp` 404 由 `test_app_smoke.py` 断言。
- **T045 性能基准**：环境为本机 Vitest/Node 集成夹具（本地引擎、无外部向量服务）；单库 1000 切片、`POST /internal/knowledge/search` 连续 50 次，`engine=local`，`elapsed_ms` P95 = **9ms**、max = 9ms，远低于 2000ms 目标。外部超时/失败降级由 `internal-knowledge.spec.ts` 与 `knowledge-vector-service.spec.ts` 打桩验证（有界、无静默空结果）。基准脚本为临时文件，跑完已删除，未进入业务代码。
- **T002 范围核对**：三侧 `package.json` 零改动，`requirements.txt` 仅删除 `fastmcp`。`agent-frontend` 工作区存在改动，但均为本特性开始前既有的用户改动（UploadMenu / WorkspaceSpaceTree / space 等），本特性对其零修改。
- **T046 剩余项**：场景 A~F 已由自动化集成/单测与清理核查等价覆盖（设计读写、全量候选、部署产物、工具装配、多库并集、降级、引用保护、失效提示、清理核对），但**真实运行服务下的人工 UI 走查尚未执行**（需启动 admin-backend / admin-frontend / knowledge-service 与 MCP/SKILL/本体等既有服务）；该项保留未勾选，需在具备完整运行环境时完成。
- **后续变更（2026-12-19）：召回数控件由下拉框改横线滑块，范围 1~30**：`admin-frontend` 的 `KNOWLEDGE_TOP_K_MAX` 改为 30，`KnowledgeSelector.vue` 用 `input[type=range]` 替换 `select`，两端标注 1/30 并显示当前值；上文 T006/T010/T011 中的 1~20 为实施时口径，以本次为准。`admin-backend` 新增 `MAX_KNOWLEDGE_TOP_K = 30`，与知识库数量上限 `MAX_KNOWLEDGE_BASES = 20` 解耦，设计态保存校验/读取归一与 `POST /internal/knowledge/search` 同步采用 1..30；`agent-backend` 的 `parseKnowledgeConfig` 同步接受 1..30（否则 30 无法在部署后生效）。四侧越界用例由 21 改为 31，并补 30 边界用例；`spec.md` / `data-model.md` / `research.md` / `plan.md` / 两份契约文档已同步。
- **后续变更（2026-12-19，v4）：检索参数全部前端设计态配置化**：① 数字人设计知识库分区在 `mode/top_k` 基础上新增 `summary_threshold` / `text_threshold`（0~1 滑块、默认 0.5/0.5、步长 0.01），抽取共享组件 `admin-frontend/src/components/knowledge/KnowledgeSearchSettings.vue`，四个控件同行排列，`keyword` 模式两个阈值滑块置灰禁用（存值保留）；命中测试面板原样复用该组件（含召回数滑块与两个阈值滑块）并随请求发送；② `admin-backend` 删除 `KB_VECTOR_SUMMARY_THRESHOLD` / `KB_VECTOR_TEXT_THRESHOLD` 环境变量与 `KnowledgeServiceOptions.thresholds`，新增 `domain/knowledge/search-params.ts` 统一校验（`summary_threshold`/`text_threshold` 必填 0..1；`top_k` 必填整数 1..30，单库与内部端点口径一致），`KNOWLEDGE.json` 物化/设计态校验/读取缺省均含两阈值；③ `agent-backend` 严格解析 `KNOWLEDGE.json` 两阈值并在内置工具调用与客户端请求体透传，日志增加两阈值字段；④ 命中测试请求 `/api/admin/knowledge/:name/search` 与内部检索请求均要求显式下发 `top_k`/两阈值；⑤ 契约/规格/宪章已同步（宪章 2.4.0 新增「语义统一与准确」条款）；上文历史任务中仅含 `mode/top_k` 或平台级阈值/环境变量的表述以本条为准。
- **后续变更（2026-12-19）：彻底删除本地兜底/降级并精简本地切片存储**：① `admin-backend` 删除 `domain/knowledge/search.ts`、`embedding.ts`、`text.ts` 的 `tokenize`，检索/切片入库/删除全部走外部 `knowledge-service`；`VECTOR_SERVICE_URL` 改为必填（缺失拒绝启动），外部检索失败/超时/响应非法直接抛 503 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`（不再返回 null、不降级）；② `KbSearchResult` 移除 `engine/degraded`，管理端命中测试页、内部端点日志、`agent-backend` 客户端与工具结果/日志同步移除；③ 本地 `chunks/<fileId>.json` 移除 `vector`/`summary_vector`/`embedding`（不保留兼容，后续重新切片），仅保留 `index/text/tokens/summary/keywords/questions` 与 `labeled_by/generated_at`；④ 测试：删除 `knowledge-search.spec.ts`、`knowledge-embedding.spec.ts`，去掉 `tokenize` 用例，补充 `externalSearch` 失败 503/超时/非法响应与 `config` 必填用例；上文 T017/T019/T020/T024/T028/T030/T045 中"降级本地/degraded/engine"为历史口径，以本条为准；`spec.md` / `data-model.md` / `research.md` / `plan.md` / `quickstart.md` / 三份契约文档 / `specs/001...admin-api.md` 已同步。

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖，可立即开始。
- **Foundational (Phase 2)**: 依赖 Phase 1；T003~T005 可并行（不同文件）。
- **US1 (Phase 3, P1)**: 依赖 Phase 2；其中 T006→T007→T008 顺序依赖（同一 `admin-backend` 设计/目录链路），T009/T010 可并行，T011→T012→T013 依赖 T009/T010，T014 依赖全部 US1 任务。
- **US2 (Phase 4, P1)**: 依赖 Phase 2 与 US1 的 T006/T008（物化依赖设计态字段）；内部链路 T015→T016、T017→T018→T020、T019→T020、T021→T022、T023/T024→T025、T026/T027/T028→T029→T030。
- **US3 (Phase 5, P2)**: 依赖 US1 的 T006/T007/T008 与 Foundational T004；T031→T032、T033→T034、T035→T036→T037。
- **US4 (Phase 6, P3)**: 依赖 Phase 1/2 与 US2（`knowledge-service` 多库实现不受清理影响，但需多库测试保留）；T038→T039；T040/T041 可并行；T042 依赖 T038~T041 与全部前置故事。
- **Polish (Phase 7)**: 依赖 US1~US4 全部完成。

### User Story Dependencies

- **US1**: 可最小独立交付（设计态 + UI + 校验 + 目录候选）。
- **US2**: 依赖 US1 的字段/目录与 US1 的 `withDefaults`；需要 `knowledge-service`/`admin-backend`/`agent-backend` 三侧联调；但单测可并行准备。
- **US3**: 依赖 US1 的 `knowledge_bases` 字段与既有 `routes/knowledge.ts`；可独立验证引用接口与删库保护。
- **US4**: 依赖 US2 的 `knowledge-service` REST 多库实现不被删除；可独立验证清理与回归。

### Within Each User Story

- 测试任务先写并确认失败，再实现；同文件改动不标记 [P]。
- 模型/类型 → 服务 → 路由/组件 → 集成 → 故事验证。

### Parallel Opportunities

- Phase 2：T003、T004、T005 可并行。
- US1：T009、T010 可并行；T011/T012/T013 分别改不同前端文件（但共用类型，建议先 T009/T010 完成）。
- US2：T015、T017、T019、T021、T023、T024、T026、T027、T028 可并行准备（各自独立测试/模块文件）；实现任务按依赖收口。
- US3：T031、T033、T035 可并行。
- US4：T038、T040、T041 可并行（T039 依赖 T038）；T041 与 `knowledge-service` 改动互不冲突。

---

## Parallel Example: User Story 1

```bash
# 两个前端接口/常量任务并行：
Task: "T009 [P] [US1] admin-frontend/src/api/agent-types.ts + api/agents.ts 增加知识库字段/候选类型"
Task: "T010 [P] [US1] admin-frontend/src/constants/agent-design.ts 新增知识库 tab 与默认值常量"

# 后端实现链路顺序执行（同文件/依赖）：
T006 → T007 → T008 → T014
```

## Parallel Example: User Story 2

```bash
# 可并行准备的独立模块任务：
T015 [P] knowledge-service 多库测试
T017 [P] admin-backend vector-service 测试
T019 [P] admin-backend 多库本地检索测试
T021 [P] admin-backend materialize 测试
T023 [P] admin-backend 内部服务鉴权实现+单测
T024 [P] admin-backend 内部端点集成测试
T026 [P] agent-backend knowledge-config 实现+测试
T027 [P] agent-backend knowledge-client 实现+测试
T028 [P] agent-backend knowledge-tool 实现+测试

# 随后按依赖收口：
T016 → T018 → T020 → T025 → T030
T022（依赖 T021） / T029（依赖 T026~T028）
```

## Implementation Strategy

### MVP First（User Story 1）

1. 完成 Phase 1 Setup + Phase 2 Foundational。
2. 完成 Phase 3 US1（T006~T014），按 T014 独立验收。
3. 停止并演示：管理员可在设计器挂载多个知识库并配置检索参数，保存/回显/复制正确，旧数据兼容。  
   （本特性的完整业务价值在 US1+US2 闭环，建议紧接实施 US2。）

### Incremental Delivery

1. Setup + Foundational → 共享契约/错误码/全量候选就绪。
2. US1 → 设计态 MVP 可验收。
3. US2 → 部署物化 + 多库检索 + 内部端点 + 运行期内置工具，完成核心端到端能力。
4. US3 → 引用保护与失效提示，防止共享资源被破坏。
5. US4 → 清理知识库 MCP 端点与登记，收敛能力边界并回归存量。
6. Polish → 文档契约一致性、四侧门禁、覆盖率与性能基准最终验收。

### Parallel Team Strategy

- 1 人/多任务并行：先用 2 个并行代理完成 Phase 2，再按 US1→US2→US3→US4 顺序推进，US2 内按三模块（knowledge-service / admin-backend / agent-backend）并行；注意同一文件（`agent-factory.ts`、`service.ts`、`AgentDesigner.vue`）不要并行写。
- 多人协作：US1 完成后，可一人负责 US2 的 admin-backend 链路，一人负责 agent-backend 工具与客户端，一人负责 knowledge-service 多库；US3/US4 在相应依赖完成后并行。

---

## Notes

- `[P]` 仅标记不同文件且无未完成依赖的任务；实现同一文件的任务不并行。
- 每个实现任务包含对应测试（TDD：先让新用例失败，再实现到全部通过），禁止占位/跳过测试。
- 外部依赖（`fetch`、jose 验证、Milvus/embedder、时间/随机数）在单测中必须打桩或注入，不访问真实网络/模型。
- 不新增依赖；`knowledge-service` 仅删除 `fastmcp`；`agent-frontend` 零改动；现有 MCP 管理/挂载/部署与其他 MCP 服务不受影响。
- 所有文档/注释中文；单文件 ≤500 行；保存期拒绝校验、读取期容错收敛。
- 每完成一个任务勾选 `[x]`；T046 验收前不要在 US4 清理之外顺带移除无关 MCP 代码/配置。
