# Data Model: 数字人知识库挂载与内置检索

**Feature**: 038-agent-knowledge-mount | **Date**: 2026-12-19

本文件定义本特性的持久化字段、运行期配置、派生视图与校验规则。接口格式见 `contracts/`。

## 1. 数字人设计态（`AgentDesignDocument`）

存储位置：`admin-backend/.platform-data/agents/{name}.json`（`PlatformStore`，乐观锁 `revision` 在存储层单独维护）。

### 1.1 字段（新增部分）

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `knowledge_bases` | `string[]` | 否 | `[]` | 挂载的知识库名称列表，无重复、顺序保留；空数组 = 未挂载 |
| `knowledge_search` | `KnowledgeSearchConfig` | 否 | `{ mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 }` | 检索方式、召回数与摘要/切片召回阈值 |

```ts
type KbSearchMode = 'keyword' | 'vector' | 'hybrid';

interface KnowledgeSearchConfig {
  mode: KbSearchMode;
  top_k: number; // 整数，1..30
  summary_threshold: number; // 0..1，摘要向量召回阈值，默认 0.5
  text_threshold: number; // 0..1，切片正文向量召回阈值，默认 0.5
}
```

完整文档既有字段（`name`、`code?`、`soul`、`mcp_services`、`skills`、`ontologies`、`scenario`、`updated_at`）保持不变。

### 1.2 写入校验（保存期，失败即拒）

| 字段 | 规则 | 失败错误码 |
|---|---|---|
| `knowledge_bases` | 数组；元素为非空字符串（trim 后判断）；无重复；每个名称 ∈ 平台当前知识库名集合 | 结构/重复/空值：`VALIDATION_FAILED`；清单外：`ADM_AGENT_INVALID_REF` |
| `knowledge_bases` 缺省 | `undefined`/`null` → `[]` | — |
| `knowledge_search` 缺省 | `undefined`/`null` → `{ mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 }` | — |
| `knowledge_search` | 须为普通对象（非数组/null） | `VALIDATION_FAILED` |
| `knowledge_search.mode` | 缺省 → `vector`；须为 `keyword | vector | hybrid` 之一（字符串） | `VALIDATION_FAILED` |
| `knowledge_search.top_k` | 缺省 → `5`；须为整数 ``number``（拒字符串、布尔、小数、NaN）且 `1 <= top_k <= 30` | `VALIDATION_FAILED` |
| `knowledge_search.summary_threshold` | 缺省 → `0.5`；须为有限 `number` 且 `0 <= value <= 1`（拒字符串/越界/NaN） | `VALIDATION_FAILED` |
| `knowledge_search.text_threshold` | 缺省 → `0.5`；须为有限 `number` 且 `0 <= value <= 1`（拒字符串/越界/NaN） | `VALIDATION_FAILED` |

> 语义：`summary_threshold` 仅指摘要向量召回阈值，`text_threshold` 仅指切片正文向量召回阈值；`mode=keyword` 时二者仍按上述规则校验与保存，仅界面置灰禁用（不清空），服务端关键词检索不使用阈值。

说明：与现有 `mcp_services/skills/ontologies` 一致的拒绝式校验；不静默剔除重复/非法/未知项。挂载数量上限 20（空数组 = 未挂载）；超过 20 → 400 `VALIDATION_FAILED`。

### 1.3 读取归一（读取期，容错收敛）

读取旧文档或手改文档时由 `AgentDesignService.withDefaults` 归一，保证设计页可打开：

| 输入异常 | 归一结果 |
|---|---|
| `knowledge_bases` 缺失/非数组 | `[]` |
| `knowledge_bases` 含空/非字符串/重复 | 过滤空与非字符串、去重、保持原顺序 |
| `knowledge_bases` 数量 > 20 | 截断为前 20（保持原顺序） |
| `knowledge_search` 缺失/非对象 | `{ mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 }` |
| `mode` 缺失/非枚举 | `'vector'` |
| `top_k` 非有限数字 | `5` |
| `top_k` 为小数/越界 | `Math.trunc` 后夹到 `[1, 30]` |
| `summary_threshold` / `text_threshold` 缺失/非有限数字 | `0.5` |
| `summary_threshold` / `text_threshold` 越界 | 夹到 `[0, 1]` |

归一结果写回响应（`GET /api/admin/agents/:name` 与列表内部使用）；下一次保存以保存期规则校验并落盘。

### 1.4 创建/更新/复制

- **创建**：前端新建草稿带默认值（`[]` + `vector`/`5`/`0.5`/`0.5`），或复制时从源数字人 `toDraft` 带出。
- **更新**：整份设计态提交 + `revision` 乐观锁（既有语义）。
- **复制（`resetToCopy`）**：`toDraft(source)` 必须显式复制 `knowledge_bases`（新数组）与 `knowledge_search`（新对象），避免共享引用。
- **复制差异与脏检查**：`dirty` 仍以 `JSON.stringify(toDraft(saved)) !== JSON.stringify(draft)` 判定，新字段自动纳入。

## 2. 平台统一清单候选（`KnowledgeListItem`）

来源：复用既有 `KnowledgeStore.listKnowledge()`（已是全量带统计投影、不分页/不截断）；本特性**不新增** store 方法，避免同职责两处实现。

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | `string` | 知识库名称（设计态引用的标识） |
| `description` | `string` | 简介 |
| `created_at` / `updated_at` | `string` | ISO 时间 |
| `chunk_rule` | `ChunkRule` | 库默认切片规则（既有） |
| `file_count` | `number` | 文件总数 |
| `ready_file_count` | `number` | 就绪文件数 |
| `chunk_count` | `number` | 切片总数 |
| `active_task_count` | `number` | 进行中任务数 |

`GET /api/admin/agents/catalog` 新增 `knowledge_bases: KnowledgeListItem[]`（全量，不受知识库列表页大小 8 限制）。

## 3. 引用关系与异常（`references.ts`）

- `ReferenceIndex.knowledgeBases: ReadonlySet<string>`（来自 `UnifiedCatalog.snapshot()`）
- `AgentRefSource.knowledge_bases: string[]`（`AgentDesignService.refSources()` 提供）
- `AnomalyCategory` 增加 `'knowledge'`，标签 `'知识库'`；失效文案：`引用的知识库 {name} 不在平台知识库列表中（可能已被删除）`
- `anomalyReason()` 汇总为 `知识库「{name}」已失效`（与既有三类同格式）
- `agentsReferencingKnowledge(agents, kbName): string[]`

### 生命周期状态（单个知识库引用）

```
引用有效  ──(知识库被删除/丢失)──▶  失效引用(orphan)
   ▲                                   │
   │                                   ├─ 列表卡片：abnormal=true + abnormal_reason
   │                                   ├─ 设计页：知识库分区标出失效引用，提供移除按钮
   │                                   └─ 保存：被拒（ADM_AGENT_INVALID_REF）直至移除
   └────────(管理员移除引用并保存)──────┘
```

知识库删除保护：目标知识库被任一数字人引用时 `DELETE /api/admin/knowledge/:name` 返回 409 `ADM_KB_IN_USE`（`details.agents` 列出数字人名，去重升序；`message` 中列出全部受影响数字人名），数据不变；解除全部引用后可删除。

## 4. 部署物化文件 `KNOWLEDGE.json`

仅当 `knowledge_bases.length > 0` 时写入；目录路径 `.opt-agent/users/{userId}/agents/{agentName}/KNOWLEDGE.json`，随 `OptAgentWriter` 整目录原子替换生效/清理。

```json
{
  "bases": ["kb-a", "kb-b"],
  "mode": "vector",
  "top_k": 5,
  "summary_threshold": 0.5,
  "text_threshold": 0.5
}
```

| 字段 | 类型 | 约束 |
|---|---|---|
| `bases` | `string[]` | 非空、去重、数量 1..20、每项 1..64 字符（来自设计态已校验名称） |
| `mode` | `"keyword" \| "vector" \| "hybrid"` | 与设计态一致 |
| `top_k` | `number` | 整数 1..30 |
| `summary_threshold` | `number` | 有限数字，0..1（来自设计态；缺失/非法由物化缺省 0.5；`agent-backend` 解析严格校验） |
| `text_threshold` | `number` | 有限数字，0..1（同上） |

### 运行期加载规则

| 磁盘状态 | `loadAgentConfig` 结果 | 工具行为 |
|---|---|---|
| 文件不存在 | `knowledge: undefined` | 不注入 `knowledge_search`（存量兼容） |
| 文件存在、JSON/字段非法 | 抛出 `AgentConfigError`（沿用配置损坏口径） | 数字人不可用（既有配置损坏行为） |
| 文件存在、`bases` 为空数组 | `knowledge: undefined` | 不注入工具 |
| 文件存在、合法非空 | `KnowledgeSearchConfig` | 注入 `knowledge_search(query)` |

## 5. 检索结果模型（`KbSearchHit` / `KbSearchResult`）

在既有 `admin-backend/src/domain/knowledge/types.ts` 上增量：

| 字段 | 变更 | 说明 |
|---|---|---|
| `KbSearchHit.kb_name` | **新增（必填）** | 命中切片所属知识库名；单库命中测试与多库检索均返回 |
| 其余 `KbSearchHit` 字段 | 不变 | `file_id/file_name/chunk_index/text/summary/keywords/questions/score/keyword_score?/vector_score?/vector_path?('summary'\|'chunk')` |
| `KbSearchResult` | **移除** `engine` / `degraded` | 现为 `mode/query/total_chunks/elapsed_ms/hits/note`（统一外部检索，无本地引擎/降级状态） |

### 本地切片存储（`admin-backend` chunks.json）

`KbChunk` 只保留 `index/text/tokens/summary/keywords/questions`；`KbChunkFile` 只保留 `file_id/file_name/chunks/labeled_by/generated_at`。`vector`、`summary_vector`、`embedding` 已删除，本地不保存向量（向量在 Milvus）；不保留旧文件兼容逻辑，重新切片后为新结构。

### 多库检索语义

- 输入：`kb_names`（去重非空集合）+ `query` + `mode` + `top_k` + `summary_threshold`（0..1 必填）+ `text_threshold`（0..1 必填）
- 范围：`kb_names` 并集；**绝不**追加其他库
- 排序：按 `score` 降序取全局前 `top_k`（hybrid 为跨库统一 RRF）
- `total_chunks`：所选且仍存在知识库的切片总数之和
- 缺失知识库：跳过并在 `note` 追加说明（如 `以下知识库已失效：x`）；若全部缺失 → `hits: []`、`total_chunks: 0`、`note` 说明
- 失败：外部向量服务不可用/超时/响应非法 → 抛 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`（HTTP 503，内部端点返回统一错误信封），**不降级本地、不伪装空命中**；存在库但无命中 → `hits: []`、200、`note` 说明

## 6. 内部检索端点请求/响应（`/internal/knowledge/search`）

见 `contracts/agent-knowledge-admin-api.md` §5。核心约束：

- `query`：字符串 1..1000（trim 后非空）
- `kb_names`：1..20 个非空字符串，去重前的重复允许被服务端拒绝或去重？**服务端拒绝重复/空项（`VALIDATION_FAILED`）**，确保调用方行为确定
- `mode`：必填枚举
- `top_k`：必填整数 1..30
- `summary_threshold`：必填有限数字 0..1（缺失/越界/非数字 → 400 `VALIDATION_FAILED`），映射为外部 `thresholds.summary`
- `text_threshold`：必填有限数字 0..1（同上），映射为外部 `thresholds.text`
- 单库命中测试请求（`POST /api/admin/knowledge/:name/search`）同样必填 `top_k`、`summary_threshold`、`text_threshold`，由前端共用检索配置控件下发
- 请求头追加 `X-Request-Id`（由 `agent-backend` 生成/透传，用于日志关联）
- 响应为 `KbSearchResult`（含 `kb_name` 命中字段）

## 7. 错误码增量（`admin-backend/domain/error-codes.ts`）

| 错误码 | HTTP | 触发 |
|---|---|---|
| `ADM_KB_IN_USE` | 409 | 删除仍被数字人引用的知识库 |
| `VALIDATION_FAILED`（既有） | 400 | 设计态 `knowledge_search`/`knowledge_bases` 形状/范围非法；内部检索/命中测试请求的 `top_k`/`summary_threshold`/`text_threshold` 非法或缺失 |
| `ADM_AGENT_INVALID_REF`（既有） | 400 | 保存设计引用不存在的知识库 |
| `ADM_UNAUTHENTICATED`（既有） | 401 | 内部检索服务 JWT 校验失败 |
| `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`（既有，本次启用） | 503 | 外部检索/向量服务不可用（检索超时/非 2xx/响应非法；切片 `/ingest` 失败以切片任务失败呈现） |

## 8. knowledge-service 数据结构增量

- `SearchRequest.kb_names: list[str] | None = None`（新增，可选）
  - 校验：列表长度 1..20；元素 trim 后非空且 ≤64 字符；去重后作为过滤集合（重复项由 validator 去重或拒绝——采用**去重**保留首次顺序，兼容调用方；空项拒绝）
  - 与 `kb_name` 关系：提供非空 `kb_names` 时使用 `kb_names`，忽略 `kb_name`；未提供时保持既有行为（`kb_name=""` = 全库）
- `hit_from_entity` 返回值增加 `"kb_name": str(entity.get("kb_name", ""))`
- Milvus filter：`kb_names` 非空 → `kb_name in ["a", "b"]`（每个元素经 `escape_expr`）；单库/全库沿用 `kb_filter`/空表达式
- `/mcp` 端点删除，不在数据模型中保留工具定义。
