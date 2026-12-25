# Quickstart: 数字人知识库挂载与内置检索

**Feature**: 038-agent-knowledge-mount | **Date**: 2026-12-19

本指南用于实现完成后的端到端验证与回归。接口细节见 `contracts/`，字段与校验见 `data-model.md`。

## 0. 前置条件

- Node.js ≥ 20（`admin-frontend` / `admin-backend` / `agent-backend` 已有依赖已安装）
- Python 3.12 环境用于运行 `knowledge-service` 单元测试（见其 `Dockerfile` 依赖）
- 已按仓库常规方式配置 `.env` / `.env.local`（含 `AUTH_SECRET`；`admin-backend` 默认监听 3001，`agent-backend` 默认 3000，`knowledge-service` 默认 8105）
- 启动 `knowledge-service` 并配置 `VECTOR_SERVICE_URL`（必填，未配置 `admin-backend` 启动失败；不提供本地兜底）
- 至少准备 3 个知识库（A、B 各完成切片入库，C 用于越权/范围排除），切片可用小文本文件即可

## 1. 四侧门禁命令

```powershell
# admin-frontend
cd admin-frontend
npm run typecheck; npm run lint; npm run test:coverage; npm run check:lines; npm run check:deps; npm run format:check; npm run build

# admin-backend
cd ../admin-backend
npm run typecheck; npm run lint; npm run test:unit; npm run test:integration; npm run test:coverage; npm run check:lines; npm run check:deps; npm run check:contract; npm run build

# agent-backend
cd ../agent-backend
npm run typecheck; npm run lint; npm run test:all; npm run test:coverage; npm run build

# knowledge-service
cd ../knowledge-service
python -m unittest discover -s tests -v
```

期望：全部退出码 0；无跳过/`.only`/占位测试；新增/改动模块覆盖率 ≥80%；`check:lines` / `check:deps` / `check:contract` 通过；测试过程不访问外网（fetch/时间/随机数已打桩）。

## 2. 自动化单测关注点（实现时确认已存在并通过）

| 侧 | 必测用例 |
|---|---|
| `admin-frontend` | `KnowledgeSelector.spec.ts`：多选/取消/搜索/空态/检索设置转发；`KnowledgeSearchSettings.spec.ts`：四个控件（方式/召回数/摘要阈值/切片阈值）同行、默认值（vector/5/0.5/0.5）、滑块边界与 0.01 步长、关键词模式下阈值滑块禁用置灰、脏数据非法提示；`HitTestPanel.spec.ts`：复用同一检索配置并按配置发送 `top_k/summary_threshold/text_threshold`；`AgentDesigner.spec.ts`：分区顺序在「本体」与「文件空间场景」之间、保存回显；`useAgentDesign.spec.ts`：旧 draft 默认值、复制带出新字段、阈值校验与 dirty 检测 |
| `admin-backend` | 单测：`agent-design` 保存拒绝/读取收敛/默认值（含阈值 0..1 边界与非法值）、references 知识库异常与引用者、materialize 仅 bases 非空写 `KNOWLEDGE.json`（含阈值，存量缺阈值补 0.5）、`internal-service-auth` JWT 签发/校验失败、多库检索阈值映射 `summary_threshold/text_threshold → thresholds.summary/text`；集成：catalog 全量候选、删库 409 `ADM_KB_IN_USE`、references `target_type=knowledge`、内部端点与命中测试端点 401/400/200（含阈值缺失/越界 400、缺失库跳过、外部失败 503、空命中） |
| `agent-backend` | `agent-instance`：无 `KNOWLEDGE.json`→未挂载、空 bases→未挂载、非法 JSON/字段/超 20 bases/阈值缺失或越界→配置损坏报错；`config-fingerprint`：`KNOWLEDGE.json` 纳入 `KEY_FILES`，仅改知识库配置（含阈值）重新部署后实例重建；`knowledge-tool`：未挂载不注入/不进工具清单、挂载后仅 `query` 入参、多余字段被忽略且范围/mode/top_k/阈值来自配置、超时/401/500→工具失败结果、空命中→成功空说明、日志含契约字段且不含 query/正文；`knowledge-client`：JWT claims 正确、请求体含阈值、超时中止 |
| `knowledge-service` | `schemas.kb_names` 校验/去重；`kb_names_filter`/`resolve_kb_filter` 转义与回退；`search(kb_names=...)` 并集+全局截断+hit 含 `kb_name`；`/mcp` 404、根端点不含 `/mcp`；旧单库调用回归不变 |

## 3. 手动/半自动验收场景

### 场景 A（US1 / SC-001）：设计态挂载与默认值

1. 启动 `admin-backend` + `admin-frontend`（`cd admin-frontend && npm run dev`，访问 `http://localhost:5174/admin/`）。
2. 管理员登录 → 数据准备 → 数字人 → 打开任一数字人设计 → 确认分区顺序：`SOUL / MCP 服务 / SKILL / 本体 / 知识库 / 文件空间场景`。
3. 点击「知识库」：应列出 A/B/C（超过 8 个知识库时也必须全部可见，验证不被分页截断）；新建数字人时默认选中「向量」、召回数 `5`、摘要召回阈值 `0.50`、切片召回阈值 `0.50`，且「检索方式 / 召回数 / 摘要召回阈值 / 切片召回阈值」四个控件位于同一行。
4. 切换为「关键词」：两个阈值滑块置灰禁用不可拖动；切回「混合」/「向量」恢复可配置。勾选 A、B，改为「混合」/ `8` / 摘要阈值 `0.60` / 切片阈值 `0.40`，保存；刷新页面重新打开 → 仍为 A、B + 混合 + 8 + 0.60 + 0.40。
5. 修改 `top_k` 为 `31` 或 `0`、阈值不在 0~1 → 保存被拒并出现可读提示，网络请求不落盘。
6. 在该数字人上点「新建 → 复制」→ 新草稿带入 A、B + 混合 + 8 + 0.60 + 0.40。
7. 知识库管理打开任一库 → 命中测试面板显示与数字人设计相同的检索方式 / 召回数 / 摘要召回阈值 / 切片召回阈值四控件；发起命中测试时请求体携带这些配置值（关键词模式下阈值仍随当前存值发送但不参与召回）。
8. 在「知识库管理」删除未被引用的临时库成功；删除 A（被引用）→ 返回 409，页面提示受影响数字人清单，A 仍存在。

### 场景 B（US2 / SC-002、SC-003、SC-004）：部署与检索

1. 为挂载 A、B（不挂 C）的数字人重新部署。
2. 检查运行端产物 `.opt-agent/users/{uid}/agents/{agent}/KNOWLEDGE.json` 存在且 `{bases:[A,B],mode,top_k,summary_threshold,text_threshold}` 与设计一致；未挂载知识库的数字人目录**不存在**该文件。
3. 用该数字人对话提问 A 内容 → 工具卡片出现「知识库检索」调用，结果命中带知识库名/文件名；换问 C 独有内容 → 不应命中 C 的切片（0 命中说明）。
4. 将 `top_k` 改为 3、`mode` 改为 `vector`、阈值改为 0.6 / 0.4 后重新部署再问 → 工具结果最多 3 条且上游请求携带 `top_k=3, summary_threshold=0.6, text_threshold=0.4`（`admin-backend` 映射为 `thresholds.summary=0.6, thresholds.text=0.4`）；修改配置但**不重新部署** → 仍按旧配置。
5. 用未挂载知识库的数字人对话 → 工具列表/对话中无知识检索工具；伪造工具调用被拒。
6. 构造多库数据（A/B/C 各 ≥4 切片）挂载 3 库、`top_k=5` → 返回 ≤5 条且按得分降序（全局 top_k，非每库 5 条）。

### 场景 C（超时 / 失败 / 空命中）

1. **外部向量服务正常**：正常返回命中/摘要/得分。
2. **未配置 `VECTOR_SERVICE_URL`**：`admin-backend` 拒绝启动并给出必填配置错误（不再有本地兜底）。
3. **外部配置但停掉/挂起 knowledge-service**：等待有界超时（默认 15s）后返回 503 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`，工具结果为失败卡片且可读，对话继续；**不降级本地**。
4. **知识库管理命中测试**：与智能体检索同一链路，外部失败同样返回 503 错误信封，不返回假成功空结果。
5. **空知识库/无切片提问**：命中 0 条，工具说明未命中/暂无切片，不报故障。

### 场景 D（US3 / 引用保护与异常）

1. 数字人引用 A 后调用 `GET /api/admin/references?target_type=knowledge&target_name=A` → `affected` 列出相关 `{user_id, agent_name}`。
2. 手工从设计 JSON 删除 A（或测试中删除 A 元数据）→ 数字人列表卡片 `abnormal=true` 且 `abnormal_reason` 含 `知识库「A」已失效`；打开设计页知识库分区标出失效引用；不移除直接保存 → 被拒；移除后可保存。

### 场景 E（US4 / SC-009）：清理验证

```powershell
# 1) /mcp 返回 404；REST 仍可用
curl -i http://127.0.0.1:8105/mcp
curl http://127.0.0.1:8105/health
curl http://127.0.0.1:8105/

# 2) 分侧精确核对（不做全仓 grep，避免误伤其他服务与新内置工具名 knowledge_search）
git grep -n -I "fastmcp\|knowledge_list\|mcp_server" -- knowledge-service
test ! -f knowledge-service/app/mcp_server.py
git grep -n -I "knowledge-base\|8105/mcp" -- admin-backend/.platform-data/mcp-services.json
```

期望：`/mcp` 返回 404；根端点列表不含 `/mcp`；`/health` 200；`knowledge-service` 内无 `fastmcp`/`knowledge_list`/`mcp_server` 残留且 `app/mcp_server.py` 不存在；`admin-backend/.platform-data/mcp-services.json` 无 `knowledge-base`（其他 MCP 条目原样保留）；`GET /api/admin/mcp-services` 不含 `knowledge-base` 且其他 MCP 服务探测/统计正常。`knowledge_search`（`agent-backend` 新增内置工具）与 `ocr/jev/bom/fresh` 等服务的 `fastmcp`/`mcp_server.py` 不在清理范围。

```powershell
# 3) 内部端点快速验证（示例：签发 60s 服务 JWT；需 jose 已安装于 admin-backend）
cd admin-backend
$env:AUTH_SECRET = "<与你本地 .env 相同值>"
$token = node --input-type=module -e "import {SignJWT} from 'jose'; const s=new TextEncoder().encode(process.env.AUTH_SECRET); console.log(await new SignJWT({}).setProtectedHeader({alg:'HS256'}).setIssuer('optagent-agent-backend').setAudience('optagent-admin-internal').setSubject('agent-backend').setIssuedAt().setExpirationTime('60s').sign(s));"
curl -i -X POST http://127.0.0.1:3001/internal/knowledge/search -H "Authorization: Bearer $token" -H "Content-Type: application/json" -H "X-Request-Id: quickstart-001" -d '{\"query\":\"重置密码\",\"kb_names\":[\"A\",\"B\"],\"mode\":\"vector\",\"top_k\":5,\"summary_threshold\":0.5,\"text_threshold\":0.5}'
```

期望：

- 正确 JWT + A/B（存在且已切片）→ 200，`hits` 每项含 `kb_name`，仅来自 A/B，`len(hits) <= 5`。
- 不带/错误 JWT → 401 `ADM_UNAUTHENTICATED`。
- `top_k=31`、`query` 为空、缺失/越界 `summary_threshold` 或 `text_threshold` → 400 `VALIDATION_FAILED`。
- 传入已删除的库名（或全部库名不存在）→ 200、`hits: []`、`note` 说明，不返回其他库结果。

### 场景 F（存量与无关功能回归 / SC-007）

1. 使用升级前已存在的数字人 JSON 与已部署目录：打开设计页正常、显示默认「向量 / 5 / 未挂载」；对话工具清单与改造前一致（无 `knowledge_search`）；保存不凭空产生引用。
2. 现有 MCP 服务管理（增删改、探测）、数字人 MCP 挂载与部署、SKILL、本体、文件空间场景、知识库管理（建库/上传/切片/命中测试）全流程回归正常；`admin-backend` 的 MCP 相关单测/集成测试全部通过。

## 4. 性能与基准验证（SC-005 / CT-1）

- 数据：单个知识库 ≤1000 切片（小文本切片即可），本地/局域网部署。
- 用内部端点按 `mode=vector` 连续请求 ≥50 次（或集成测试基准）：记录 `elapsed_ms`，计算 P95，目标 ≤ 2000ms。
- 外部向量服务模拟挂起（测试桩延迟 > `VECTOR_SERVICE_TIMEOUT_MS`）：验证在超时窗口内返回可读失败（503），无无限等待、无静默空结果。
- 记录测量环境、数据量与结果到 PR/任务记录，作为 CT-1 例外口径的实测依据。

## 5. 完成判定

- 第 1 节四侧门禁全绿
- 第 2 节列出的关键单测均存在且通过
- 场景 A~F 验收通过（可在 `tasks.md` 勾选）
- 场景 E 的分侧清理核对项为空（见上文分侧命令）
- 无新增依赖；`knowledge-service/docker-compose.yml` 原有命名卷改动未被覆盖
