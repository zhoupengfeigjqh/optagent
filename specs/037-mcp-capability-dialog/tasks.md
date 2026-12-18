# Tasks: Agent 前端 MCP 服务能力全景弹窗

**Input**: Design documents from `specs/037-mcp-capability-dialog/`

**Prerequisites**: [plan.md](./plan.md)、[spec.md](./spec.md)、[research.md](./research.md)、[data-model.md](./data-model.md)、[contracts/mcp-capability-api.md](./contracts/mcp-capability-api.md)、[contracts/ui-contract.md](./contracts/ui-contract.md)、[quickstart.md](./quickstart.md)

**Tests**: 本清单按项目宪章原则三（测试强制覆盖）与规格 SC-004/SC-005 要求包含自动化测试任务；不包含占位测试。

**Organization**: 任务按用户故事组织，每个故事可独立实现、独立验证；命名、字段与文案以 `contracts/` 与 `data-model.md` 为唯一口径。

## Format: `[ID] [P?] [Story] Description`

- **[P]**：可与本阶段其它任务并行（不同文件、无未完成依赖）
- **[Story]**：所属用户故事（US1 / US2 / US3）；Setup、Foundational、Polish 阶段不带故事标签
- 每个任务均给出精确文件路径；前端严格 co-located 测试（与源文件同目录同名 `.spec.ts`），`agent-backend` 沿用现状放在 `tests/` 平行树

## Path Conventions

- `admin-backend/`、`agent-backend/`：TypeScript + Fastify 服务
- `admin-frontend/`、`agent-frontend/`：Vue 3 + TypeScript（Vite + Vitest）
- `specs/037-mcp-capability-dialog/`：本特性设计与契约文档

---

## Phase 1: Setup（共享准备）

**Purpose**: 确认基线状态并落地全局视觉 token

- [x] T001 确认四侧基线：通读 `specs/037-mcp-capability-dialog/contracts/mcp-capability-api.md` 与 `contracts/ui-contract.md`，在 `admin-backend/package.json`、`admin-frontend/package.json`、`agent-backend/package.json`、`agent-frontend/package.json` 对应项目运行现有 typecheck/lint/test 基线并记录结果（不新增依赖）
- [x] T002 [P] 在 `agent-frontend/src/styles/tokens.css` 追加 `--color-capability-accent-1` ~ `--color-capability-accent-4` 四个变量（仅新增，不改既有变量）

---

## Phase 2: Foundational（阻塞性前置：数据链路与能力投影）

**Purpose**: 打通「管理端中文名/介绍 → 部署物化 `MCP.json` → 运行期解析 → 能力视图接口/SSE → 前端类型与视图模型」的公共数据链路；所有用户故事均依赖本阶段完成

**⚠️ CRITICAL**: 本阶段完成前，任何用户故事都不得开始界面开发

- [x] T003 [P] 在 `admin-backend/src/domain/mcp/service-config-fields.ts` 与 `admin-backend/src/domain/mcp/service-config.ts` 实现 `display_name` 归一与校验（trim、单行、≤40 字、控制字符拒绝、存量缺省 `''`、更新缺省保留 / `''` 清空），并扩展 `admin-backend/tests/unit/service-config.spec.ts` 与 `admin-backend/tests/unit/service-config-create.spec.ts` 覆盖正常/边界/非法/兼容
- [x] T004 [P] 在 `admin-backend/src/domain/mcp/service-list.ts` 的列表与详情视图透出 `display_name`，扩展 `admin-backend/tests/unit/mcp-service-list.spec.ts` 与 `admin-backend/tests/integration/mcp.spec.ts`（创建/更新/读取响应含 `display_name`）
- [x] T005 [P] 在 `admin-backend/src/domain/deploy/materialize.ts` 的 `buildMcpServerEntry` 中仅当非空时写入 `display_name` 与 `description`，扩展 `admin-backend/tests/unit/materialize-mcp-entry.spec.ts`（非空写入、空值不写键、既有键不变）
- [x] T006 [P] 在 `agent-backend/src/types.ts` 为 `McpServerConfig` 增加 `displayName?`/`description?`，在 `agent-backend/src/domain/agent-instance.ts` 的 `loadMcpServers` 宽松解析 `display_name`/`description`（缺键/空串/非字符串忽略、不抛错），扩展 `agent-backend/tests/unit/agent-instance.spec.ts`（含旧 `MCP.json` 兼容与未知新键忽略）
- [x] T007 [P] 在 `agent-backend/src/infra/mcp/mcp-manager.ts` 增加只读 `cachedTools(server)`（仅读 `toolListCache`，零请求、不抛错），在 `agent-backend/src/infra/agent-factory.ts` 的 `ChatAgent` 增加 `mcpCachedToolsOf(server)` 转发，扩展 `agent-backend/tests/unit/mcp-manager.spec.ts`（断言不触发客户端 `listTools`）
- [x] T008 新建 `agent-backend/src/domain/mcp-capability.ts` 纯函数投影模块（`toMcpCapabilityView` / `toMcpSnapshotItem`，按 data-model.md §4 实现工具骨架、label 优先级、说明 240 字裁剪、`tool_count` 口径与不变量、安全字段白名单），新建 `agent-backend/tests/unit/mcp-capability.spec.ts` 覆盖白名单非空/白名单空+缓存/白名单空+无缓存/说明裁剪/不变量/敏感字段不出现
- [x] T009 在 `agent-backend/src/domain/agent-catalog.ts`（数字人详情 `mcp_servers` 改用能力投影，安全字段白名单，详情字段 `AgentDetail.mcp_servers` 类型同步更新）与 `agent-backend/src/routes/agents.ts` 接入能力投影：`GET /api/agents/:name`（当前数字人且实例存在时合并 `status` 与缓存工具，否则配置态且不含 `status`）、`GET /api/agents/current/mcp`、`POST .../mcp/warm`、SSE `mcp-status` 统一输出；扩展 `agent-backend/tests/integration/agent-mcp-warm.spec.ts`、`agent-backend/tests/integration/agent-isolation.spec.ts`（详情响应字段）并新建 `agent-backend/tests/integration/agent-mcp-capability.spec.ts`（两入口一致、敏感字段不出现、查询不触发 `listTools`、非当前数字人无 `status`、SSE 载荷完整）
- [x] T010 [P] 更新 `agent-frontend/src/api/types.ts`（`McpToolCapability`/`McpServerCapability`/`McpServerRef`/`McpServiceStatus`）与 `agent-frontend/src/constants/mcp.ts`（共享状态文案 `MCP_STATUS_LABEL`、弹窗固定文案常量，供入口与弹窗共用）
- [x] T011 新建 `agent-frontend/src/utils/mcp-capability.ts`（`toMcpCapabilityView` 纯函数：显示名/介绍回退、四态状态文案与 tone、传输方式、工具卡片归一、`tool_count` 文案与空态文本、缺失字段兜底）并新建 `agent-frontend/src/utils/mcp-capability.spec.ts`

**Checkpoint**: 数据链路与投影约定就绪，`agent-backend` 两个入口对当前数字人输出一致的能力字段；前端纯函数可独立测试

---

## Phase 3: User Story 1 - 聊天头部点击 MCP 查看能力全景 (Priority: P1)

**Goal**: 聊天头部每个 MCP 状态项可点击/键盘触发，打开能力全景弹窗，按参考图布局展示中文名、中文介绍、工具数、工具卡片网格、底部三指标与页脚

**Independent Test**: 在聊天头部渲染含 ≥1 个 MCP 服务的状态行，点击/键盘触发任一项，断言弹窗显示正确标题/介绍/工具数/工具卡片与指标；Esc/关闭按钮/遮罩关闭后焦点回到触发项；同一时刻仅一个弹窗

- [x] T012 [P] [US1] 新建 `agent-frontend/src/components/chat/McpCapabilityDialog.vue`（复用 `BaseDialog wide`，按 ui-contract.md §2 实现标题/介绍/「MCP 能力全景」卡片网格/底部 `<dl>` 三指标/页脚与固定文案，显式焦点记录与归还）并新建 `agent-frontend/src/components/chat/McpCapabilityDialog.spec.ts`（含空态/未知态/四态状态/超长文本与内容区溢出时标题与关闭按钮仍可见可聚焦/关闭方式/焦点恢复/语义断言）
- [x] T013 [P] [US1] 将 `agent-frontend/src/components/chat/McpStatusItem.vue` 根元素改为原生 `<button type="button">`（保留圆点/英文名/状态文案，新增 `open` 事件、`aria-haspopup="dialog"`、可读 `aria-label`、hover 与 `:focus-visible` 样式，复用共享状态文案），更新 `agent-frontend/src/components/chat/McpStatusItem.spec.ts`
- [x] T014 [P] [US1] 更新 `agent-frontend/src/components/chat/McpStatusList.vue` 透传 `select(server)` 完整对象事件，更新 `agent-frontend/src/components/chat/McpStatusList.spec.ts`
- [x] T015 [P] [US1] 更新 `agent-frontend/src/components/chat/ChatHeader.vue` 透传 `select-mcp` 事件，更新 `agent-frontend/src/components/chat/ChatHeader.spec.ts`
- [x] T016 [US1] 更新 `agent-frontend/src/components/chat/ChatPanel.vue` 持有 `activeMcpServer` 与唯一 `McpCapabilityDialog` 实例，连接 `ChatHeader` 的 `select-mcp`；补充/更新 `agent-frontend/src/components/chat/ChatPanel.spec.ts`（至少覆盖打开、切换不叠加、关闭，以及打开路径零网络请求断言：fetch/axios mock 调用计数为 0，支撑 SC-001）

**Checkpoint**: 聊天头部入口 + 弹窗完整可用（MVP 范围）

---

## Phase 4: User Story 2 - 从「数字人」弹窗的 MCP 列表查看能力全景 (Priority: P2)

**Goal**: 「数字人」弹窗的 MCP 服务列表项同样可点击，打开同一个能力全景弹窗；当前数字人的服务以实时快照为准，非当前数字人连接状态显示「未知」

**Independent Test**: 在「数字人」弹窗点击当前数字人的 MCP 服务，弹窗内容与聊天头部一致（实时快照为准）；预览非当前数字人点击其 MCP 服务，弹窗打开且连接状态为「未知」；关闭后「数字人」弹窗仍保持打开且焦点归还

- [x] T017 [P] [US2] 在 `agent-frontend/src/utils/mcp-capability.ts` 追加 `resolveDialogServer(agentName, server, currentAgentName, mcpServers)` 纯函数（当前数字人优先实时快照、否则用详情服务；口径见 data-model.md §5.1），并在 `agent-frontend/src/utils/mcp-capability.spec.ts` 补用例
- [x] T018 [P] [US2] 更新 `agent-frontend/src/components/chat/AgentPanel.vue`：「MCP 服务」列表项改为 `<button type="button">`（展示文案仍为英文服务名，新增 `aria-haspopup="dialog"`、可读 `aria-label`、`open-mcp-capability(agentName, server)` 事件），更新 `agent-frontend/src/components/chat/AgentPanel.spec.ts`
- [x] T019 [US2] 更新 `agent-frontend/src/components/chat/ChatPanel.vue` 接收 `AgentPanel` 的 `open-mcp-capability` 事件并调用 `resolveDialogServer` 设置 `activeMcpServer`；新建 `agent-frontend/src/components/chat/ChatPanel.mcpCapability.spec.ts`（两入口一致、非当前数字人显示「未知」、弹窗嵌套与焦点归还、SSE 快照更新后弹窗内容更新）

**Checkpoint**: 两处入口均可打开同一弹窗且信息一致

---

## Phase 5: User Story 3 - 管理端维护 MCP 服务中文名 (Priority: P3)

**Goal**: 管理员可在管理端新建与编辑 MCP 服务中文名（`display_name`），列表/详情可见；未填写时展示与现状一致

**Independent Test**: 新建或编辑 MCP 服务填写中文名并保存，列表卡片与详情标题展示中文名且编辑表单回显；留存旧数据（无中文名）在表单为空串、列表/详情渲染与改造前一致

- [x] T020 [P] [US3] 更新 `admin-frontend/src/api/types.ts`（`McpServiceListItem`/`McpServiceDetail` 增 `display_name`，`McpServiceBasics` 增可选 `display_name`）与 `admin-frontend/src/constants/mcp.ts`（新增 `MCP_DISPLAY_NAME_PLACEHOLDER` / `MCP_DISPLAY_NAME_HINT`）
- [x] T021 [P] [US3] 更新 `admin-frontend/src/components/mcp/McpCreateDialog.vue` 增加可选「中文名」输入并在创建提交中带 `display_name`，更新 `admin-frontend/src/components/mcp/McpCreateDialog.spec.ts`
- [x] T022 [P] [US3] 更新 `admin-frontend/src/components/mcp/McpCallConfigForm.vue` 增加「中文名」输入、回显（旧数据缺省空串）并随保存提交，更新 `admin-frontend/src/components/mcp/McpCallConfigForm.spec.ts`（含 headers 变体不回归）
- [x] T023 [P] [US3] 更新 `admin-frontend/src/components/mcp/McpCardList.vue`：有中文名时主标题展示中文名、英文服务名保留副标识；无中文名渲染与现状一致，更新 `admin-frontend/src/components/mcp/McpCardList.spec.ts`
- [x] T024 [P] [US3] 更新 `admin-frontend/src/components/mcp/McpServiceDetail.vue`：详情标题有中文名时展示中文名（英文名保留副标识），无中文名与现状一致，更新 `admin-frontend/src/components/mcp/McpServiceDetail.spec.ts`

**Checkpoint**: 管理端可维护并展示中文名，历史数据零回归

---

## Phase 6: Polish（契约回写、跨端验证与质量门禁）

**Purpose**: 契约文档同源同步、端到端自查与四侧门禁收口

- [x] T025 [P] 更新既有契约文档：`specs/001-digital-human-platform/contracts/admin-api.md`（MCP 服务配置新增 `display_name` 字段与校验/更新语义）与 `specs/001-digital-human-platform/contracts/runtime-api-delta.md`（追加 R25 能力视图增量与兼容矩阵，更新 `GET /api/agents/:name`、`GET /api/agents/current/mcp` 示例）
- [x] T026 [P] 按 `specs/037-mcp-capability-dialog/quickstart.md` §3~§4 做跨端与安全核对：响应/SSE 不含 `headers/url/command/args`、固定文案逐字一致、旧配置/旧 `MCP.json`/旧前端兼容路径均有测试支撑；按 quickstart §4 步骤 1 完成 SC-001 验证（浏览器 Network 无新增请求、Performance/`performance.now()` 实测点击到弹窗内容可见 ≤100ms 并记录实测值）；发现缺口时补充到对应测试文件（`agent-backend/tests/integration/agent-mcp-capability.spec.ts`、`agent-frontend/src/components/chat/ChatPanel.mcpCapability.spec.ts` 等）
- [x] T027 运行四侧完整门禁并修复到全绿：`admin-backend/package.json`（typecheck、lint、check:lines、check:deps、check:contract、test:unit、test:integration、build）、`admin-frontend/package.json`（typecheck、lint、check:lines、check:deps、test、build）、`agent-backend/package.json`（gate + test:integration）、`agent-frontend/package.json`（typecheck、lint、test、build）
- [x] T028 核对新增核心模块覆盖率 ≥80% 并补齐缺口用例：`agent-backend/src/domain/mcp-capability.ts`（`agent-backend/tests/unit/mcp-capability.spec.ts`）、`agent-frontend/src/utils/mcp-capability.ts`、`agent-frontend/src/components/chat/McpCapabilityDialog.vue` 对应同目录 `.spec.ts`；同时确认各改动文件 ≤500 行

---

## Dependencies & Story Completion Order

```text
Phase 1 (Setup: T001-T002)
    │
    ▼
Phase 2 (Foundational: T003-T011)  ← 阻塞所有用户故事
    ├──────────────┬─────────────────────────┐
    ▼              ▼                         ▼
US1 (T012-T016)  US2 (T017-T019, 依赖 T012/T016 完成后接入)  US3 (T020-T024)
    │              │                         │
    └──────────────┴─────────────────────────┘
                   ▼
Phase 6 (Polish: T025-T028)
```

- 关键依赖：
  - T007 独立于 T006；T008 依赖 T006（`McpServerConfig` 新字段类型）；T009 依赖 T006 + T007 + T008（并覆盖 `agent-catalog.ts`、`routes/agents.ts` 与对应测试）
  - T011 依赖 T010（前端类型与常量）
  - T012 依赖 T002 + T010 + T011；T013-T015 依赖 T010；T016 依赖 T012-T015
  - T017 依赖 T011；T018 依赖 T010；T019 依赖 T016 + T017 + T018
  - T021-T024 依赖 T020（类型与文案常量）
  - T025-T028 依赖全部实现任务
- 可并行组：后端四侧文件互不重叠（T003/T004/T005/T006/T007 可并行）；US1 组件任务 T012/T013/T014/T015 可并行；US3 任务 T021/T022/T023/T024 在 T020 完成后可并行。

## Parallel Example: User Story 1

```text
# 完成 Phase 2 后并行：
Task: T012 新建 McpCapabilityDialog.vue + McpCapabilityDialog.spec.ts
Task: T013 改造 McpStatusItem.vue + 更新 McpStatusItem.spec.ts
Task: T014 更新 McpStatusList.vue + 更新 McpStatusList.spec.ts
Task: T015 更新 ChatHeader.vue + 更新 ChatHeader.spec.ts
# 以上完成后再做：
Task: T016 更新 ChatPanel.vue 串联入口与唯一弹窗 + 测试
```

## Parallel Example: User Story 2

```text
Task: T017 utils/mcp-capability.ts 新增 resolveDialogServer + 补测试
Task: T018 AgentPanel.vue MCP 项可点击 + 更新 AgentPanel.spec.ts
# 两者完成后：
Task: T019 ChatPanel.vue 接入 AgentPanel 事件 + 新建 ChatPanel.mcpCapability.spec.ts
```

## Parallel Example: User Story 3

```text
# T020 完成（类型与常量）后并行：
Task: T021 McpCreateDialog.vue + spec
Task: T022 McpCallConfigForm.vue + spec
Task: T023 McpCardList.vue + spec
Task: T024 McpServiceDetail.vue + spec
```

## Implementation Strategy

### MVP First（Setup + Foundational + User Story 1）

1. 完成 Phase 1 Setup（T001-T002）
2. 完成 Phase 2 Foundational（T003-T011）——数据链路与投影打通并测试锁定
3. 完成 Phase 3 US1（T012-T016）
4. **STOP and VALIDATE**：按 `quickstart.md` §3~§4 验证聊天头部入口与弹窗（含回退/空态/未连接降级/敏感字段排查）
5. 可作为可演示增量交付

### Incremental Delivery

1. Foundation + US1 → 核心能力（聊天头部查看能力全景）可演示
2. 增加 US2 → 「数字人」弹窗入口对齐（当前快照优先、非当前显示「未知」）
3. 增加 US3 → 管理端中文名维护与展示闭环
4. Phase 6 契约回写 + 四侧门禁 + 覆盖率核对，确保无回归、无新增依赖

## Notes

- [P] 任务 = 不同文件、无未完成依赖，可并行执行
- [Story] 标签对应 `spec.md` 用户故事，便于追溯
- 每个用户故事完成门槛：对应自动化测试通过且不影响既有测试
- 所有文案与字段名以 `contracts/ui-contract.md`、`contracts/mcp-capability-api.md`、`data-model.md` 为准，禁止在组件内另造同义文案或重算 `tool_count`
- 修改任何前后端接口字段时同步契约文档与类型定义（宪章原则七）；不新增第三方依赖、不新增错误码
