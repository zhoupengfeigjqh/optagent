# Implementation Plan: 数字人知识库挂载与内置检索

**Branch**: `038-agent-knowledge-mount` | **Date**: 2026-12-19 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/038-agent-knowledge-mount/spec.md`

## Summary

把知识库确立为数字人的一等资源，并按现有前后端技术栈实现：

1. `admin-frontend`（Vue 3 + TypeScript + Vite）：在数字人设计器「本体」与「文件空间场景」之间新增「知识库」分区，支持全量候选中多选、检索方式（默认向量）、`top_k`（默认 5、1~30 滑块）与摘要/切片召回阈值（默认 0.5、0~1 滑块，关键词模式禁用），四个检索控件同行排列，保存/回显/复制带出并展示失效引用；命中测试页复用同一检索配置控件。
2. `admin-backend`（Fastify 5 + TypeScript ESM + PlatformStore）：设计态新增 `knowledge_bases` 与 `knowledge_search`（含阈值）字段及保存期校验/读取期归一；统一清单快照纳入知识库；部署物化 `KNOWLEDGE.json`（未挂载不生成，保持存量产物字节不变）；知识库引用保护；新增内部检索端点 `POST /internal/knowledge/search`，复用统一外部向量服务检索与多库阈值透传；清理无引用的 `knowledge-base` MCP 服务登记。
3. `knowledge-service`（Python 3.12 + FastAPI + Pydantic v2 + Milvus）：REST `/search` 支持多知识库并集筛选并在命中中返回 `kb_name`；移除 `/mcp` 端点、`mcp_server.py`、`fastmcp` 依赖、MCP 冒烟测试及注释。
4. `agent-backend`（Fastify 5 + TypeScript ESM + pi-agent-core）：读取可选 `KNOWLEDGE.json`；仅当挂载了至少一个知识库时向模型注入内置工具 `knowledge_search(query)`；调用 `admin-backend` 内部检索端点（服务 JWT 鉴权、有界超时、可读失败）；检索失败不阻断对话。
5. 按宪章同步更新契约文档、前后端类型、后端 schema 与测试，并在本地跑通各侧门禁。

无新增第三方依赖；`agent-frontend` 不修改。

## Technical Context

**Language/Version**:

- `admin-frontend`：Vue `^3.5.42`、TypeScript `^6.0.3`、Vite `^8.2.2`、Vitest `^5.0.0`（jsdom）
- `admin-backend`：Node `>=20`、TypeScript `^6.0.3`、Fastify `^5.12.3`、Vitest `^5.0.0`、jose `^6.2.12`（已有）
- `agent-backend`：Node `>=20`、TypeScript `^6.0.3`、Fastify `^5.12.3`、pi-agent-core `0.85.1`、Vitest `^5.0.0`、jose `^6.2.12`（已有）
- `knowledge-service`：Python 3.12（Dockerfile `python:3.12-slim`）、FastAPI + Pydantic v2、pymilvus、sentence-transformers（既有镜像内）

**Primary Dependencies**: 仅使用既有依赖（`vue`、`fastify`、`jose`、`zod`、`yaml`、`pydantic`、`pymilvus`、`@earendil-works/pi-agent-core`）。`knowledge-service/requirements.txt` 删除 `fastmcp`，不新增任何依赖。

**Storage**:

- 设计态：`admin-backend` `.platform-data/agents/{name}.json`（`PlatformStore`，版本化乐观锁）
- 知识库元数据：`.platform-data/knowledge/**`（既有 `KnowledgeStore`）
- 部署产物：`.opt-agent/users/{userId}/agents/{name}/KNOWLEDGE.json`（随目录整体替换，旧产物由 `OptAgentWriter` 原子切换）
- 向量：Milvus（经 `knowledge-service`）或 `admin-backend` 本地切片文件（兜底引擎）
- 平台 MCP 配置：`.platform-data/mcp-services.json`（仅删除 `knowledge-base` 一条，其余保留）

**Testing**:

- `admin-frontend`：`npm run test:coverage`（Vitest + `@vue/test-utils`，组件/组合式函数同目录 `*.spec.ts`）
- `admin-backend`：`npm run test:unit` / `npm run test:integration` / `npm run test:coverage`（`tests/unit` 与 `tests/integration`，Fastify `app.inject`；外部 fetch 打桩）。测试文件统一 `*.spec.ts`（`vitest.config.ts` 仅 `include: ['tests/**/*.spec.ts']`），新用例优先补进既有 `tests/unit/{materialize,references,agent-design,unified-catalog}.spec.ts`、`tests/integration/agents.spec.ts`
- `agent-backend`：`npm run test:all`（`tests/unit` 与 `tests/integration`；`fetch`、时间、随机数打桩或注入依赖）
- `knowledge-service`：`python -m unittest discover -s tests -v`（既有 `unittest`；Milvus/Embedder 用假对象或纯函数测试）

**Target Platform**: Linux 容器部署（`docker compose`），本地开发/门禁在 Windows 宿主机（Node 20+ / Python 3.12）。

**Project Type**: 多子项目 Web 应用（管理端前后端 + 运行端后端 + 外部向量服务），非新建项目。

**Performance Goals**:

- `GET /api/admin/agents/catalog` 与设计保存新增字段后 P95 ≤ 500ms（沿用既有口径）
- `admin-frontend` `KnowledgeSelector` 首次渲染 ≤ 100ms；交互反馈 ≤ 100ms（本地交互）
- 单次知识检索（≤1000 切片、局域网）P95 ≤ 2s（SC-005）；该端点属外部向量推理链路，见 Complexity Tracking CT-1
- 流式对话不因知识检索阻塞；单次检索有界超时（`admin-backend` 外部向量 15s 默认，失败即返回 503；`agent-backend` 客户端总超时 30s 默认）

**Constraints**:

- 检索范围/方式/返回条数在服务端强制，模型入参只有 `query`
- 未挂载知识库的数字人工具清单与改造前一致
- 知识库不进入 MCP 服务清单、`MCP.json` 或 MCP 挂载；不改动现有 MCP 能力
- 多库检索并集、全局 `top_k`；结果不得包含未挂载库
- 失败/超时必须用户可感知且错误入结构化日志，不静默空结果（不提供本地兜底/降级）
- 单文件 ≤500 行；注释极简；不引入第三方库

**Scale/Scope**: 平台级单实例；知识库数量通常 < 100，单次挂载 1~20 个；单次 `top_k` ≤ 30；预计改动约 40~60 个文件（含测试与文档）。

**Unknowns**: 无（`NEEDS CLARIFICATION` 已全部在规格与 `research.md` 收敛）。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查项 | 结论 |
|---|---|---|
| 一、中文文档与规格驱动 | 全部计划/研究/契约/模型/快速开始文档中文；先完成 spec→plan→tasks 再改代码 | PASS |
| 二、代码质量与模块化边界 | 前端 PascalCase 新组件 `KnowledgeSelector.vue`（`<script setup>` + scoped CSS），类型显式无 `any`；后端保持 routes→domain→infra，routes 不直连文件系统；新增文件 ≤500 行；注释仅保留必要约束 | PASS |
| 三、测试完备性 | 前端新组件 `KnowledgeSelector.spec.ts`，改动 composable/组件补测；`admin-backend` 新内部端点有集成测试、设计校验/引用/物化有单测；`agent-backend` 配置解析/工具条件注入/客户端超时/失败单测 + 集成联动；`knowledge-service` 多库检索与 `/mcp` 移除测试；外部 fetch/时间/随机数打桩；覆盖率新增/改动模块 ≥80% | PASS |
| 四、无障碍与可用性 | 复用 `TabsNav`（键盘可达）与 `CheckboxList`（原生 checkbox + fieldset/legend + 原生搜索框）；检索参数使用 `fieldset/legend` + 原生 `select` / `input[type=number]`（带 label、`aria-describedby` 提示）；失效引用使用 `role="alert"` 文本（非仅颜色）；保存异步三态（`saving` 禁用按钮 + "保存中…"） | PASS |
| 五、性能与数据一致性 | 设计保存与目录接口无 N+1（一次性取全量知识库清单）；部署仍由既有原子目录替换完成；删除保护读一致快照；破坏性删除二次确认沿用现有知识库删除流程；前端派生用 `computed` 缓存。**例外**：内部检索端点依赖外部 BGE-M3 推理，无法保证 P95 ≤500ms，见 Complexity Tracking CT-1 | PASS（含登记例外 CT-1，已确认） |
| 六、技术治理与依赖控制 | 不新增依赖；删除 `fastmcp` 属减少依赖；版本锁定不变 | PASS |
| 七、接口契约与前后端一致性 | 同步更新 `contracts/*`、`admin-frontend/src/api/*` 类型、`admin-backend` 请求/响应结构/错误码、`agent-backend` `KNOWLEDGE.json` 与工具契约；跨侧四处同改（见 Impact Matrix）；错误响应沿用 `{ error: { code, message, details? } }` | PASS |
| 八、测试与部署简单可控 | 各子项目沿用既有单命令门禁脚本；不依赖容器跑测试；`quickstart.md` 提供非交互验证命令 | PASS |
| 九、故障失败与故障可观测 | 外部向量失败/超时有界返回 503 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE` 统一错误信封，工具侧 `toolErrorResult` 可读失败卡片（**不降级本地**）；不静默返回空命中；日志含 `req_id`/用户/数字人/线程/耗时；超时/重试有界 | PASS |
| 治理：适用范围 | 本特性仅改 `admin-frontend`、`admin-backend`、`agent-backend`、`knowledge-service`；不改四个受约束子项目之外的 `agent-frontend`、`gateway` 等 | PASS |

### agent-frontend 存量补测结论（宪章文首待办 1）

本特性不修改 `agent-frontend` 任何源码（知识检索沿用其既有工具调用卡片展示），也不新增该子项目模块；因此**不启动 `agent-frontend` 存量补测专项**，其覆盖率地板维持现状（53 / 59 / 42 / 52）。本特性新增/改动模块全部在 `admin-frontend`、`admin-backend`、`agent-backend` 与 `knowledge-service`。

### Post-Design Re-Check（Phase 1 完成后）

设计产物（`research.md`、`data-model.md`、`contracts/*`、`quickstart.md`）完成后复核：原则一~四、六~九保持 PASS；原则五仍为 CT-1 登记的已说明例外，无新增违规；跨侧契约均已落入 `contracts/` 文件且与类型一一对应。

## Project Structure

### Documentation (this feature)

```text
specs/038-agent-knowledge-mount/
├── spec.md              # 已生成（第二稿：含 MCP 端点清理）
├── plan.md              # 本文件
├── research.md          # Phase 0 决策记录（R1~R10）
├── data-model.md        # Phase 1 数据模型与状态/校验
├── quickstart.md        # Phase 1 本地验证与非交互冒烟
├── contracts/           # Phase 1 接口契约
│   ├── agent-knowledge-admin-api.md
│   ├── agent-runtime-knowledge.md
│   └── knowledge-service-rest.md
├── checklists/
│   └── requirements.md
└── tasks.md             # /speckit.tasks 生成（不在本阶段创建）
```

### Source Code (repository root)

```text
admin-frontend/src/
├── constants/agent-design.ts                 # 分区加 knowledge；默认值/top_k 范围常量
├── constants/error-messages.ts               # ADM_KB_IN_USE 码与文案（check:contract 四处同步）
├── api/agent-types.ts                        # AgentDesign/Payload 新字段；KnowledgeSearchConfig
├── api/agents.ts                             # AgentCatalog 加 knowledge_bases
├── api/knowledge-types.ts                    # 复用/导出 KnowledgeListItem 投影类型
├── composables/useAgentDesign.ts             # draft/emptyDraft/toDraft/复制带出知识库字段
├── components/agents/KnowledgeSelector.vue   # 新增：多选 + 检索配置（共享组件 KnowledgeSearchSettings）
├── components/agents/AgentDesigner.vue       # 新 tab 分支 + setter + 新 prop
├── components/agents/AgentArea.vue           # catalog 加载 knowledge_bases 并下发
├── components/agents/KnowledgeSelector.spec.ts   # 新增测试
└── composables/useAgentDesign.spec.ts、components/agents/*.spec.ts  # 补测

admin-backend/
├── src/domain/config-center/agent-design.ts  # 字段、校验、withDefaults、refSources
├── src/domain/config-center/references.ts    # knowledge 异常类别 + agentsReferencingKnowledge
├── src/domain/config-center/reference-index.ts # knowledgeBases 集合
├── src/domain/config-center/unified-catalog.ts # 注入 KnowledgeStore，快照含知识库名
├── src/domain/knowledge/types.ts             # KbSearchHit 加 kb_name；候选投影类型
├── src/domain/knowledge/search.ts            # IndexedChunk/hit 带 kb_name；hybrid key 含 kb_name
├── src/domain/knowledge/service.ts           # 多库并集检索（外部+本地）与缺失库跳过
├── src/domain/knowledge/vector-service.ts    # /search 支持 kb_names；hit 归一保留 kb_name
├── src/domain/knowledge/store.ts             # 复用既有 listKnowledge() 全量投影（不新增方法）
├── src/domain/auth/internal-service-auth.ts  # 新增：内部服务 JWT 签发校验辅助
├── src/routes/agents.ts                      # /catalog 加 knowledge_bases
├── src/routes/knowledge.ts                   # DELETE 引用保护（ADM_KB_IN_USE）
├── src/routes/references.ts                  # target_type 加 knowledge
├── src/routes/internal-knowledge.ts          # 新增：POST /internal/knowledge/search
├── src/domain/error-codes.ts                 # 新增 ADM_KB_IN_USE（409）
├── src/domain/deploy/materialize.ts          # bases 非空时写 KNOWLEDGE.json
├── src/context.ts、src/server.ts             # wiring：knowledge 提前装配、catalog 注入、内部路由注册
├── .platform-data/mcp-services.json          # 删除 knowledge-base 条目
└── tests/unit/**、tests/integration/**      # 新增/更新测试

agent-backend/src/
├── types.ts                                  # KnowledgeSearchConfig 进 AgentConfigBundle
├── domain/agent-instance.ts                  # 读取可选 KNOWLEDGE.json（缺失=未挂载）
├── domain/config-fingerprint.ts              # KNOWLEDGE.json 纳入 KEY_FILES（部署后实例重建）
├── domain/knowledge-config.ts                # 新增：配置类型/解析/校验/工具描述生成
├── infra/knowledge-client.ts                 # 新增：JWT 鉴权 + 超时 + 调 admin 内部检索重试边界
├── infra/knowledge-tool.ts                   # 新增：构造内置 AgentTool（仅 query 入参）
├── infra/agent-factory.ts                    # 条件注入工具、加入 builtinNames、兜底错误
├── server.ts                                 # 注入 knowledge client 依赖（baseUrl/authSecret/超时）
├── routes/agents.ts / domain/agent-catalog.ts # 可选：如能力投影需反映条件工具（默认不改）
└── tests/unit/**、tests/integration/**       # 新增/更新测试

knowledge-service/
├── app/schemas.py                            # SearchRequest 加 kb_names；校验
├── app/milvus_store.py                       # kb_filters 多库；hits 带 kb_name
├── app/main.py                               # /search 透传 kb_names；移除 FastMCP 挂载与 /mcp 文档
├── app/mcp_server.py                         # 删除
├── requirements.txt                          # 移除 fastmcp
├── tests/test_app_smoke.py                   # 删除 MCP 用例，加 /mcp 404 断言
├── tests/test_search_multi_kb.py             # 新增多库过滤/并集命中测试
├── Dockerfile、docker-compose.yml、start-local.bat # 清理 MCP 注释（保留无关改动）
```

**Structure Decision**: 沿用仓库既有四侧结构，不新增子项目、包或服务。管理平台侧所有业务规则集中在 `admin-backend/domain`（校验、快照、物化、检索），路由只做 HTTP 映射；运行侧只保留"配置加载 + 工具适配 + 内部检索客户端"；`knowledge-service` 仅扩展 REST 检索与删除 MCP 端点。

### 影响面与契约同步矩阵

| 契约点 | 文档 | 前端类型 | 后端结构 | 测试 |
|---|---|---|---|---|
| 数字人设计态新字段 | `contracts/agent-knowledge-admin-api.md` | `api/agent-types.ts` | `agent-design.ts` | 前端组件/草稿测试 + admin 单测/集成 |
| 目录知识库候选 | 同上 | `api/agents.ts` | `unified-catalog.ts` + `routes/agents.ts` | admin 集成 + `AgentArea.spec.ts` |
| 引用异常与删库保护 | 同上 | 复用 `abnormal`/`abnormal_reason` + NotFound 错误 | `references.ts`/`routes/knowledge.ts` | admin 单测/集成 |
| 错误码 `ADM_KB_IN_USE` 四处同步 | `agent-knowledge-admin-api.md` §4 + `specs/001-digital-human-platform/contracts/admin-api.md` §0.4 | `constants/error-messages.ts`（`ADMIN_ERROR_CODES`/`ERROR_MESSAGES`） | `error-codes.ts`/`ERROR_STATUS` | `check:contract` + admin 单测/集成 |
| 内部检索端点 | 同上 + `agent-runtime-knowledge.md` | 不涉及（内部） | `routes/internal-knowledge.ts` | admin 集成 + agent 客户端集成 |
| `KNOWLEDGE.json` 与 `knowledge_search` 工具 | `contracts/agent-runtime-knowledge.md` | 不涉及 | `materialize.ts` ↔ `agent-instance.ts`/工具 | admin 物化单测 + agent 单测/集成 |
| `knowledge-service` 多库 `/search` 与 `/mcp` 移除 | `contracts/knowledge-service-rest.md` | 不涉及 | `vector-service.ts` ↔ `schemas.py`/`milvus_store.py` | admin 单测(eval fetch 打桩) + python 单测 |

## Complexity Tracking

> 本特性仅登记以下一项宪章原则五的例外，其余无违规。

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| CT-1：`POST /internal/knowledge/search` 依赖外部 BGE-M3 向量推理，无法保证 P95 ≤500ms（宪章原则五后端接口 P95 口径） | FR-017 要求统一使用外部知识库向量服务且与命中测试同源；embedding 推理耗时由外部模型决定，平台不可控 | ① 只用本地兜底引擎：违反 FR-017 且检索质量/一致性下降（**2026-12-19 已彻底删除本地兜底**）；② 改异步 202 + 轮询：工具调用仍需等待结果且让模型/前端复杂度翻倍；③ 预计算查询向量：查询语句不可预知。缓解：显式有界超时（外部默认 15s，客户端总超时 30s 可配）、失败/超时返回 503 统一错误信封与可读工具错误（不降级本地）；按 SC-005 以 ≤1000 切片局域网 P95 ≤2s 作为可验证口径，并在 `quickstart.md` 记录测量方式。**本例外已于 2026-12-19 经用户确认。** |

平台差异风险：本特性不新增原生模块；知识库名由既有 `assertSafeName` 约束（无路径分隔符），物化文件名为固定常量 `KNOWLEDGE.json`，不引入 Windows/Linux 路径差异新风险。`knowledge-service/docker-compose.yml` 存在与本特性无关的未提交改动（命名卷），实施时只改 MCP 注释并保留该改动。

## Phase 0: Outline & Research

已完成并写入 [research.md](./research.md)，涵盖 10 项决策与备选方案：

- R1 知识库一等资源（不经 MCP）的边界与数据流
- R2 设计态字段形状与默认值（`knowledge_bases` + `knowledge_search`）
- R3 校验口径：保存拒绝 vs 读取收敛
- R4 多库并集检索实现（Milvus `kb_name in [...]`；本地合并单索引全局排序；hybrid key 含 `kb_name`）
- R5 平台统一检索入口与多库语义（统一外部检索、缺失库跳过）
- R6 内部服务鉴权（`AUTH_SECRET` 签名的服务 JWT，`iss/aud/sub/exp`；非 `/api/admin` 前缀）
- R7 运行时条件内置工具（仅 query；固定配置；加入 `builtinNames` 走既有规则/权限闸门）
- R8 部署物化策略（仅 bases 非空写 `KNOWLEDGE.json`，整体目录替换自然清理）
- R9 引用一致性/删除保护/错误码（`ADM_KB_IN_USE`；references 加 `knowledge`）
- R10 清理知识库 MCP 端点与登记（删除范围、保留 REST、运行配置清理）

所有 Unknowns 均已解决，无遗留 `NEEDS CLARIFICATION`。

## Phase 1: Design & Contracts

- 数据模型：[data-model.md](./data-model.md)
  - `AgentDesignDocument` 扩展、`KNOWLEDGE.json`、`KnowledgeListItem` 候选投影、引用关系、`KbSearchResult`/`KbSearchHit` 加 `kb_name`、内部检索请求/响应、知识库多库查询
  - 状态与校验矩阵（正常/异常/边界）、读取收敛与保存拒绝口径、错误码表
- 契约：
  - [contracts/agent-knowledge-admin-api.md](./contracts/agent-knowledge-admin-api.md)：目录、数字人设计读写、references、删库 409、内部检索端点
  - [contracts/agent-runtime-knowledge.md](./contracts/agent-runtime-knowledge.md)：`KNOWLEDGE.json`、内置工具、失败/日志、服务 JWT
  - [contracts/knowledge-service-rest.md](./contracts/knowledge-service-rest.md)：`/search` 多库扩展、命中 `kb_name`、`/mcp` 移除与依赖清理
- 验证指南：[quickstart.md](./quickstart.md)
  - 四侧本地门禁命令、关键场景手测/集成命令、非交互冒烟（含 `/mcp` 404、catalog 候选、部署产物、内部检索 401/400/200）

## Phase 2: Task Planning Approach

（由 `/speckit.tasks` 展开）建议任务顺序：

1. `knowledge-service`：多库检索契约与实现 + 单测；移除 MCP（代码/依赖/测试/注释）——独立可验证
2. `admin-backend` 基础：设计态字段/校验/默认值 + catalog 快照/接口 + references/删除保护 + 错误码 + 故障注入测试
3. `admin-frontend`：类型/草稿/组件/tab/目录消费 + 组件与 composable 测试
4. `admin-backend` 部署与检索：`KNOWLEDGE.json` 物化 + 多库统一检索服务 + 内部端点/JWT/日志 + 运行配置清理 + 测试
5. `agent-backend`：配置加载/条件工具/客户端/失败卡片/日志 + 测试
6. 契约/文档最终核对与四侧本地门禁回归（含全量测试 + 行数/依赖/错误码契约检查）

### 测试与验证策略（对应 SC）

| SC | 验证方式 |
|---|---|
| SC-001/SC-002 | 前端 `KnowledgeSelector.spec.ts`/`AgentDesigner.spec.ts`/`useAgentDesign.spec.ts` 断言默认值、多选、保存回显、复制；admin 集成断言本部署后生效 |
| SC-003/SC-004 | admin 集成测试（多库并集全局 top_k、未挂载库 0 命中）+ agent 集成测试（未挂载工具不可见；挂载后仅所选库）+ knowledge-service 单测（`in` 过滤） |
| SC-005 | 本地基准脚本/quickstart 记录：≤1000 切片单次检索耗时；`knowledge-service` mock 超时场景验证有界返回 |
| SC-006 | 各侧异常用例清单：非法参数、失效引用、删库 409、未挂载调用、外部超时/不可用失败、空命中、并发 revision 冲突 |
| SC-007 | 旧设计 JSON/旧部署目录夹具有/无 `KNOWLEDGE.json` 回归；既有 MCP/SKILL/本体/文件空间/知识库测试全跑 |
| SC-008 | `quickstart.md` 四侧门禁命令与期望结果；覆盖率报告核对新增/改动模块 ≥80% |
| SC-009 | ① 删除后 `POST /mcp` → 404；② 分侧精确核对（`fastmcp`/`knowledge_list`/`mcp_server` 仅在 `knowledge-service`、`knowledge-base` 仅在 `mcp-services.json`）无残留；③ `mcp-services.json` 无 `knowledge-base`；④ 其他 MCP 服务相关测试通过 |

## 修订记录

- 2026-12-19（`/speckit.analyze` 一致性修订）：确认 CT-1 例外；`store.ts` 复用既有 `listKnowledge()` 不新增方法；`KNOWLEDGE.json` 纳入 `config-fingerprint.ts`；错误码 `ADM_KB_IN_USE` 按 `check:contract` 四处同步；admin-backend 测试统一 `*.spec.ts`；清理验收改为分侧精确 grep（不再全局禁用 `knowledge_search`，其他服务不受影响）。
- 2026-12-19（v4 检索参数前端化 + 宪章 2.4.0）：按用户要求删除本地兜底；`summary_threshold`/`text_threshold`/`top_k` 全部由设计态前端配置并经 `KNOWLEDGE.json` → agent 工具 → 内部端点 → `knowledge-service` 显式透传，移除 `KB_VECTOR_SUMMARY_THRESHOLD`/`KB_VECTOR_TEXT_THRESHOLD` 环境变量；命中测试页与设计器共用 `KnowledgeSearchSettings`（四个控件同行，关键词模式禁用阈值）；命名与默认值按宪章 2.4.0「语义统一与准确」统一。
