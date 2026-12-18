# Phase 0 研究结论：Agent 前端 MCP 服务能力全景弹窗

**Feature**: `037-mcp-capability-dialog` | **Date**: 2026-12-18

本文件记录规格澄清与设计取舍。全部结论均基于仓库现状代码核实（绝对路径见各条），无未决事项。

---

## D1. 中文名字段：`display_name`（管理端为唯一权威源）

**现状核实**
- `admin-backend/src/domain/mcp/service-config.ts` 的 `McpServiceConfig` 只有英文 `name` 与中文介绍 `description`，没有中文名字段；`admin-backend/.platform-data/mcp-services.json` 存量记录同样只有 `name` + `description`。
- 既有工具显示名 `tool_labels` 的校验口径：`admin-backend/src/domain/mcp/service-config-fields.ts`（单行、拒绝控制字符、≤40 字）。

**决策**
- 在管理端 MCP 服务配置新增可选字段 **`display_name`**（中文名），与 `name`、`description` 同级，持久化于 `mcp-services.json`。
- 归一与校验规则（新建、更新、读取存量三处统一）：
  - `undefined` / 缺失（读取）→ `''`（未配置）。
  - 创建时缺省或空串 → `''`。
  - 更新时 `undefined` → **保留原值**（与 `tool_labels` 的 fallback 语义一致，避免旧客户端编辑调用配置时把中文名清空）；**显式 `''` → 清空**。
  - 非字符串 / 含换行或控制字符 / trim 后超过 40 个字符（按码点计）→ 400 `VALIDATION_FAILED`，中文报错（`display_name 须为单行文本，不超过 40 字` 口径）。
  - 存储值统一 trim。
- 列表、详情、新建、保存响应一律输出 `display_name: string`（未配置为 `''`，字段恒在，便于前端统一类型）。

**备选与放弃原因**
- 复用 `description` 当标题：规格明确要求「中文名 + 中文介绍」两个信息，复用会丢失介绍。
- 由前端维护英文名 → 中文名映射表：产生第二数据源，与「平台是 MCP 配置唯一权威源」冲突，新增服务需改前端代码。
- 放在 `agent-backend` 侧配置：同样形成第二数据源，且脱离管理端部署链路。

---

## D2. 中文介绍复用 `description`；物化与运行期解析保持宽松兼容

**现状核实**
- `description` 已在管理端配置、管理端接口中出现，但从未写入运行环境 `MCP.json`（`admin-backend/src/domain/deploy/materialize.ts` 的 `buildMcpServerEntry` 未写 `description`）。
- `agent-backend/src/domain/agent-instance.ts` 的 `loadMcpServers` 采用严格校验风格（未知键忽略，已知键类型错会抛 `AgentConfigError`）。

**决策**
- **物化**：`buildMcpServerEntry` 在 `display_name` 非空时写入 `display_name`，`description` 非空时写入 `description`；**空串不写键**（存量未配置服务/无描述服务的物化产物字节不变）。
- **运行期解析**：`McpServerConfig` 增加 `displayName?: string`、`description?: string`；`loadMcpServers` 对二者采取**宽松归一**——仅当值为字符串且 trim 后非空时赋值，否则视为未配置（不抛错）。理由：二者是展示元数据，不能因手改配置里一个脏值导致整个数字人不可用（配置可用性优先）；同时旧 `MCP.json` 缺键天然兼容。
- 物化写入的新键被旧版 `agent-backend` 读取时：现有 `loadMcpServers` 只读取已知键、不校验未知键，故忽略且不报错（向后兼容成立，需在计划测试中补一条「新 `MCP.json` 含未知键仍可加载」的守护用例，若现有测试已覆盖则复用）。

---

## D3. 运行期工具说明来源：只读缓存窥视，零新增 RPC

**现状核实**
- `agent-backend/src/infra/mcp/mcp-manager.ts` 已有实例级 `toolListCache: Map<string, McpToolInfo[]>`（032 引入），`McpToolInfo` 含 `name / title? / description? / inputSchema?`；`listTools` 带网络请求与超时/降级副作用，**不适合页面查询路径直接调用**。
- `ChatAgent`（`agent-backend/src/infra/agent-factory.ts`）目前向路由暴露 `mcpStatusOf`、`mcpReady`，未暴露工具清单缓存。
- 工具显示名优先级已在 `mcp-tool-adapter.ts` 确定：`tool_labels[name] → Tool.title → server: tool`。

**决策**
- `McpManager` 新增只读方法 `cachedTools(server: string): McpToolInfo[] | undefined`：只读 `toolListCache`，不发任何请求、不写状态、不抛错。
- `ChatAgent` 增加 `mcpCachedToolsOf(server: string): McpToolInfo[] | undefined` 转发缓存（测试桩可缺省 → 视为无缓存）。
- 连接成功/工具发现完成后，既有 `onStatusChange → mcpEvents.emitChanged → SSE mcp-status` 会推送新快照（期间实现注意：现有 `adoptClient` 已触发状态变更；`listTools` 缓存写入后是否需要一次补推见实现注意事项，若现有推送时机不足以覆盖首次发现，可在 `listTools` 成功且首缓存时派生状态推送，但不得改变既有事件语义与频率上限；实现阶段以测试锁定「连接后 SSE 最终携带工具说明」）。
- 说明文本裁剪：投影时 `description.trim()` 后超过 **240 字符**截断并追加 `…`，限制 SSE/接口载荷；不修改源配置。
- 绝不在查询路径调用 `listTools()`（会带 `listTimeoutMs` 超时并可能触发降级），守护测试：`GET /api/agents/current/mcp` 在无缓存时不得发起客户端 `listTools`。

**备选与放弃原因**
- 弹窗打开时新增接口实时拉取 `tools/list`：引入等待/超时/失败态，违反 FR-010（立即打开）且耦合会话实例生命周期。
- 在管理端探测结果里取工具说明：那是管理端缓存，可能过期且与运行环境实际发现不一致，且要求每次部署后再写回。

---

## D4. 能力视图单一投影函数与工具数口径

**决策**
- 新增纯函数模块 `agent-backend/src/domain/mcp-capability.ts`，对外导出（不依赖 IO/路由/实例）：
  - `toMcpCapabilityView(config: McpServerConfig, discovered?: McpToolInfo[]): McpServerCapabilityView`
  - `toMcpSnapshotItem(config, status, discovered?): McpServiceSnapshotItem`
- 字段与规则（写入契约）：
  - `display_name` = `config.displayName ?? ''`
  - `description` = `config.description ?? ''`
  - 工具清单来源：
    - `allowedTools` 非空（去重、保序）→ 以白名单为骨架；每个工具 `label` 取 `toolLabels[name] → discovered.title → name`（各自 trim 后判空），`description` 取 `discovered[name].description`（trim + 240 字裁剪，缺失为 `''`）。
    - `allowedTools` 为空/未配置 → 若 `discovered` 有值（数组，含空数组）则全部展示（同样解析 label/description，label 优先级 `toolLabels` 仍可用）；若 `discovered === undefined` → `tools: []`，`tool_count: null`。
  - `tool_count`：
    - 白名单非空 → 去重后白名单长度（`tools.length` 相等）。
    - 白名单为空且 `discovered` 有值 → `discovered` 去重后长度（可能为 0）。
    - 否则 → `null`（未知）。
  - **不变量**：`tool_count === null ? tools.length === 0 : tools.length === tool_count`（前后端测试均断言）。
  - **安全白名单**：视图对象只显式构造 `name / transport / display_name / description / tool_count / tools(+status)`，绝不展开 `McpServerConfig`，杜绝 `headers`、`url`、`command`、`args` 泄漏。
- 消费方：
  - `agent-catalog.ts` 的数字人详情 `mcp_servers` 使用 `toMcpCapabilityView(config)`（配置态，无 `status`、无发现说明）。
  - `routes/agents.ts`：
    - 快照（`GET /api/agents/current/mcp`、`POST .../warm`、SSE）中使用 `toMcpSnapshotItem(config, status, instance?.mcpCachedToolsOf(name))`。
    - `GET /api/agents/:name`：先由 catalog 生成配置态视图；若 `name` 等于当前选中数字人且池中存在实例，则用同一投影 + 实例状态/缓存**整体替换** `mcp_servers`（保证当前数字人两个入口逐字段一致，SC-002）；否则保持配置态且不含 `status`。
- 详情接口必须继续从安全视图输出，不得为了合并而把原始配置序列化出去（实现时由路由显式重组响应对象）。

**备选与放弃原因**
- 前端自行从 `allowed_tools` + `tool_labels` 推导：两处入口（头部快照与详情）需要前端合并两套来源，易出现口径漂移；且无法拿到运行期工具说明。
- 对详情接口也给所有候选数字人合并运行期状态：候选数字人通常无实例，拿不到状态且易误报；无收益。

---

## D5. 连接状态展示语义：三态数据 + 一个展示态

- 数据仍只有 `McpConnectionStatus = 'connected' | 'failed' | 'unknown'`（002 FR-019 契约），**不新增后端枚举**。
- 展示映射（集中到 `agent-frontend/src/constants/mcp.ts`，头部 `McpStatusItem` 与弹窗共用）：
  - `connected` → `连接正常`（成功色）
  - `failed` → `连接失败`（失败色）
  - `unknown` → `未连接`（沿用头部既有文案，pending 色；语义为「尚无连接结果」，不渲染为故障）
  - 详情无 `status`（非当前数字人预览）→ 展示层派生 `no-snapshot` → `未知`（muted 色）
- 展示模型（`agent-frontend/src/utils/mcp-capability.ts`）输出 `statusLabel`、`statusTone: 'success' | 'error' | 'pending' | 'muted'`、`statusKnown`。

---

## D6. 前端状态归属、组件拆分与文案单点

**组件职责**
- `ChatPanel.vue`：新增 `activeMcpServer = ref<McpServerRef | null>(null)`；渲染**唯一** `McpCapabilityDialog`（`:server="activeMcpServer"`，`:open="activeMcpServer !== null"`）；接收来自 `ChatHeader` 的 `select-mcp` 与来自 `AgentPanel` 的 `open-mcp-capability(agentName, server)` 事件并赋值（替换即切换内容，天然不叠加弹窗）。其中 `AgentPanel` 事件携带所属数字人名称：打开时调用纯函数 `resolveDialogServer(agentName, server, currentAgentName, mcpServers)`——若 `agentName === currentAgentName` 且 `mcpServers` 中存在同名项，则采用实时快照（SSE 推送的最新 `status/tools`），否则采用详情中的 `server`。原因：`useAgents.applyMcpSnapshot` 只更新 `mcpServers`，不改写 `currentAgent` 详情，若不统一以实时快照为准，同一当前服务从「数字人」弹窗与聊天头部打开后 SSE 更新出的状态可能不一致（SC-002）。`ChatPanel` 现有 `AgentPanel` 挂载点透传新事件。
- `McpStatusItem.vue`：根元素由 `<span>` 改为 `<button type="button">`（保留圆点 + 英文名 + 状态文案的内部结构），新增 `emit('open')`、`aria-haspopup="dialog"`、`:aria-label="'查看 ' + displayName + ' 的能力全景'"`；props 兼容新增可选 `displayName`（未传时用 `name` 兜底，兼容既有测试）。hover/focus 样式使用既有 token 与 `:focus-visible` 焦点环。
- `McpStatusList.vue`：透传每项点击事件 `select(server)`（携带完整 `McpServiceStatus`，不丢能力字段）。
- `ChatHeader.vue`：新增 `emit('select-mcp', server)` 并转发。
- `AgentPanel.vue`：「MCP 服务」列表中每个服务项由纯文本改为 `<button type="button" class="agent-panel__mcp-item">`（文案仍为 `server.name`，不改展示文案），带 `aria-haspopup="dialog"` 与可读 `aria-label`，点击 `emit('open-mcp-capability', server)`。注意该按钮位于 `BaseDialog` 内容区内，打开第二层弹窗使用原生 `<dialog>` 嵌套/层级：`BaseDialog` 的 `showModal` 顶层层叠会置顶第二层，关闭后恢复；需在集成测试验证 `AgentPanel` 内打开且关闭后 `AgentPanel` 仍保持打开状态。
- `McpCapabilityDialog.vue`（新）：纯展示组件，props `{ open: boolean; server: McpServerRef | null }`，`emit('close')`；内部使用 `viewModel = computed(() => toMcpCapabilityView(server))`；基于 `BaseDialog`（`wide`），`title = '{显示名} 能力全景'`。
- `utils/mcp-capability.ts`（新）：`toMcpCapabilityView(server)` 纯函数输出：`displayName / name / intro / transportLabel / statusLabel / statusTone / toolCountText / toolCountHint / tools[{key,label,description,code}] / gridEmptyHint`；空值与兜底全部在此单点实现，组件模板不写业务判断。

**焦点管理**
- `McpCapabilityDialog` 在 `open` 变为 `true` 时记录 `document.activeElement`，`BaseDialog` `showModal` 接管初始焦点（jsdom 降级下显式 `dialogEl.focus?.()` 或聚焦关闭按钮）；关闭时若记录元素仍在文档中则 `focus()` 回去（满足 FR-009；不依赖实现差异的浏览器原生行为）。

---

## D7. 布局映射与视觉 token

参考 `能力全景图.png` 的版式层次：
1. **标题区**：`BaseDialog` 标题 = `{显示名} 能力全景`（显示名 = `display_name` 或回退 `name`）。
2. **介绍区**：中文介绍段落（`description`，空则「暂无介绍」）；下方弱化行展示英文服务名（mono）。
3. **分区标题**：「MCP 能力全景」（`<h3>`）。
4. **能力卡片网格**：`<ul aria-label="工具能力清单">`；CSS `grid-template-columns: repeat(auto-fill, minmax(280px, 1fr))`（宽屏 2 列、窄屏 1 列）。每卡：左侧 4px 强调条（按 index % 4 轮换 4 个新 token）、工具中文名（`<h4>`）、工具说明（空则「暂无说明」，最多 3 行省略）、工具原始名胶囊（mono，`<code>`）。
5. **底部指标区**：三张等宽卡片（`<dl>` 结构，`<dt>` 标题 + `<dd>` 主值）：
   - 工具数：主值 `tool_count` 数字，`null` 时为 `—`；`null` 时附提示「未配置工具白名单，连接后可查看」。
   - 连接状态：主值状态文字（四态文案）+ 状态圆点；颜色仅作辅助，文字恒在。
   - 接入方式：`http` → `HTTP`，`stdio` → `stdio`。
6. **页脚说明**：内容区末尾居中弱化文字「仅展示该服务已配置的工具能力」。

**新增 token**（`agent-frontend/src/styles/tokens.css`，仅追加）：`--color-capability-accent-1..4`（蓝/紫/琥珀/青四色，取值与现有主色体系协调）；其余全部复用既有 `--color-* / --space-* / --radius-* / --font-size-*` 与 `BaseDialog` 的 `max-height: 80vh` 内部滚动。动效仅用现有 `--motion-*` 或不做动效（`prefers-reduced-motion` 天然降级）。

---

## D8. 管理端界面增量

- `admin-frontend/src/constants/mcp.ts` 新增占位/提示常量（与既有「用途描述」区分）：
  - `MCP_DISPLAY_NAME_PLACEHOLDER = '如：排产决策助手'`
  - `MCP_DISPLAY_NAME_HINT = '展示在 Agent 能力全景弹窗的中文名；留空时显示服务名称'`
- `McpCreateDialog.vue`：「服务名称」之后、「用途描述」之前插入可选输入 `#mcp-create-display-name`（`data-test="display-name"`），提交 `createService` 时带 `display_name`。
- `McpCallConfigForm.vue`：`description` 字段附近插入 `#mcp-display-name` 输入，`loadFrom` 回显 `service.display_name ?? ''`，保存 payload 带 `display_name`。
- 展示：
  - `McpCardList.vue`：有 `display_name` 时主标题显示中文名、副行保留英文服务名；无中文名时渲染结果与现状一致（现有测试断言不变式）。
  - `McpServiceDetail.vue`：详情标题有中文名时显示「中文名」并在旁以 mono 小字展示英文名；无中文名与现状一致。
- 工具范围弹窗等其它组件不涉及本次字段，不改动。

---

## D9. 兼容性与发布顺序

| 组合 | 行为 |
| --- | --- |
| 新 admin-backend + 旧 `mcp-services.json` | `sanitize` 补 `display_name: ''`，读取不报错，响应多字段被旧前端忽略。 |
| 旧 admin-frontend + 新 admin-backend | 旧前端不提交 `display_name` → 更新保持旧值不被清空（D1 的 undefined 语义保障）。 |
| 新 `MCP.json` + 旧 agent-backend | 新键为未知键被现有 `loadMcpServers` 忽略，不报错；功能零变化。 |
| 旧 `MCP.json` + 新 agent-backend | `displayName/description` 缺省 undefined → 展示回退规则生效（英文名 /「暂无介绍」）。 |
| 新 agent-backend + 旧 agent-frontend | 响应新增可选字段被忽略；既有 `{name, transport, status}` 语义不变。 |
| 新 agent-frontend + 旧 agent-backend | 前端视图模型对缺失字段全部兜底（`display_name ?? ''`、`description ?? ''`、`tools ?? []`、`tool_count ?? null`、无 `status` → 未知），不崩溃。 |

推荐发布顺序：管理端（backend + frontend）→ 执行一次数字人部署使 `MCP.json` 携带新字段 → `agent-backend` → `agent-frontend`。任意单侧先行均不破坏既有功能。

---

## D10. 测试策略与门禁

**admin-backend**（Vitest，`tests/unit` / `tests/integration`）
- 配置归一/校验：`display_name` 缺省、trim、40 字边界、控制字符拒绝、非字符串拒绝、更新 `undefined` 保留 / `''` 清空、存量 `sanitize` 补空串。
- 列表/详情/新建/更新响应包含 `display_name`；旧文档读取兼容。
- 物化：非空 `display_name`/`description` 写入；空值不写键；既有物化快照不变式不受影响。

**agent-backend**（Vitest，`tests/unit` / `tests/integration`）
- `agent-instance`：解析 `display_name`/`description`；缺失/空串/非字符串忽略；含未知新键的旧解析兼容守护。
- `mcp-capability` 纯函数：白名单非空（保序/去重/缺说明/命中 label 优先级）、白名单空 + 缓存有值（含空数组 → 0）、白名单空 + 无缓存（`null` + 空 tools）、说明 240 字裁剪、**不变量**、敏感字段不出现。
- `McpManager.cachedTools`：只读缓存不发请求（mock client 计数为 0）。
- 路由：`GET /api/agents/:name`（当前 vs 非当前数字人）、`GET /api/agents/current/mcp`、`POST .../warm`、SSE `mcp-status` 字段完整；当前数字人两接口能力字段一致；响应 JSON 不含 `headers/url/command/args`；查询路径不触发 `listTools`。

**agent-frontend**（Vitest + `@vue/test-utils`，co-located）
- 新增 `src/utils/mcp-capability.spec.ts`：回退（显示名/介绍/说明/工具数 null/0）、四态状态文案与 tone、传输方式、不变量消费。
- 新增 `src/components/chat/McpCapabilityDialog.spec.ts`：标题/介绍/分区/卡片网格/指标三格/页脚；数字模板渲染；空态与未知态；超长文本不报错；Esc/关闭按钮/遮罩 emit close；焦点恢复；`aria-labelledby`/列表语义。
- 更新 `McpStatusItem`（如有单测）/`McpStatusList.spec.ts`/`ChatHeader.spec.ts`：button 语义、点击与 Enter/Space 触发、`aria-label`、事件透传完整对象、既有渲染断言保持。
- 更新 `AgentPanel.spec.ts`：MCP 服务项可点击并发出 `open-mcp-capability`，列表展示文案不变。
- 更新/扩展 `ChatPanel` 相关集成（可用 stub 子组件或挂载真实 `ChatPanel` 现有测试模式）：两入口打开同一弹窗实例、切换不叠加、关闭后焦点回到触发项。

**admin-frontend**（Vitest + `@vue/test-utils`，co-located）
- 更新 `McpCreateDialog.spec.ts`：中文名输入存在、回显、提交 payload 含 `display_name`、留空合法。
- 更新 `McpCallConfigForm.spec.ts`：回显/修改/提交；旧 `service` 无 `display_name` 时为空串。
- 更新 `McpCardList.spec.ts` / `McpServiceDetail.spec.ts`：有/无中文名两种渲染。

**契约与文档**
- 更新 `specs/001-digital-human-platform/contracts/admin-api.md`（MCP 服务配置字段）与 `runtime-api-delta.md`（追加 R25：能力视图 + 兼容矩阵）。
- 本次无新增错误码 → `admin-backend npm run check:contract` 应保持通过。

**门禁命令**
- `admin-backend`: `npm run typecheck && npm run lint && npm run check:lines && npm run check:deps && npm test && npm run build`
- `admin-frontend`: `npm run typecheck && npm run lint && npm run check:lines && npm run check:deps && npm test && npm run build`
- `agent-backend`: `npm run gate`（等价 typecheck + lint + test:coverage + build；另跑 `npm run test:all` 覆盖集成）
- `agent-frontend`: `npm run typecheck && npm run lint && npm test && npm run build`
