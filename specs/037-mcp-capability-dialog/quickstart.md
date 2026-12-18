# 快速验证指南：Agent 前端 MCP 服务能力全景弹窗

**Feature**: `037-mcp-capability-dialog` | **Date**: 2026-12-18

本指南用于实现完成后的端到端验证与回归检查。字段与文案口径以 [data-model.md](./data-model.md)、[contracts/mcp-capability-api.md](./contracts/mcp-capability-api.md)、[contracts/ui-contract.md](./contracts/ui-contract.md) 为准。

---

## 1. 前置准备

- 四个子项目依赖已安装（`admin-backend`、`admin-frontend`、`agent-backend`、`agent-frontend` 各自 `npm install`）。
- 本地可启动：MySQL（`admin-backend` 用）、`admin-backend`、`agent-backend`、`admin-frontend`、`agent-frontend`。
- 至少 1 个已配置的 MCP 服务（有 `allowed_tools`），并已授权给 1 个当前数字人。
- 参考图：仓库根 `能力全景图.png`。

---

## 2. 自动化门禁（必须全部通过）

```bash
# 1) admin-backend
cd admin-backend
npm run typecheck && npm run lint && npm run check:lines && npm run check:deps
npm run test:unit && npm run test:integration
npm run build

# 2) admin-frontend
cd ../admin-frontend
npm run typecheck && npm run lint && npm run check:lines && npm run check:deps
npm test
npm run build

# 3) agent-backend
cd ../agent-backend
npm run gate            # typecheck + lint + test:coverage + build
npm run test:integration

# 4) agent-frontend
cd ../agent-frontend
npm run typecheck && npm run lint
npm test
npm run build
```

期望：全部退出码 0；无新增第三方依赖（`check:deps` 通过）；单文件 ≤500 行（`check:lines` 通过）；`admin-backend` 的 `check:contract` 通过（无新增错误码）。

重点测试用例（实现阶段应存在且通过）：

- `admin-backend`：`display_name` 缺省/trim/40 字边界/控制字符拒绝/非字符串拒绝；更新 `undefined` 保留、`''` 清空；存量文档读取补 `''`；物化非空才写键、空值不写键。
- `agent-backend`：`MCP.json` 宽松解析（缺键/空/非字符串忽略）；能力投影 `tool_count` 与 `tools` 不变量、label 优先级、说明 240 字裁剪、无缓存时 `tool_count: null`；`cachedTools` 只读且零网络调用；`GET /api/agents/:name`（当前 vs 非当前）与 `GET /api/agents/current/mcp` 字段一致性；响应不含 `headers/url/command/args`；SSE 载荷含能力字段。
- `agent-frontend`：`McpCapabilityDialog` 分区/文案/空态/四态状态/focus 归还/Esc 与遮罩关闭；`McpStatusItem`/`McpStatusList`/`ChatHeader`/`AgentPanel` 点击与键盘事件；`ChatPanel` 唯一弹窗实例与切换替换；`utils/mcp-capability` 缺失字段兜底。
- `admin-frontend`：新建弹窗与调用配置表单中文名回显/提交；列表卡片与详情有/无中文名两种渲染。

---

## 3. 接口级验证（curl / REST 客户端）

以下命令基于本地默认端口（按实际环境调整地址与登录态 Cookie/Token）。管理端接口需登录态。

### 3.1 管理端：配置中文名并读取

1. 对某个 MCP 服务执行更新（或新建）：

```jsonc
PUT /api/admin/mcp/services/{name}
{
  "display_name": "排产决策助手",
  "description": "提供排产推演与结果查询能力",
  "transport": "http",
  "url": "http://...",
  "allowed_tools": ["run_pipeline", "query_result"],
  "tool_labels": { "run_pipeline": "启动推演", "query_result": "查询结果" },
  "revision": 1
}
```

2. 断言：
   - `GET /api/admin/mcp/services/{name}` 与列表项均返回 `display_name: "排产决策助手"`。
   - 不带 `display_name` 的旧式 PUT 后再次读取，`display_name` 保持原值（未被清空）。
   - 传 `display_name: ""` 后被清空为 `""`。
   - 传 41 字、含换行、非字符串 → 400 `VALIDATION_FAILED`。
   - 存量 `mcp-services.json` 中无 `display_name` 的条目读取正常，响应中该字段为 `""`。

### 3.2 部署物化

在管理端触发该数字人部署后，检查运行环境对应用户/数字人目录的 `MCP.json`：

- 该服务条目包含 `"display_name": "排产决策助手"` 与 `"description": "提供排产推演与结果查询能力"`。
- 管理端未配置中文名/介绍的另一服务条目**不含** `display_name` / `description` 键。

### 3.3 运行期接口

```bash
# 当前数字人 MCP 快照
curl -s http://127.0.0.1:3000/api/agents/current/mcp

# 当前数字人详情
curl -s http://127.0.0.1:3000/api/agents/{当前选中数字人名称}
```

断言：
- `mcp_servers[]` 每项包含 `name / transport / display_name / description / tool_count / tools`；快照与当前数字人详情的对应项**逐字段一致**，并含 `status`。
- `tools` 每项为 `{ name, label, description }`；`label` 非空；`tool_count` 与 `tools.length` 满足不变量（`null` 时 `tools` 为空）。
- 任一响应文本中都**不包含** `headers`、`X-MCP-Token` 值、`url`、`command`、`args`。
- 对一个**非当前**数字人请求 `GET /api/agents/{其它数字人}`：`mcp_servers[]` 不含 `status`；`display_name`/`description`/`tool_count`/`tools` 按配置返回。
- 对一个未配置 `allowed_tools` 且尚未连接的服务：`tool_count: null`、`tools: []`。
- 在服务未连接时调用 `GET /api/agents/current/mcp`，观察运行日志/桩：**不出现**对 MCP 服务的 `tools/list` 请求（查询无副作用）。

### 3.4 SSE

保持 `GET /api/agents/current/mcp/events` 连接，触发 MCP 建连落定/预热（`POST /api/agents/current/mcp/warm`）：

- 收到 `event: mcp-status` 载荷中每项含 `status` 与全部能力字段；连接成功后 `status` 变为 `connected`，若工具已发现则 `tools[i].description` 有值。

---

## 4. 界面手动验证（对应 SC）

1. **SC-001 / US1（聊天头部）**：进入 agent 前端，确认聊天头部显示 MCP 状态项；点击其中一项，弹窗立即出现（体感即时，无加载占位）；显示该服务中文名标题、中文介绍、工具数、工具卡片网格、底部三指标与页脚；版式层次与 `能力全景图.png` 一致。
   - **SC-001 量化验证**：打开浏览器 DevTools → Network，点击前清空记录，点击 MCP 状态项，断言**无新增网络请求**（同一预置数据下弹窗渲染纯内存同步完成）；用 Performance 面板或 `performance.now()` 度量从点击到弹窗内容可见 ≤100ms（并在测试记录中附注实测值；自动化侧由 `ChatPanel` 集成测试断言打开路径不触发 fetch/axios 调用）。
2. **键盘与焦点（FR-001/009、SC-004）**：Tab 聚焦某 MCP 状态项（可见焦点环）→ Enter（或 Space）打开 → 焦点在弹窗内 → Esc 关闭 → 焦点回到该状态项；再次打开后点击遮罩关闭；再打开点击关闭按钮关闭。
3. **US2（数字人弹窗入口）**：打开「数字人」弹窗 → 点击「MCP 服务」中某服务（文案仍为英文服务名）→ 打开同一能力全景弹窗；关闭后返回「数字人」弹窗且其中列表项焦点恢复；对比同一服务与聊天头部入口的中文名/介绍/工具数/工具卡片完全一致。
4. **多服务切换（FR-002）**：点击服务 A 打开，再点击服务 B（若两入口可达）后只存在一个弹窗，内容为 B 且无 A 的残留。
5. **中文名/介绍回退（SC-003）**：选一个未配置中文名/介绍的服务点击：标题与入口可读名称显示英文服务名，介绍区显示「暂无介绍」；工具卡片仍正常展示（说明缺失显示「暂无说明」）。
6. **未连接/失败**：在 MCP 服务未启动时点击（状态为「未连接」或「连接失败」）：弹窗仍打开，连接状态明确显示对应文案（圆点 + 文字），其余按配置展示，底部工具数正确。
7. **工具数为 0 / 未知**：
   - 对白名单为空且已连接发现 0 个工具的服务：指标显示 `0`，卡片区显示「暂无可用工具」。
   - 对白名单为空且未连接的服务：指标显示 `—` 与「未配置工具白名单，连接后可查看」。
8. **非当前数字人（FR-011、US2 场景 2）**：在「数字人」弹窗预览另一个数字人并点击其 MCP 服务：弹窗打开，连接状态显示「未知」。
9. **加载态/超长内容**：使用较长中文名、长介绍与多个工具（>8 个）的服务：弹窗内容区内部滚动，卡片两列/窄屏一列，标题与关闭按钮始终可达，无横向溢出。
10. **敏感信息（SC-006）**：检查弹窗全部可见文本与 DOM，不出现任何请求头、令牌、URL、命令。
11. **管理端（FR-013、US3）**：新建 MCP 服务时填写「中文名」并创建，列表卡片与详情标题显示中文名（英文名仍可对照）；在调用配置表单修改中文名并保存后回显；未填写中文名的存量服务在管理端展示与变更前一致。
12. **回归**：发送消息前的 MCP 预热/灰色等待、头部既有状态圆点与文案、工具调用与确认流程、管理端探测/工具范围弹窗均与改动前一致。

---

## 5. 快速排查

| 现象 | 排查点 |
| --- | --- |
| 弹窗标题仍是英文名 | 管理端是否保存了 `display_name`；是否重新部署了该数字人；运行环境 `MCP.json` 是否含 `display_name`。 |
| 工具卡片没有说明 | 服务是否已连接且工具清单已发现并进入缓存（先触发预热/发一轮对话后再看 SSE 更新）；说明只来自运行期缓存。 |
| `tool_count` 一直是 `—` | 该服务 `allowed_tools` 是否为空；为空时需连接成功并发现工具后才有数值。 |
| 非当前数字人状态显示「未知」 | 属预期（详情不带 `status`），非缺陷。 |
| 新前端访问旧后端出现空白 | 检查 `utils/mcp-capability` 是否对所有缺失字段做了兜底（`tools ?? []`、`tool_count ?? null` 等）。 |
| `check:contract` 失败 | 本次不应新增错误码；检查是否误加错误码或未同步错误码契约表。 |
