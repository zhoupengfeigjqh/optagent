# Implementation Plan: Agent 前端 MCP 服务能力全景弹窗

**Branch**: `037-mcp-capability-dialog` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/037-mcp-capability-dialog/spec.md`

## Summary

把 agent 前端展示 MCP 服务的两处入口（聊天头部 `McpStatusList` 状态项、「数字人」弹窗 `AgentPanel` 的 MCP 服务列表）改为可点击，打开「能力全景」弹窗（中文名 + 中文介绍 + 工具数 + 工具能力卡片网格 + 底部三格指标 + 页脚说明，版式参考仓库根 `能力全景图.png`）。

技术路径：

1. **管理端补数据缺口**：`admin-backend` 的 MCP 服务配置新增可选「中文名」`display_name`（既有 `description` 作为中文介绍），`admin-frontend` 的新建弹窗与调用配置表单补齐录入/回显/展示；部署物化时把非空 `display_name`、`description` 写入运行环境 `MCP.json`。
2. **agent-backend 统一能力投影**：`agent-instance` 宽松解析 `MCP.json` 的 `display_name`/`description`；新增纯函数能力投影模块，把「配置（白名单、工具显示名）+ 运行期缓存（`tools/list` 已发现工具）+ 连接状态」投影为统一的 `McpServerCapabilityView`，随既有 `GET /api/agents/:name`、`GET /api/agents/current/mcp`、`POST .../mcp/warm` 与 SSE `mcp-status` 下发；**不新增 RPC、不阻塞弹窗打开**。
3. **agent-frontend 单一弹窗**：`ChatPanel` 持有唯一 `activeMcpServer` 状态与 `McpCapabilityDialog` 实例；`ChatHeader → McpStatusList → McpStatusItem` 与 `AgentPanel` 只负责发出「查看能力」意图；视图模型归一在纯函数工具模块，文案/状态映射与既有头部组件共用一份常量，保证语义一致。

全程不新增第三方依赖；四侧类型与契约文档同源同改；旧配置、旧运行期 `MCP.json`、旧前端/旧后端均向后兼容。

## Technical Context

**Language/Version**: TypeScript 6（Node ≥20）；Vue 3.5 + TypeScript（两套前端）；Fastify 5（admin-backend / agent-backend）

**Primary Dependencies**: 既有依赖栈（`@modelcontextprotocol/sdk`、`yaml`、`zod`、Vue 3、Vitest 5、`@vue/test-utils`）。**不新增任何依赖**；前端弹窗复用 `agent-frontend` 既有 `BaseDialog`（原生 `<dialog>`）与 `tokens.css`，不使用第三方 UI 组件库。

**Storage**:
- 管理端：`admin-backend` 的 `platform-data/mcp-services.json` 每条记录新增可选 `display_name`（旧文档缺省归一为 `''`）；沿用既有 `PlatformStore` 原子落盘与 revision 并发控制，无新增存储引擎/迁移脚本。
- 运行环境：物化产物 `users/<用户>/agents/<数字人>/MCP.json` 的 server 条目新增可选 `display_name` 与 `description`（仅非空时写入）。
- 运行期工具清单说明：复用 `McpManager.toolListCache`（新增只读缓存窥视方法，不触发网络请求）。

**Testing**:
- 后端：Vitest。`admin-backend`：`tests/unit` + `tests/integration`（`npm test` / `npm run test:unit` / `npm run test:integration` / `npm run test:coverage`）；`agent-backend`：`tests/unit` + `tests/integration`（`npm test` / `npm run test:all` / `npm run gate`）。
- 前端：Vitest + `@vue/test-utils` + jsdom，测试与源文件同目录同命名（`<组件>.spec.ts`）：`agent-frontend` 与 `admin-frontend` 的 `npm test` / `npm run test:coverage`。
- 质量门禁：`typecheck`、`lint`、`check:lines`（≤500 行）、`check:deps`（无新增依赖）、`check:contract`（admin-backend 错误码契约，本次无新增错误码）。

**Target Platform**: 桌面/窄屏浏览器（agent 前端与 admin 前端）、Linux/容器内 Node 服务（admin-backend / agent-backend）

**Project Type**: 多服务 Web 应用（monorepo：`admin-backend`、`admin-frontend`、`agent-backend`、`agent-frontend`）

**Performance Goals**:
- 点击 MCP 服务项 → 能力全景弹窗内容可见 ≤ 100ms（全部数据随既有接口/SSE 已在前端内存，点击时零网络请求、零同步阻塞）。
- 弹窗单组件首渲染 ≤ 100ms（卡片数量为工具数级，纯 `computed` 映射）。
- SSE 快照体积受控：工具说明在投影时裁剪到 240 字符以内。

**Constraints**:
- 弹窗任何位置 MUST NOT 出现 MCP 的 `headers`（令牌）、`url`、`command`、`args` 等敏感/内部配置；投影显式白名单字段。
- 不破坏无关功能：不改动聊天发送前 MCP 预热/等待门禁、SSE 推送时机、工具白名单过滤、工具调用参数与确认策略、管理端工具探测/校验逻辑。
- 兼容性：旧 `mcp-services.json` 无 `display_name` 正常读取；旧运行期 `MCP.json` 无新字段按回退规则展示；新 `MCP.json` 被旧运行环境读取时多余键被忽略（现有解析器只读已知键）；新后端响应多出字段被旧前端忽略；新前端对缺失字段做兜底不崩溃。
- 文档全部中文。

**Scale/Scope**:
- 4 个子项目 + 2 份历史契约文档（`specs/001-digital-human-platform/contracts/admin-api.md`、`runtime-api-delta.md`）同步。
- 新增源文件：`agent-backend/src/domain/mcp-capability.ts`（纯函数能力投影，含单测）、`agent-frontend/src/utils/mcp-capability.ts`（纯函数视图模型归一，含单测）、`agent-frontend/src/components/chat/McpCapabilityDialog.vue`（弹窗，含单测）。
- 修改源文件约 20 个（详见 Project Structure）。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

依据 `.specify/memory/constitution.md`（v1.2.0）逐条核对：

| 原则 | 结论 | 说明 |
| --- | --- | --- |
| I 前端组件化与代码质量 | 通过 | 新增 `McpCapabilityDialog.vue` 为单一职责展示组件（props/emit 显式类型，无 `any`，<500 行）；状态留在 `ChatPanel`/store，子组件只发意图；派生数据用 `computed`/纯函数，渲染路径无昂贵计算；沿用 PascalCase 与 `--` BEM 命名。 |
| II 后端分层架构与代码质量 | 通过 | `admin-backend` 沿用 `routes → domain service` 既有分层，字段归一与校验落在 `domain/mcp/service-config-fields.ts` 与 `service-config.ts`，不在路由层写文件；`agent-backend` 新增 `domain/mcp-capability.ts` 纯投影模块，`routes/agents.ts` 只做装配与透传；跨模块不引用下划线私有符号；单文件 ≤500 行（`check:lines` 门禁）。 |
| III 测试强制覆盖 | 通过 | 前端每个新增/改动组件均有同目录 `*.spec.ts`；后端每个改动端点/解析路径有单测与集成测试（正常/缺省回退/异常/边界）；外部时间/网络不入新逻辑（缓存窥视不发网络），测试全部可离线确定性运行；无占位测试；核心逻辑模块覆盖率 ≥80%。 |
| IV 无障碍与交互体验 | 通过 | 可点击 MCP 项改为原生 `<button>`，支持 Tab 聚焦、Enter/Space 触发、可见焦点环；弹窗打开焦点入内、Esc/关闭按钮/遮罩关闭、关闭后焦点回到触发项；状态用「文字 + 圆点」不只靠颜色；空态/降级态可读；全程同步反馈无异步等待。 |
| V 性能标准 | 通过 | 弹窗打开零请求、数据来自既有快照（前端已有），交互反馈 ≤100ms；后端投影为纯内存 map/filter，无 N+1、无外部调用；上游缓存读取 O(n)；无破坏性操作。 |
| VI 数据一致性与接口契约 | 通过 | 管理端写入沿既有 `PlatformStore` 原子替换与 revision 乐观并发；业务失败沿用现有 `ApiError`（`{code,message,detail}`）与错误码表（本次无新错误码，`check:contract` 保持通过）；能力视图由 agent-backend 单一投影函数生成，两个入口共用同一函数；契约文档、admin 类型、agent 类型、后端响应、前端类型与测试在同一改动中同步（见 [contracts/](./contracts/)）。 |
| 技术治理与依赖管控 | 通过 | 不新增第三方库；不新增配置中心字段（无新环境变量）；跨服务契约在 `contracts/mcp-capability-api.md` 与 `contracts/ui-contract.md` 单点收口，并回写 `specs/001` 契约增量表。 |
| 开发工作流与质量门禁 | 通过 | 全部文档中文；本计划含 Constitution Check；进入实现前完成 spec→plan，后续由 `/speckit.tasks` 拆解；合并前执行四侧 typecheck + lint + 测试/覆盖率 + 构建。 |
| 存量偏差说明 | 说明 | `agent-backend` 现状为 `tests/` 平行树（与 co-located 条款有存量偏差，依宪章不追溯）；本次新增单测沿用 `agent-backend` 现状放入 `tests/unit` 与 `tests/integration`，前端新增测试遵循 co-located。 |

**Phase 1 设计后复核**：上述结论保持不变，无新增违规，无需要解释的复杂度豁免。

## Project Structure

### Documentation (this feature)

```text
specs/037-mcp-capability-dialog/
├── plan.md                        # 本文件
├── research.md                    # Phase 0 研究结论（决策 D1~D10）
├── data-model.md                  # Phase 1 数据模型与不变量
├── quickstart.md                  # Phase 1 端到端验证指南
├── contracts/
│   ├── mcp-capability-api.md      # 跨服务接口契约（admin 配置 / MCP.json / agent 接口与 SSE）
│   └── ui-contract.md             # 弹窗与入口的界面/交互契约（文案、布局、无障碍、降级）
├── checklists/
│   └── requirements.md            # 规格质量检查（已通过）
└── tasks.md                       # 由 /speckit.tasks 生成（本次不创建）
```

### Source Code (repository root)

```text
admin-backend/
├── src/domain/mcp/service-config-fields.ts     # 新增 display_name 归一/校验（trim、单行、≤40 字、控制字符拒绝）
├── src/domain/mcp/service-config.ts            # 存储结构、create/update/sanitize 支持 display_name（undefined 保留旧值）
├── src/domain/mcp/service-list.ts              # 列表/详情视图透出 display_name
├── src/domain/deploy/materialize.ts            # MCP.json 条目写出非空 display_name / description
└── tests/unit|integration/                     # 扩展：mcp 配置校验/读写/路由与物化测试（含旧文档兼容）

admin-frontend/
├── src/api/types.ts                            # McpServiceListItem/Detail/Input/Payload 增 display_name
├── src/constants/mcp.ts                        # 新增 MCP_DISPLAY_NAME_PLACEHOLDER/HINT（与「用途描述」文案区分）
├── src/components/mcp/McpCreateDialog.vue      # 新建表单增可选「中文名」输入
├── src/components/mcp/McpCallConfigForm.vue    # 调用配置表单增「中文名」输入并随保存提交
├── src/components/mcp/McpCardList.vue          # 卡片展示中文名（缺省回退英文名，原名保留副标识）
├── src/components/mcp/McpServiceDetail.vue     # 详情标题展示中文名（缺省英文名）
└── 对应 *.spec.ts                              # 扩展：新建/编辑回显与提交、列表/详情展示、旧数据缺省

agent-backend/
├── src/types.ts                                # McpServerConfig 增 displayName?/description?；McpCapability 相关类型
├── src/domain/agent-instance.ts                # 宽松解析 MCP.json 的 display_name / description（缺省/异常忽略）
├── src/domain/mcp-capability.ts                # 新增纯函数：配置 + 发现工具 + 状态 → McpServerCapabilityView
├── src/domain/agent-catalog.ts                 # 数字人详情 mcp_servers 改用能力投影（配置态，安全字段白名单）
├── src/infra/mcp/mcp-manager.ts                # 新增 cachedTools(server) 只读缓存窥视（不发网络、不超时）
├── src/infra/agent-factory.ts                  # ChatAgent 增 mcpCachedToolsOf(server)
├── src/routes/agents.ts                        # detail/current/mcp/warm/SSE 共用同一投影，透出能力视图
└── tests/unit|integration/                     # 扩展：解析兼容、投影口径/回退、详情与快照一致性、SSE、无敏感字段

agent-frontend/
├── src/api/types.ts                            # McpToolCapability / McpServerCapability / McpServerRef / McpServiceStatus
├── src/constants/mcp.ts                        # 共享状态文案 MCP_STATUS_LABEL、弹窗固定文案常量（单一来源）
├── src/utils/mcp-capability.ts                 # 新增纯函数：能力视图模型归一（显示名/介绍/工具数/状态/传输方式）
├── src/styles/tokens.css                       # 追加 4 个能力卡片强调色 token（仅新增，不改既有变量）
├── src/components/chat/McpCapabilityDialog.vue # 新增能力全景弹窗（复用 BaseDialog wide）
├── src/components/chat/McpStatusItem.vue       # 文本 → 可点击 button，发出查看意图，共享状态文案
├── src/components/chat/McpStatusList.vue       # 透传选中事件
├── src/components/chat/ChatHeader.vue          # 透传 select-mcp 事件
├── src/components/chat/AgentPanel.vue          # MCP 服务项改为可点击 button，发出查看意图
├── src/components/chat/ChatPanel.vue           # 持有 activeMcpServer 与唯一弹窗实例，串联两处入口
└── 同目录 *.spec.ts                            # 新增/扩展组件与工具模块测试

specs/001-digital-human-platform/contracts/
├── admin-api.md                                # MCP 服务配置接口增量（display_name）
└── runtime-api-delta.md                        # 追加 R25 增量：能力视图字段与兼容矩阵
```

## Phase 0 研究结论（详见 [research.md](./research.md)）

| 编号 | 结论摘要 |
| --- | --- |
| D1 | 中文名采用 `display_name` 字段：trim、单行、≤40 字、拒绝控制字符；空串 = 未配置；管理端列表/详情/输入全链路透出；更新时 `undefined` 保留旧值、`''` 清空。 |
| D2 | 中文介绍复用既有 `description`；物化只写非空 `display_name`/`description`，空值不写键；运行期解析宽松兼容（类型异常/空值忽略，不抛配置错误）。 |
| D3 | 工具说明取自 `McpManager.toolListCache` 只读窥视（不触发 `tools/list` RPC、不等待）；连接后由既有 `onStatusChange → mcpEvents → SSE` 推送更新快照。 |
| D4 | 能力视图由 agent-backend 单一纯函数投影，前端只做展示归一；`tool_count` 与 `tools` 满足不变量：非 `null` 时 `tools.length === tool_count`，`null` 时 `tools` 为空。 |
| D5 | 连接状态展示四态：`connected`→连接正常、`failed`→连接失败、`unknown`→未连接（沿用既有文案）、无快照（非当前数字人详情）→未知；仅展示层派生，不新增后端枚举。 |
| D6 | 前端状态与组件职责：`ChatPanel` 拥有唯一弹窗实例与 `activeMcpServer`；`ChatHeader`/`AgentPanel` 只发意图；`AgentPanel` 事件携带所属数字人标识，打开当前数字人服务时优先采用 `agents.mcpServers` 实时快照（避免详情快照与 SSE 状态不一致）；`McpCapabilityDialog` 纯展示；`utils/mcp-capability.ts` 归一视图模型并复用共享状态文案常量，避免两处组件文案漂移。 |
| D7 | 布局映射参考图：标题（`{显示名} 能力全景`）→ 介绍区（中文介绍 + 英文标识）→ 「MCP 能力全景」工具卡片网格（宽屏两列/窄屏单列，左侧 4px 强调条按索引轮换 4 个新增 token）→ 底部三格指标（工具数 / 连接状态 / 接入方式）→ 页脚弱化说明；复用 `BaseDialog wide` 的内部滚动与焦点管理。 |
| D8 | 管理端展示口径：新建弹窗、调用配置表单可录入/回显 `display_name`；列表卡片与详情标题有中文名时展示中文名（英文名保留为副标识），无中文名时与现状完全一致。 |
| D9 | 兼容与发布顺序：管理端与 agent-backend 先上、前端可后上；任意单侧先升级均不破坏现有功能（矩阵见 research.md §兼容性）。 |
| D10 | 测试与门禁：列明四侧新增/修改测试文件与命令；不新增错误码，`check:contract`、`check:deps`、`check:lines` 必须保持通过。 |

## Phase 1 设计产物

- [data-model.md](./data-model.md)：实体定义、字段约束、投影与回退规则、跨入口不变量、兼容矩阵、示例载荷。
- [contracts/mcp-capability-api.md](./contracts/mcp-capability-api.md)：管理端接口增量、`MCP.json` 物化/解析契约、agent 接口与 SSE 响应增量、安全字段白名单。
- [contracts/ui-contract.md](./contracts/ui-contract.md)：入口交互、弹窗分区与固定文案、指标与空/降级态、无障碍、视觉 token 约束、非目标。
- [quickstart.md](./quickstart.md)：四侧门禁命令、端到端手工验证步骤、对应 SC 的验证映射。

## Complexity Tracking

> 无宪章违规需要豁免。以下为设计取舍记录：

| 取舍 | 说明 |
| --- | --- |
| 跨 4 侧新增 `display_name` 字段 | 规格 FR-003/FR-013 要求「中文名」而现状仅有英文 `name` 与中文 `description`；由管理端作为唯一权威源维护并随既有部署链下发，避免前端硬编码映射或第二数据源。 |
| 能力投影放在 agent-backend 而非前端 | 规格 SC-002 要求两入口展示一致；由后端单一纯函数生成 `tools/tool_count/label/description`，前端只渲染，避免两处组件各算一套口径。 |
| 详情接口对当前数字人合并状态与已发现工具 | 使 `AgentPanel` 与聊天头部打开同一服务时信息完全一致（SC-002），且无需前端再做跨接口拼装；非当前数字人详情不带 `status`，前端展示「未知」。 |
| 新增 4 个能力卡片强调色 token | 参考图使用多色左条区分能力卡片；按治理要求所有颜色值集中在 `tokens.css`，新增变量不改动既有变量，避免组件内硬编码色值。 |
