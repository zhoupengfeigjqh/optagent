# Contract: knowledge-service REST 与 MCP 端点清理

**Feature**: 038-agent-knowledge-mount | **Date**: 2026-12-19

服务：`knowledge-service`（Python 3.12 + FastAPI + Pydantic v2 + Milvus）。基址由 `admin-backend` 环境变量 `VECTOR_SERVICE_URL` 配置。本契约只涉及 `admin-backend` 与 `knowledge-service` 之间的 REST 交互（不经过 MCP）。

---

## 1. `POST /search`（扩展：多知识库并集）

### 1.1 请求体

在既有字段上增量增加可选 `kb_names`：

```json
{
  "kb_name": "",
  "kb_names": ["产品手册", "故障排查"],
  "query": "如何重置管理员密码？",
  "mode": "vector",
  "top_k": 5,
  "thresholds": { "summary": 0.5, "text": 0.5 }
}
```

| 字段 | 变更 | 类型/约束 | 说明 |
|---|---|---|---|
| `kb_name` | 不变 | `string`，默认 `""`，trim | 单库检索；留空 = 全库。**当 `kb_names` 非空时忽略本字段** |
| `kb_names` | **新增可选** | `string[] \| null`，默认 `null`；元素 trim 后非空且 ≤64 字符，列表长度 1..20，去重（保留首次顺序）；空项/超长 → 422 | 提供非空列表时：在所列知识库并集内检索 |
| `query` | 不变 | `string` 1..1000，trim 非空 | |
| `mode` | 不变 | `keyword \| vector \| hybrid` | 默认 `hybrid`（既有默认不变；智能体链路会显式传 `vector`） |
| `top_k` | 不变 | `int` 1..50，默认 5 | 多库时为**全局** top_k |
| `thresholds` | 不变 | `{summary∈[0,1], text∈[0,1]}` 默认 `0.15/0.10`（仅直连调试用） | 平台链路必传：`admin-backend` 将请求/设计态的 `summary_threshold`、`text_threshold` 原样映射为 `thresholds.summary`、`thresholds.text`；不再由 `admin-backend` 环境变量决定 |

**兼容性**：

- 不传 `kb_names`（`null`/缺省）时行为与改造前**完全一致**：`kb_name` 空字符串 = 跨全部知识库。
- 既有 `admin-backend` 单库命中测试调用（只传 `kb_name`）无需改动请求体。
- 空数组 `kb_names: []`：按 `null` 处理（等价未提供，走 `kb_name` 逻辑），避免前端误传空数组导致歧义；但智能体内部端点不会发送空数组。

### 1.2 响应（增量字段）

```json
{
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
  "total_chunks": 24,
  "note": "向量检索（BGE-M3 双路合并）· 候选 24 片"
}
```

- 每个 hit **必须**包含 `kb_name`：来源 Milvus entity 的 `kb_name` 字段（`OUTPUT_FIELDS` 已包含；`hit_from_entity` 补充 `"kb_name": str(entity.get("kb_name", ""))`）。旧数据/缺失时为空字符串。
- `total_chunks`：多库时为所命中的知识库切片数之和（按存在库计数）；单库/全库沿用既有 `count()` 口径。
- 排序与截断：`score` 降序；结果条数 ≤ 请求 `top_k`（全局截断，不按库分配）。
- 空命中：`hits: []`，`total_chunks` 为候选数（若 0 给出 `note` 说明，例如 `所选知识库暂无切片`），HTTP 200。
- 错误：非法请求体 422（FastAPI 校验）；内部异常 500；均不返回 200 伪装成功。

### 1.3 过滤表达式（Milvus）

- 新增纯函数（`app/milvus_store.py`，可单测）：

```python
def kb_names_filter(kb_names: list[str]) -> str:
    quoted = ", ".join(f'"{escape_expr(name)}"' for name in kb_names)
    return f"kb_name in [{quoted}]"
```

- 解析规则（单一入口函数，如 `resolve_kb_filter(kb_name, kb_names)`）：
  - `kb_names` 非空：返回 `kb_names_filter(deduped)`，并记录 `filtered_kbs = deduped`；
  - 否则：返回 `kb_filter(kb_name)`（`kb_name` 非空）或 `""`（全库），沿用既有行为。
- `count`、`keyword_rank`、`vector_rank`、`search` 全部使用同一表达式；`search` 签名扩展为同时接受 `kb_name: str = ""` 与 `kb_names: list[str] | None = None`。
- hybrid 融合不受影响（全局 `limit = top_k` 与既有 `candidate_n = max(top_k * 3, 20)` 在同一过滤表达式上执行，跨库统一 RRF）。

---

## 2. `admin-backend` 侧调用（`vector-service.ts`）

- `ExternalSearchRequest` 增加可选 `kb_names?: string[]`；智能体多库检索必填；单库命中测试不传（保持既有请求体）。
- `thresholds` MUST 由调用方显式传入（`KnowledgeService` 校验 `summary_threshold`/`text_threshold` 为 0..1 有限数字后映射 `{ summary, text }`）；`admin-backend` 不再读取 `KB_VECTOR_SUMMARY_THRESHOLD` / `KB_VECTOR_TEXT_THRESHOLD` 或任何配置文件阈值，请求缺失/越界阈值直接 400 `VALIDATION_FAILED`。
- `normalizeHit` 增加 `kb_name`：`typeof item.kb_name === 'string' ? item.kb_name : fallbackKbName`（`fallbackKbName` 为请求的 `kb_name`，用于兼容旧服务返回）。
- 超时沿用 `VECTOR_SERVICE_TIMEOUT_MS`（默认 15000ms）；失败（非 2xx/超时/网络异常/响应非法）由 `externalSearch` 直接抛 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`（HTTP 503），**不再返回 `null` 降级本地**；`VECTOR_SERVICE_URL` 为必填配置。
- 切片入库 `/ingest` 失败仍令切片任务失败（不落本地切片记录）；本地 `chunks/<fileId>.json` 仅保存 `index/text/tokens/summary/keywords/questions` 与 `labeled_by/generated_at`，不保存向量字段（`vector`/`summary_vector`/`embedding` 已移除）。

---

## 3. `/mcp` 端点移除与依赖清理

### 3.1 行为变化

| 项目 | 改造前 | 改造后 |
|---|---|---|
| `GET/POST /mcp` | FastMCP streamable-http 端点（`knowledge_search`、`knowledge_list`） | **不存在 → 404** |
| 根路径 `/` 端点列表 | 含 `/mcp` | 不再含 `/mcp`；其余 REST 端点不变 |
| `app/main.py` 末尾 | `app.mount("/", mcp_app)` | 删除挂载与相关注释/导入 |
| `app/mcp_server.py` | 存在（FastMCP 工具实现） | **文件删除** |
| `requirements.txt` | 含 `fastmcp` | **删除 `fastmcp`** |
| `tests/test_app_smoke.py` | 断言 `/mcp` 挂载成功 | 删除 MCP 用例；改为断言 `/mcp` 返回 404 且根端点列表不含 `/mcp` |

其余接口保持完全不变：`/health`、`/search`、`/ingest`、`/delete`、`/embed`、`/parse`、`/` 根信息。

### 3.2 文档/启动脚本注释

删除或改写以下文件中的 MCP 说明（只改与 MCP 相关行）：

- `knowledge-service/Dockerfile`（注释中的 `/mcp`、FastMCP 描述）
- `knowledge-service/docker-compose.yml`（注释中的 `/mcp`；**保留**已有命名卷 `volumes:` 改动）
- `knowledge-service/start-local.bat`（提示文字/注释中的 MCP 地址）

### 3.3 其余仓库内清理（非本服务文件，便于联调核对）

- `admin-backend/.platform-data/mcp-services.json`：删除 `name === "knowledge-base"` 整条记录（见 `agent-knowledge-admin-api.md` §6）。
- 清理判定只针对 knowledge-service 的 MCP 残留：`fastmcp` 依赖、`app/mcp_server.py`、`knowledge_list` 工具、`/mcp` 端点与 `knowledge-base` 登记不得存在（测试对 `/mcp` 返回 404 的断言除外）。
- **注意**：`knowledge_search` 是本特性在 `agent-backend` 新增的内置工具名与日志事件，**不属于**清理范围；其他服务（ocr/jev/bom/fresh 等）自带的 `fastmcp`/`mcp_server.py` 亦不在本特性清理范围。

### 3.4 测试要求（`python -m unittest discover -s tests -v`）

新增/更新的测试须覆盖：

1. `schemas`: `kb_names` 去重/trim/空项拒绝/长度上限/与 `kb_name` 共存；
2. 纯函数 `kb_names_filter` 与 `resolve_kb_filter`（含特殊字符转义、并集、回退单库/全库）；
3. `store.search(kb_names=[...])` 使用并集表达式且全局截断 top_k、命中含 `kb_name`（用假 Milvus client / 假 embedder 打桩，不发真实网络/模型推理）；
4. `/mcp` 返回 404、根端点列表不含 `/mcp`、REST `/health` 与 `/search` 正常；
5. 旧单库调用（只传 `kb_name`）回归不变。
