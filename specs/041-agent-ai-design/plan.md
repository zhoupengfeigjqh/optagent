# Implementation Plan: 数字人 AI 生成（提示词 → 模板化草稿 → 设计器）

**Branch**: `041-agent-ai-design` | **Date**: 2026-12-24 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/041-agent-ai-design/spec.md`

## Summary

按现有前后端技术栈实现"只给需求描述即可生成完整数字人草稿"的链路，仅涉及管理平台两侧，无新增第三方依赖、不改运行侧：

1. `admin-backend`（Fastify 5 + TypeScript ESM + PlatformStore）：
   - 新增 `POST /api/admin/agents/ai-draft`（SSE：`step` / `soul_delta` / `draft` / `error`），开流前参数校验 + 鉴权、开流后流程编排与取消/超时；
   - 新增 `domain/agent-ai/`：请求校验、提示词构造（目录白名单注入 + 用户文本按数据块）、模型输出解析、草稿构建（三层分工：内容由模型生成、引用从目录白名单过滤、参数由规则推导与兜底）、开关归一与超长裁剪、保存同源整份校验（复用 `validateAgentInput` / `normalizeSoulDesign` / `normalizeScenario`）；
   - 新增 `infra/agent-ai-client.ts`（OpenAI 兼容 `/chat/completions`，`fetch` + `AbortSignal` + 有界超时，配置 `AGENT_AI_LLM_*` 与 `KB_LLM_*` 分离）；
   - 新增 3 个错误码（`ADM_AGENT_AI_UNAVAILABLE` 503 / `ADM_AGENT_AI_TIMEOUT` 504 / `ADM_AGENT_AI_INVALID_OUTPUT` 502）并完成四处同步；
   - 生成端点无副作用（不落库、不创建数字人与编码）。
2. `admin-frontend`（Vue 3 + TypeScript + Vite，零第三方运行时库）：
   - `CreateAgentDialog` 增加「AI 生成」（默认）与「手动创建」双模式页签及阶段切换；AI 侧拆为 `AiDesignForm` / `AiDesignProgress` / `AiDesignResult` 三个子组件（保证单文件 ≤500 行）+ `useAgentAiDraft` 状态机（含目录三态、取消、重试、错误映射）；
   - 新增 `api/agent-ai.ts`（`fetch` + `ReadableStream` 流式消费）与 `utils/sse.ts`（手写 SSE 行解析）；
   - 采用草稿后经 `CreateAgentDialog` 的 `confirm` 扩展载荷 `prefill?: AgentDesignDraft` → `AgentArea.pendingNew` → `AgentDesigner.initial`，调用 `useAgentDesign.resetToDraft`（新增，深拷贝/新建态）并显示 AI 预填提示条；保存仍走现有 `POST /api/admin/agents`；
   - 手动创建/复制路径保持原样。
3. 文档与契约：`spec.md`（已写，本轮固化待定项）、`research.md`（R1~R14）、`data-model.md`、`contracts/admin-agent-ai-draft.md`、`quickstart.md`、`tasks.md`。实现阶段按 tasks.md 顺序逐条推进并在本地跑通两侧门禁。

## Technical Context

**Language/Version**:
- `admin-frontend`：Vue `^3.5.42`、TypeScript `^6.0.3`、Vite `^8.2.2`、Vitest `^5.0.0`（jsdom，`globals: true`）
- `admin-backend`：Node `>=20`、TypeScript `^6.0.3`、Fastify `^5.12.3`、Vitest `^5.0.0`、pino、zod（均既有）

**Primary Dependencies**: 仅使用既有依赖，不新增任何运行时/开发依赖；不引入模型 SDK、SSE 库（服务端 SSE 用 Fastify `reply.hijack()` + 原生 `http` 写出；客户端用 `fetch` + `ReadableStream` + 手写解析，见宪章原则六）。

**Storage**:
- 不新增存储；生成只读 `ctx.agents.names()`、`ctx.catalog.snapshot()` 与目录数据；不写 `.platform-data/agents/*`、不创建 `code`、不写部署目录。
- 落库仍由设计器保存调用 `POST /api/admin/agents` 完成。

**Testing**:
- `admin-backend`：`npm run test:unit` / `npm run test:integration` / `npm run test:coverage`（`tests/**/*.spec.ts`；模型与外部调用一律 `vi.stubGlobal('fetch', ...)` 打桩，不接真实 LLM；集成测试用 `tests/helpers/fixture.ts` 现有夹具）。
- `admin-frontend`：`npm run test` / `npm run test:coverage`（`src/**/*.spec.ts`，组件/组合式/纯函数同名 spec；`ReadableStream` 打桩）。
- 门禁命令见 `quickstart.md` §2。

**Target Platform**: Linux 容器部署；本地开发/门禁在 Windows 宿主机（Node 20+）。

**Project Type**: 多子项目 Web 应用（本特性仅管理平台前后端两侧）。

**Performance Goals**:
- 生成端点属 LLM 推理类流式接口（宪章原则五豁免 500ms 口径，见 Complexity Tracking CT-1）：首事件 `step: parse start` ≤1s（本地即时发出）；完整生成 P95 ≤30s（模型正常可达，SC-005）；模型调用超时有界（默认 60s，上限 120s）。
- 前端本地交互 ≤100ms；取消后回到表单 ≤1s；`AgentDesigner` / 新组件首次渲染 ≤100ms（派生结果用 `computed`）。

**Constraints**:
- 草稿与 `AgentDesignPayload` 同形且不得含契约外字段；不得含 `code`/`revision`/`abnormal*`/`updated_at`。
- 引用字段只能取目录内值；参数/开关/场景/名称由规则推导；保存同源校验通过才允许返回草稿。
- 失败不得以成功掩盖，不做规则草稿静默降级；不自动重试模型调用；生成无副作用。
- 单文件 ≤500 行；注释极简；中文文档；错误信封 `{ error: { code, message, details? } }`。
- 前端不硬编码目录集合（目录来自接口）；不重写既有业务规则（复用 `isSafeName` / `validateNewAgentName` / `validateAgentInput` / `normalizeSoulDesign` / `normalizeScenario`）。

**Scale/Scope**: 平台级单实例；单次生成 1 次模型调用；预计改动约 30~40 个文件（含测试与 5 份文档）。

**Unknowns**: 无（`spec.md` 中原本"由 plan 决定"的项已在本轮固化：接口形态、配置项、错误码、`starters[].tools`、`data_prep_fields` 等）。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查项 | 结论 |
|---|---|---|
| 一、中文文档与规格驱动 | spec/plan/research/data-model/contracts/quickstart/tasks 全部中文；本轮先完成规格三件套与契约再动代码；待定项已全部收敛进 `research.md`/`contracts/` | PASS |
| 二、代码质量与模块化边界 | 前端：新增组件 PascalCase（`AiDesignForm.vue` / `AiDesignProgress.vue` / `AiDesignResult.vue`，`<script setup>` + scoped CSS + 显式 props/emits 类型），状态抽 `useAgentAiDraft`，纯函数 `utils/sse.ts`；`api/agent-ai.ts` 只依赖 `api/*`，不反向依赖 `composables/`（`AgentDesignDraft` 移入 `api/agent-types.ts` 并由 composable 再导出）。后端：`routes/agent-ai.ts` 只做 HTTP/SSE 映射，业务在 `domain/agent-ai/`，模型调用在 `infra/agent-ai-client.ts`，路由不直连文件系统。所有新增文件 ≤500 行（`draft-builder`/`service` 必要时按测试要求拆 `validate.ts`）；同一规则复用既有实现不另写；注释极简 | PASS |
| 三、测试完备性 | 后端：新端点集成测试（正常 SSE 序列、参数非法、名称非法/重名、模型未配置、目录失败、模型失败/超时/非法输出、空目录、无副作用、取消）；`domain/agent-ai/*` 与 `infra/agent-ai-client.ts` 单测覆盖正常/异常/边界；模型调用与外部 fetch 全部打桩（不接真实 LLM）。前端：新组件/组合式/`utils/sse.ts`/`api/agent-ai.ts` 同名 spec，覆盖三类场景；`useAgentDesign` / `AgentDesigner` / `AgentArea` / `CreateAgentDialog` 既有 spec 补测。新增/改动模块覆盖率 ≥80%，本地执行 | PASS |
| 四、无障碍与可用性 | 原生 `<dialog>`（既有 `showModal` 降级）、页签 `role="tab"`/`aria-selected`、表单必填 `aria-invalid` + `aria-describedby`、进度 `aria-live`、警告区 `role="alert"`/文本（不只颜色）、Esc 关闭并中止生成、焦点可见；`prefers-reduced-motion` 下逐字动画降级为静态 | PASS |
| 五、性能与数据一致性 | 生成端点无写入（不落库、不产生部分提交）；目录/名称判断用单次快照；无 N+1；两种并发（重复提交）由前端禁用 + 后端无共享可写状态。**例外**：流式 LLM 端点不纳入 500ms P95 口径，见 CT-1 | PASS（含 CT-1 登记） |
| 六、技术治理与依赖控制 | 不新增依赖；SSE 编解码与解析手写（原生能力）；不新增容器/服务/数据库；版本锁定不变 | PASS |
| 七、接口契约与前后端一致性 | `contracts/admin-agent-ai-draft.md` 与 `data-model.md` 定义请求/事件/草稿/warnings/错误码；前端 `api/agent-ai.ts` 类型与后端 `domain/agent-ai/types.ts` 一一映射；错误信封与全局一致；新增错误码完成四处同步（001 §0.4 / `error-codes.ts`+`ERROR_STATUS` / `error-messages.ts` / `check:contract` + 测试）；字段名/默认值与既有 `SoulDesign`/`KnowledgeSearchConfig`/`AgentScenario` 逐字一致；不写无消费者字段 | PASS |
| 八、测试与部署简单可控 | 两侧门禁沿用既有 npm scripts（不新增跳步流程）；`quickstart.md` 提供本地门禁命令与非交互 curl 冒烟；测试全在宿主机执行，容器不参与 | PASS |
| 九、优雅降级与故障可观测 | 失败路径全部可感知：未配置 503、目录失败 503、模型失败/超时/非法输出流内 `error` 事件（可读文案 + 重试）；目录三态（加载中/失败可重试/为空）；取消/超时中止上游；日志含 req_id、耗时、token、错误码、warnings 数量（不记录需求原文）；不静默降级为规则草稿 | PASS |
| 治理：适用范围 | 仅改 `admin-frontend`、`admin-backend` 与 `specs/`；不动 `agent-backend` / `agent-frontend` / `knowledge-service` / `gateway`；不发起存量回溯专项 | PASS |

### agent-frontend 存量补测结论（宪章文首待办 1）

本特性不修改 `agent-frontend`、`agent-backend` 任何源码，也不新增其模块；因此**不启动 `agent-frontend` 存量补测专项**，其覆盖率地板维持现状。本特性全部新增/改动模块位于 `admin-frontend` 与 `admin-backend`。

### Post-Design Re-Check（Phase 1 完成后）

`research.md`、`data-model.md`、`contracts/admin-agent-ai-draft.md`、`quickstart.md` 完成后复核：原则一~四、六~九保持 PASS；原则五的 LLM 流式端点已在 CT-1 登记；契约四处同步矩阵与两处错误码登记表齐备；无新增 `NEEDS CLARIFICATION`。

## Project Structure

### Documentation (this feature)

```text
specs/041-agent-ai-design/
├── spec.md              # 规格（本轮固化待定口径并加修订记录）
├── plan.md              # 本文件
├── research.md          # 决策记录 R1~R14
├── data-model.md        # 请求/事件/模型输出协议/字段产出与兜底矩阵/校验修复矩阵/前端状态机
├── quickstart.md        # 本地门禁、非交互冒烟、手工验收
├── contracts/
│   └── admin-agent-ai-draft.md   # 端点/SSE 事件/错误码/配置/前端消费契约
├── prototype.html       # 交互原型（仅演示，draft 形状与契约差异见 spec 附录）
└── tasks.md             # 任务清单（本轮已生成，实现未开始）
```

### Source Code (repository root)

```text
admin-backend/src/
├── routes/agent-ai.ts              # 新增：POST /api/admin/agents/ai-draft（hijack SSE、开流前校验、连接关闭 abort）
├── domain/agent-ai/
│   ├── types.ts                    # 新增：请求/模型输出/warning/step/结果类型
│   ├── request.ts                  # 新增：请求校验（长度/枚举/名称/预选资源存在性）
│   ├── prompt.ts                   # 新增：系统提示词 + 目录白名单块 + 输出协议 + 用户数据块
│   ├── model-output.ts             # 新增：剥 fence / 提取 JSON / 结构校验
│   ├── draft-builder.ts            # 新增：三层组装、兜底表、资源过滤、开关归一、名称/场景推导、裁剪、warnings
│   ├── validate.ts                 # 新增：保存同源整份校验（复用 validateAgentInput 等）
│   └── service.ts                  # 新增：流程编排（五步事件回调）+ 模型调用 + 取消/超时
├── infra/agent-ai-client.ts        # 新增：OpenAI 兼容调用（fetch + AbortSignal + 超时 + 错误映射 + token 用量）
├── config.ts                       # 改：AGENT_AI_LLM_API_URL / API_KEY / MODEL / TIMEOUT_MS
├── domain/error-codes.ts           # 改：新增 3 码 + ERROR_STATUS 503/504/502
├── server.ts                       # 改：注册 agent-ai 路由与依赖装配
└── tests/
    ├── unit/agent-ai-request.spec.ts
    ├── unit/agent-ai-prompt.spec.ts
    ├── unit/agent-ai-model-output.spec.ts
    ├── unit/agent-ai-draft-builder.spec.ts
    ├── unit/agent-ai-validate.spec.ts
    ├── unit/agent-ai-service.spec.ts
    ├── unit/agent-ai-client.spec.ts
    └── integration/agent-ai.spec.ts

admin-frontend/src/
├── api/agent-types.ts              # 改：移入 AgentDesignDraft（composable 再导出），供 api/agent-ai.ts 复用
├── api/agent-ai.ts                 # 新增：请求/事件类型 + streamAgentAiDraft（fetch + ReadableStream）
├── utils/sse.ts                    # 新增：SSE 行解析纯函数（event/data/注释/CRLF/跨 chunk 缓冲）
├── constants/ai-design.ts          # 新增：需求长度限制、输入类型选项、AI 表单常量
├── constants/error-messages.ts     # 改：新增 3 个 AI 错误码与文案
├── composables/useAgentAiDraft.ts  # 新增：AI 生成状态机（form/generating/result/error + 目录三态 + abort + 重试）
├── composables/useAgentDesign.ts   # 改：新增 resetToDraft；再导出 AgentDesignDraft
├── components/agents/
│   ├── CreateAgentDialog.vue       # 改：双模式页签 + 阶段切换 + 采用 emit prefill（手动路径不变）
│   ├── AiDesignForm.vue            # 新增：需求/名称/期望输出/风格/输入类型/期望工具/禁止事项/高级开关 + 校验 + 目录三态
│   ├── AiDesignProgress.vue        # 新增：五步进度 + 流式字段 + 取消
│   ├── AiDesignResult.vue          # 新增：草稿预览（含 starters/开关/场景）+ 警告列表/校验通过
│   ├── AgentDesigner.vue           # 改：initial.prefill 分支 + AI 预填提示条
│   └── AgentArea.vue               # 改：pendingNew 类型扩展并透传 prefill
└── 同名 *.spec.ts（新增 AiDesignForm/AiDesignProgress/AiDesignResult/useAgentAiDraft/agent-ai/sse）
    + 既有 *.spec.ts 补测（CreateAgentDialog / useAgentDesign / AgentDesigner / AgentArea）

admin-frontend/vite.config.ts       # 改：coverage thresholds 为新文件登记 80（与既有做法一致）
admin-backend/vitest.config.ts      # 改：coverage thresholds 为新 domain/infra 文件登记 80
specs/001-digital-human-platform/contracts/admin-api.md  # 改：§0.4 登记 3 个新错误码
```

**Structure Decision**: 沿用仓库既有结构，不新增子项目/包。后端规则集中在 `domain/agent-ai/`，路由只做 HTTP/SSE 映射；模型调用隔离在 `infra/`（便于 `vi.stubGlobal('fetch')` 打桩与未来替换模型通道）。前端遵循 `components → composables → api` 单向依赖；`AgentDesignDraft` 归位到 `api/agent-types.ts` 避免 `api → composables` 反向依赖。

### 影响面与契约同步矩阵

| 契约点 | 文档 | 前端类型 | 后端结构 | 测试 |
|---|---|---|---|---|
| 生成端点请求/SSE 事件/草稿 | `contracts/admin-agent-ai-draft.md` | `api/agent-ai.ts`、`api/agent-types.ts` | `routes/agent-ai.ts`、`domain/agent-ai/types.ts`、`service.ts` | 后端 `tests/integration/agent-ai.spec.ts`；前端 `api/agent-ai.spec.ts`、`components/agents/CreateAgentDialog.spec.ts` |
| 模板字段产出/兜底/warnings | `data-model.md` §4~§6 | `composables/useAgentAiDraft.ts`、`AiDesignResult.vue` | `domain/agent-ai/draft-builder.ts`、`validate.ts` | 后端 `agent-ai-draft-builder.spec.ts` / `agent-ai-validate.spec.ts`；前端 `useAgentAiDraft.spec.ts`、`AiDesignResult.spec.ts` |
| 模型输出协议/解析/提示词 | `data-model.md` §3 + `contracts` | 不涉及 | `domain/agent-ai/prompt.ts`、`model-output.ts` | 后端 `agent-ai-prompt.spec.ts`、`agent-ai-model-output.spec.ts` |
| 错误码三枚 + ERROR_STATUS | `contracts` §5 + `001/admin-api.md` §0.4 | `constants/error-messages.ts` | `domain/error-codes.ts` | `npm run check:contract` + 前端 `error-messages` 断言 + 后端单测/集成 |
| `AGENT_AI_LLM_*` 配置 | `contracts` §4 | 不涉及 | `config.ts`、`infra/agent-ai-client.ts` | 后端 `agent-ai-client.spec.ts` + config 单测 |
| 预填装配（`prefill` → 设计器） | 本文件 §Structure + `research.md` R12 | `CreateAgentDialog.vue`、`AgentArea.vue`、`AgentDesigner.vue`、`useAgentDesign.resetToDraft` | 不涉及（纯前端） | 前端 `CreateAgentDialog.spec.ts`、`AgentArea.spec.ts`、`AgentDesigner.spec.ts`、`useAgentDesign.spec.ts` |

## Complexity Tracking

> 本特性仅登记以下一项宪章原则五的例外，其余无违规。

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| CT-1：`POST /api/admin/agents/ai-draft` 依赖外部 LLM 推理，整体耗时不受平台控制，无法保证宪章原则五的 P95 ≤500ms 后端接口口径（属原则五明文豁免的"LLM/Agent 推理类流式接口"） | FR-002/FR-001 要求由 AI 生成完整 SOUL 与资源选择，耗时由模型决定；接口必须流式呈现过程并支持取消 | ① 改用本地规则模板生成（无模型）：用户明确要"AI 根据模板生成"，规则模板无法产出同样质量的内容字段与资源语义选择；② 同步等待后一次性返回：无过程反馈、不可取消；③ 拆成异步任务轮询：引入任务状态与存储，违反生成无副作用，复杂度不成比例。缓解：首事件本地即时发出（≤1s）、模型调用有界超时（默认 60s）、可取消并中止上游、失败可读可重试、不自动重试；自动化测试只测量本地阶段耗时（模型打桩 0ms），真实模型耗时记入 `quickstart.md` §4 验收（SC-005 P95 ≤30s）。 |

平台差异风险：本特性不新增原生模块，不新增文件写入路径（生成端点无副作用），名称/场景名沿用既有 `isSafeName` 规则，不引入 Windows/Linux 路径差异新风险。
其他风险与缓解：
- SSE 首引（Fastify `reply.hijack`）：缺少既有范例 → 在 `routes/agent-ai.ts` 内聚并加集成测试断言事件顺序与连接关闭语义；若 `app.inject` 对 hijack 收集不可靠，改用 `app.listen({ port: 0 })` + 原生 `fetch`（R13）。
- 模型输出不稳定 → 严格协议 + 四类可修复动作白名单 + 其余直接失败；测试覆盖围栏/前后废话/缺字段/非法类型/目录外引用/超长。
- 真实模型延迟 → 首事件即时、保活注释行、有界超时、可取消。

## Phase 0: Outline & Research

已完成并写入 [research.md](./research.md)，涵盖 R1~R14：

- R1 端点形态：`POST /api/admin/agents/ai-draft` + SSE（事件与保活）
- R2 模型输出形态：单次非流式 + 结构化 JSON，逐字段 `soul_delta`
- R3 模型配置：`AGENT_AI_LLM_*` 独立于 `KB_LLM_*`
- R4 三层产出分工：内容由模型生成、引用由模型在目录内选、参数由规则推导
- R5 目录白名单：服务端快照 + 预选锁定 + 模型选择白名单过滤
- R6 开关归一：生成期自动收敛并 warning，保存期仍拒绝式
- R7 名称与场景名：合法化 + 重名去重 + 数据目录推导
- R8 缺省兜底与"不编造"（`data_prep_fields` 恒 `{}`、`starters[].tools` 恒 `[]`）
- R9 失败与降级：错误码、流内 `error`、不自动重试、不伪装、日志字段
- R10 前端 SSE 消费：`fetch` + `ReadableStream` + 手写解析
- R11 目录加载与弹窗解耦（弹窗自取 catalog，三态）
- R12 采用预填装配：`prefill` → `pendingNew` → `initial` → `resetToDraft` + 横幅
- R13 测试策略（fetch 打桩、SSE 集成、前端 ReadableStream 打桩、覆盖率登记）
- R14 性能与测量口径（CT-1、首事件、超时、P95）

无遗留 `NEEDS CLARIFICATION`。

## Phase 1: Design & Contracts

- 数据模型：[data-model.md](./data-model.md)
  - 请求模型、SSE 事件、模型输出协议、模板字段产出与兜底矩阵、开关归一跳板、校验修复矩阵、前端状态模型、一致性与无副作用。
- 契约：[contracts/admin-agent-ai-draft.md](./contracts/admin-agent-ai-draft.md)
  - 端点、请求体、非流式错误、SSE 事件与示例、错误码表、取消/超时、日志字段、配置项、错误码四处同步、前端消费契约、契约同步矩阵。
- 验证指南：[quickstart.md](./quickstart.md)
  - 本地门禁命令、非交互 curl 冒烟、手工验收 A~G 场景、交付检查。
- 规格已固化（见 `spec.md` 2026-12-24 修订记录）：接口路径与事件、`AGENT_AI_LLM_*` 配置、3 个错误码、`starters[].tools` 恒为空、`data_prep_fields` 恒 `{}`、开关依赖范围（4 个子开关依赖 `intent_focus`）、无服务端限流（前端生成中禁用提交）。

## Phase 2: Task Planning Approach

由 [tasks.md](./tasks.md) 展开，建议实施顺序：

1. `admin-backend` 共享契约：类型、错误码四处同步、配置项（`AGENT_AI_LLM_*`）、`agent-ai-client`（含打桩单测）——独立可验证。
2. `admin-backend` 领域规则：请求校验、提示词、模型输出解析、草稿构建/兜底/归一/裁剪、保存同源校验（单测先行）。
3. `admin-backend` 端点：`routes/agent-ai.ts` SSE + 取消/超时 + 集成测试（正常序列/4xx/5xx/流内错误/无副作用/空目录/重名）。
4. `admin-frontend` 基础：`api/agent-types.ts` 归位、`utils/sse.ts`、`api/agent-ai.ts`、`constants/error-messages.ts`、`constants/ai-design.ts` + 单测。
5. `admin-frontend` 状态与组件：`useAgentAiDraft`、`AiDesignForm`/`AiDesignProgress`/`AiDesignResult`、`CreateAgentDialog` 改造 + 同名 spec。
6. `admin-frontend` 预填装配：`useAgentDesign.resetToDraft`、`AgentArea`、`AgentDesigner`（`initial.prefill` + 横幅）+ 既有 spec 补测。
7. 收尾：文档核对（契约四处同步、错误码总表、原型差异表）、本地两侧门禁全量回归、`quickstart.md` 冒烟与非交互验证。

### 测试与验证策略（对应 SC）

| SC | 验证方式 |
|---|---|
| SC-001 | 后端集成：仅 `requirement` 生成 `draft`，断言字段齐全并通过 `validateAgentInput`（与保存同源）；前端 `useAgentAiDraft.spec.ts` 只填需求 → `result`；`AgentDesigner.spec.ts` 采用后不改保存分支成功 |
| SC-002 | 后端单测/集成：目录外引用被剔除且 0 残留；超限字段必被裁剪；互斥/依赖组合断言草稿合法；`task_planning` × `next_action_hints` 与 4 子开关 × `intent_focus` 全矩阵 |
| SC-003 | 前端 `AiDesignResult.spec.ts` 断言展示字段与 emit 的 `prefill` 一致（同一对象深拷贝断言）；后端集成断言 `draft` 与 `soul_delta` 字段一致 |
| SC-004 | 后端集成：生成/失败/超时/取消前后 `.platform-data/agents` 文件数与内容不变；前端：取消/失败后不 emit `confirm` 且不导航 |
| SC-005 | 集成断言首事件 `step: parse start` 到达时间（打桩模型下 ≤1s 恒成立，记录实测值，见 T017）；前端 `useAgentAiDraft.spec.ts` 取消后立即回 `form`（≤1s）与本地交互耗时抽查（≤100ms 目标，见 T027）；真实模型耗时按 `quickstart.md` §4 人工记录：同一需求连续生成 ≥5 次取 P95（见 T042，不作为自动化门禁） |
| SC-006 | 覆盖率报告核对两侧新模块 ≥80%（`vite.config.ts` / `vitest.config.ts` 阈值登记）；后端集成清单覆盖 9 类场景；前端组件/组合式/纯函数 spec 齐全 |
| SC-007 | 两侧全量既有测试回归通过；`check:lines`、`check:deps`、`check:contract` 通过；`grep` 断言草稿无 `mcp_labels`/`switches` 等契约外字段 |

## 修订记录

- 2026-12-24：初版（仅方案设计，未开始开发）。完成 spec 待定项固化、research R1~R14、data-model、接口契约、quickstart 与 tasks。
- 2026-12-24（`/speckit.analyze` 整改）：`tasks.md` 补组件级键盘与读屏验证、组件/组合式三类测试场景（props/emit/边界）、首事件与取消时延计时验证、集成 401/403 断言、`builtin_tools` 仅作上下文说明；调整 T029/T030 顺序（先 `AgentDesigner` 后 `AgentArea`）；`contracts/admin-agent-ai-draft.md` 明确 `soul_delta` 整段赋值语义与 200 响应头；`spec.md` 补 `warnings.details?`、名称数量上限、`builtin_tools` 口径与实体更名；`data-model.md` 修正裁剪规则、`streamed` 类型与单一事实源说明。详见各文档修订记录。
