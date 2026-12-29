# Implementation Plan: 意图聚焦 LLM 模式（非 LLM / LLM 双模式）

**Branch**: `039-intent-focus-llm-mode` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/039-intent-focus-llm-mode/spec.md`

## Summary

在现有意图聚焦体系上按数字人粒度增加第二种聚焦模式，沿用仓库当前四侧技术栈实现：

1. **`admin-frontend`（Vue 3 + TypeScript + Vite）**：在数字人设计器 SOUL 设置区「意图聚焦」配置组中新增「意图聚焦模式」单选（`非 LLM 聚焦` / `LLM 聚焦`）；意图聚焦未开启时控件置灰但保留已选值；保存、回显、复制数字人（`cloneSoul`）与脏检查一并覆盖；更新配置区说明文案与无障碍属性。
2. **`admin-backend`（Fastify 5 + TypeScript ESM + PlatformStore）**：`SoulDesign` 新增 `intent_focus_mode: 'non_llm' | 'llm'`（缺省 `'non_llm'`）；保存期拒绝式校验非枚举值，读取期对缺失/非法值归一为 `'non_llm'`；部署物化 `renderSoulMd` **仅当** `intent_focus === true && intent_focus_mode === 'llm'` 时写 `intent_focus_mode: llm`，其余组合不写键（存量产物字节不变）；复制/读取/契约同步。
3. **`agent-backend`（Fastify 5 + TypeScript ESM + pi-agent-core）**：
   - `soul.ts` 解析 `intent_focus_mode`（运行时缺键/非法按 `non_llm`，fail-safe），按轮读取；
   - 本体加载补 `concepts[].description` 解析与行为 `concept ?? related_concept` 兼容；
   - 新增 LLM 聚焦策略模块（提示词构造、严格 JSON 解析与白名单校验、step1 选技能 / step2 选概念 / step3 确定性提取），以独立 stage 接入 `IntentFocusRunner`，不改动 Laya 判分实现；
   - LLM 模式只聚焦本体技能、不产生分数、不触发澄清；step1/step2 为空或任一步失败按早退矩阵返回空聚焦结果；step3 行为与函数同时为空但概念非空时转为仅概念级聚焦（只追加概念对象提示，不早退）；
   - 三层构建/发散/提示/卡片/规划走抽出的共用尾部，确保两种模式后续口径一致；`intent-focus.jsonl` 每行新增顶层 `intent_focus_mode`，旧行缺键按 `non_llm` 兼容。
4. **`agent-frontend`**：不改动（不发澄清事件、不改 wire 字段）。
5. 新增零第三方依赖；所有新文件 ≤500 行、注释极简、LLM 调用全部以接口桩注入测试；同步更新契约与相关规格口径。

## Technical Context

**Language/Version**:

- `admin-frontend`：Vue `^3.5.42`、TypeScript `^6.0.3`、Vite `^8.2.2`、Vitest `^5.0.0`（jsdom）
- `admin-backend`：Node `>=20`、TypeScript `^6.0.3`、Fastify `^5.12.3`、Vitest `^5.0.0`（`yaml` 既有）
- `agent-backend`：Node `>=20`、TypeScript `^6.0.3`、Fastify `^5.12.3`、pi-agent-core `0.85.1`、Vitest `^5.0.0`（`yaml`、`zod` 既有）
- `agent-frontend`：不改动

**Primary Dependencies**: 仅使用既有依赖（`vue`、`fastify`、`yaml`、`zod`、`@vue/test-utils`、`vitest`）与既有 LLM 接口 `LlmProvider.streamChat`；不新增任何包或模型 SDK。

**Storage**:

- 设计态：`admin-backend` `.platform-data/agents/{name}.json`（`PlatformStore`，既有乐观锁），`soul.intent_focus_mode` 随设计文档持久化
- 部署产物：`.opt-agent/users/{userId}/agents/{name}/SOUL.md`（`renderSoulMd` 生成，随 `OptAgentWriter` 整目录原子替换）
- 运行产物：线程目录 `intent-focus.jsonl`（既有 `IntentFocusStore`，每行追加、滚动 200 行 / 256KB、只写不读、写入失败不影响对话）
- 不新增文件类别、数据库或缓存存储

**Testing**:

- `admin-frontend`：`npm run test:coverage`（Vitest + `@vue/test-utils`，组件/组合式同目录 `*.spec.ts`）；新增/更新 `SoulEditor.spec.ts`、`useAgentDesign.spec.ts`、`AgentDesigner.spec.ts` 等
- `admin-backend`：`npm run test:unit` / `npm run test:integration` / `npm run test:coverage`（`tests/unit/**/*.spec.ts`、`tests/integration/**/*.spec.ts`；Fastify `app.inject`）；更新 `soul-design`、`agent-design`、`materialize`、`agents` 等测试
- `agent-backend`：`npm run test:all` / `npm run test:coverage`（`tests/unit` 与 `tests/integration`，`*.spec.ts`）；LLM 通过 `FocusLlm` 接口注入桩（禁止真实网络调用），时间/随机数打桩；覆盖 `prompt/parse/extract/stage/runner` 与本体解析

**Target Platform**: Linux 容器部署（`docker compose`），本地开发与门禁在 Windows 宿主机（Node 20+）。本特性不新增原生模块，JSON 字段与路径均为固定 ASCII 键名，不引入新的 Windows/Linux 路径差异。

**Project Type**: 多子项目 Web 应用（管理端前后端 + 运行端后端），非新建项目。

**Performance Goals**:

- 管理端既有接口 `GET/POST /api/admin/agents...` 仍满足 P95 ≤500ms（仅增加常量字段校验与 frontmatter 一行输出）
- `SoulEditor` 新增单选控件：单组件首次渲染 ≤100ms，本地切换反馈 ≤100ms（无昂贵计算）
- LLM 模式两次串行语义调用（step1→step2），受意图聚焦既有整轮预算 `timeout_ms`（缺省 30s）约束；step1 为空时不发起 step2；每次调用有界超时并响应中止信号。该链路属 LLM 推理类调用，见 Complexity Tracking CT-1
- 本特性不改变既有 032「意图聚焦与上下文组装并行」结构；step3 本地确定性提取与已有 `loadOntologyIndex` 缓存复用，不引入额外读盘

**Constraints**:

- 模式开关只在数字人 SOUL 设置中配置，不新增全局配置
- LLM 模式不参与非本体技能；不产生分数/阈值；不触发澄清；step1/step2 关键步骤为空直接早退，step3 行为与函数同时为空时转为仅概念级聚焦（不早退）
- 提示词约束为主（0~3 技能、0~10 概念、直接相关、不能臆测、120 字描述截断），程序只做严格解析、白名单校验、去重与防御性截断
- 输出复用 `intent-focus.jsonl`，顶层字段与 SOUL 同名同义（`intent_focus_mode`），不新增文件
- 非 LLM 模式结果、提示与记录既有字段零回归（仅新增 `intent_focus_mode: "non_llm"`）
- 单文件 ≤500 行；注释极简且只保留不可自解释的约束；不引入第三方依赖；`runner.ts` 已接近 500 行，必须通过抽出共用尾部与独立 LLM stage 控制行数

**Scale/Scope**: 平台级单实例；单个数字人可聚焦本体技能通常 < 32（沿用 `max_skills` 上限），关联本体概念通常数十个；提示词按既有 `maxSkills` 与新增概念候选上限控制体积；预计改动约 25~35 个文件（含测试与文档）。

**Unknowns**: 无（`NEEDS CLARIFICATION` 已在 `spec.md` / `research.md` 全部收敛）。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查项 | 结论 |
|---|---|---|
| 一、中文文档与规格驱动 | 全部 `plan/research/data-model/contracts/quickstart` 中文；已完成 `spec.md`，本阶段仅产出设计文档，未改代码；实现按 spec→plan→tasks 顺序执行 | PASS |
| 二、代码质量与模块化边界 | 后端保持 routes→domain→infra：LLM 适配器在 `infra/focus-llm.ts`，业务规则/提示词/解析/提取在 `domain/intent-focus/llm-focus/*`；前端视图（`SoulEditor.vue`）→ 组合式（`useAgentDesign.ts`）→ 类型/常量分层；新增文件职责单一、≤500 行；`runner.ts` 抽出共用尾部与 LLM stage 防止超限；注释极简、不写复读式说明 | PASS |
| 三、测试完备性 | 管理端单测 + 集成（设计读写/物化/旧文档归一）；管理前端组件/组合式测试（默认、切换、置灰保留、复制、无障碍）；运行端提示词/解析/提取/stage/runner/工具尾部/本体解析单测 + 集成（桩 LLM 覆盖成功/空/非法 JSON/超时/中止）；不依赖真实 LLM；新增/改动模块覆盖率 ≥80% | PASS |
| 四、无障碍与可用性 | 模式选择使用原生 `<input type="radio">` + `fieldset/legend`（或 `role="radiogroup"` + `aria-labelledby`），Tab/方向键/空格默认可达；禁用态用原生 `disabled` 并保留已选值；说明文字用 `aria-describedby` 关联；状态变化有文本说明，不仅靠颜色 | PASS |
| 五、性能与数据一致性 | 设计保存/部署仍走既有单事务/原子目录替换；记录仍由 `IntentFocusStore` 单线程串行链写入；无 N+1；前端初始化/派生不引入昂贵计算；规则约束下无额外落盘。LLM 两步调用属推理链路，见 Complexity Tracking CT-1（已登记例外） | PASS（含登记 CT-1） |
| 六、技术治理与依赖控制 | 不新增依赖；复用既有 `LlmProvider` 与 `createRewriteLlm` 同款超时/中止/模型选择口径；版本锁定不变 | PASS |
| 七、接口契约与前后端一致性 | `intent_focus_mode` 在设计态 JSON、SOUL frontmatter、运行期读取、`intent-focus.jsonl` 记录与日志中使用同一名称与同一枚举（`non_llm | llm`）；同步更新 `contracts/*`、`admin-frontend/src/api/soul.ts`、`admin-backend` schema/校验与 `agent-backend` 读取/记录；错误沿用 `{ error: { code, message, details? } }`；无新增错误码（非法枚举复用 `VALIDATION_FAILED`）；错误响应与类型四处同改 | PASS |
| 八、测试与部署简单可控 | 沿用各子项目单命令门禁脚本（`quickstart.md` 列明）；不依赖容器跑测试；新增验证命令可一键复现；不新增部署步骤 | PASS |
| 九、优雅降级与故障可观测 | 聚焦为增强能力：LLM 超时/失败/非法 JSON/空结果统一返回空聚焦结果（无提示、无工具提示、无规划资格、无澄清），与既有 013/016/031 降级口径一致；失败不伪装成功（记录 `disposition=degraded` + 原因 + `error`），原始错误与阶段耗时进结构化告警日志（`alert: true`），记录写入失败不影响对话；调用有界超时、不重试、响应中止信号 | PASS |
| 治理：适用范围 | 仅改受约束子项目中的 `admin-backend`、`admin-frontend`、`agent-backend`；`agent-frontend` 不改动 | PASS |

### `agent-frontend` 存量补测结论（宪章文首待办 1）

本特性不修改 `agent-frontend` 任何源码（聊天前台无接口字段与交互变化，LLM 模式不产生澄清事件），也不新增该子项目模块；因此**不启动 `agent-frontend` 存量补测专项**，其覆盖率地板维持现状（53 / 59 / 42 / 52）。本特性新增/改动模块全部位于 `admin-frontend`、`admin-backend` 与 `agent-backend`。

### Post-Design Re-Check（Phase 1 完成后）

设计产物（`research.md`、`data-model.md`、`contracts/*`、`quickstart.md`）完成后复核：原则一~四、六~九保持 PASS；原则五为 CT-1 登记的已说明例外；契约四处同步矩阵覆盖 `intent_focus_mode` 字段、提示词/输出契约与 `intent-focus.jsonl` 记录结构；无新增违规、无新增依赖。

## Project Structure

### Documentation (this feature)

```text
specs/039-intent-focus-llm-mode/
├── spec.md              # 已生成（2026-12-22；记录/配置字段统一为 intent_focus_mode）
├── plan.md              # 本文件
├── research.md          # Phase 0 决策记录（R1~R11）
├── data-model.md        # Phase 1 数据模型、状态与校验矩阵
├── quickstart.md        # Phase 1 本地门禁与端到端验证
├── contracts/           # Phase 1 契约
│   ├── admin-soul-intent-focus-mode.md
│   ├── agent-intent-focus-llm.md
│   └── intent-focus-prompt-contract.md
├── checklists/
│   └── requirements.md  # 由 speckit.checklist 生成（可选）
├── tasks.md             # 已由 /speckit.tasks 生成（T001~T043）
└── evaluation.md        # 由 T042 记录 ≥30 条标注评测与 P90 耗时（实现阶段产出）
```

### Source Code (repository root)

```text
admin-frontend/src/
├── api/soul.ts                                # SoulDesign 增加 intent_focus_mode: 'non_llm' | 'llm'
├── constants/agent-design.ts                  # emptySoulDesign 默认值 + INTENT_FOCUS_MODE_OPTIONS
├── composables/useAgentDesign.ts              # cloneSoul 显式复制 intent_focus_mode；提交 payload
├── components/agents/IntentFocusModeField.vue # 新增：意图聚焦模式原生单选子组件（支持 disabled/保留值/无障碍）
├── components/agents/IntentFocusModeField.spec.ts # 新增：组件交互/禁用保留/键盘与 aria 断言
├── components/agents/SoulEditor.vue           # 始终渲染模式单选（关闭置灰保留、说明文案、无障碍）
├── components/agents/SoulEditor.spec.ts       # 交互/禁用/保留/提交/无障碍断言
├── composables/useAgentDesign.spec.ts         # 默认值、复制带出、脏检查
├── composables/useAgentDesign.knowledge.spec.ts # 夹具补字段（保持 SOUL 形状一致）
├── components/agents/AgentDesigner.spec.ts    # 回显/保存链路
└── api/modules.spec.ts / 其它夹具            # 类型与响应夹具同步

admin-backend/
├── src/domain/config-center/soul-design.ts    # SoulDesign 字段、默认值、规范化校验、renderSoulMd 物化
├── src/domain/config-center/soul-fields.ts    # readIntentFocusMode（拒绝式枚举校验）
├── src/domain/config-center/soul-limits.ts    # IntentFocusMode 枚举常量/缺省（唯一来源）
├── src/domain/config-center/agent-design.ts   # withSoulDefaults 存量归一（缺失/非法→non_llm）
├── src/domain/deploy/materialize.ts           # 复用 renderSoulMd（仅确认无需改动）
├── tests/unit/soul-design-intent-focus-mode.spec.ts # 模式默认/校验/物化四组合专项
├── tests/unit/soul-design.spec.ts             # 既有校验/默认回归
├── tests/unit/agent-design.spec.ts            # 读取归一/保存拒绝/复制
├── tests/unit/materialize.spec.ts             # SOUL.md 产物断言
└── tests/integration/agents.spec.ts           # 设计读写/部署集成回归

agent-backend/
├── src/domain/focus-mode.ts                   # 新增：IntentFocusMode 枚举/缺省/normalizeIntentFocusMode 唯一来源
├── src/config.ts                              # intent_focus 配置块/base_url 可选；LLM 模式缺省公共参数；非 LLM 保留兼容
├── src/domain/soul.ts                         # SoulMeta.intentFocusMode、parseSoulMeta、emptySoulMeta、intentFocusMode() 读取
├── src/domain/intent-focus/types.ts           # OntologyConcept.description；CapabilityDecision/FunctionDecision.score 可空
├── src/domain/intent-focus/ontology-loader.ts # concepts.description 解析；behavior.concept 兼容 concept ?? related_concept
├── src/domain/intent-focus/state.ts           # LLM 空结果原因码/EMPTY_REASON 扩展；决定 disposition
├── src/domain/intent-focus/record.ts          # 记录字段 intent_focus_mode；早期返回/合并记录映射
├── src/domain/intent-focus/store.ts           # IntentFocusRecord.intent_focus_mode（新行必写/旧行可选兼容）；FunctionFocusRecord.score 可空
├── src/domain/intent-focus/run-record.ts      # RecordFields 加 intent_focus_mode（缺省按调用传入）
├── src/domain/intent-focus/run-outcomes.ts    # FocusOutcome 加 intent_focus_mode；早退写入透传
├── src/domain/intent-focus/layers.ts          # buildFocusLayers 支持概念种子/对象过滤（LLM 对象层只来自 step2 概念）
├── src/domain/intent-focus/runner.types.ts    # deps 增加 getMode/focusLlm；接口形状
├── src/domain/intent-focus/runner.ts          # 模式分流；复用共用尾部；保持 ≤500 行
├── src/domain/intent-focus/run-tail.ts        # 新增：抽出共用尾部（三层→澄清/跳过→发散→提示→落档→返回）
├── src/domain/intent-focus/llm-focus/
│   ├── types.ts                               # 步骤输入/输出、候选、解析结果、早退原因类型
│   ├── prompts.ts                             # step1/step2 系统提示词与用户 JSON 构造（120 字码点截断）
│   ├── parse.ts                               # 严格 JSON 解析、schema/白名单校验、去重、上限防御截断
│   ├── extract.ts                             # step3 概念→行为/函数确定性提取 + 取数行为概念限定
│   └── run.ts                                 # LLM 模式编排（step1→step2→step3、早退），不直接写盘
├── infra/focus-llm.ts                         # 新增：FocusLlm 适配器（复用 LlmProvider，模型选择/超时/中止/错误归类，参考 rewrite-llm）
├── server-attachments.ts                      # 注入 getMode、focusLlm、配置/记录；仍与改动前兼容
└── tests/unit/**
    ├── focus-mode.spec.ts                     # 新增：枚举归一/缺省/非法值
    ├── intent-focus-loader.spec.ts            # description 解析、concept/related_concept 兼容
    ├── intent-focus-llm-prompts.spec.ts       # 提示词/JSON 输入/截断断言
    ├── intent-focus-llm-parse.spec.ts         # 合法/超限/重复/编造/非法 JSON/围栏
    ├── intent-focus-llm-extract.spec.ts       # 概念过滤/多概念函数/取数行为
    ├── intent-focus-llm-run.spec.ts           # 早退矩阵/步骤编排/调用次数
    ├── intent-focus-runner-llm.spec.ts        # 模式分流/不澄清/无分数/记录
    ├── intent-focus-layers.spec.ts            # 概念种子/对象层/排序
    ├── intent-focus-record.spec.ts / store.spec.ts # intent_focus_mode/可空 score/旧行兼容
    └── focus-llm.spec.ts                      # 适配器超时/中止/模型选择/错误
```

**Structure Decision**: 沿用仓库既有四侧结构与 `agent-backend` 的 routes→domain→infra 分层，不新增子项目、服务或存储。管理端侧把模式字段的校验、归一、物化全部收口在 `admin-backend/domain/config-center`，前端只做类型/状态/原生控件；运行侧把「LLM 语义策略」（`domain/intent-focus/llm-focus/*`）与「LLM 基础设施适配」（`infra/focus-llm.ts`）解耦，把「两种模式共用的下游尾部」抽为唯一实现（`run-tail.ts`），`IntentFocusMode` 枚举收口在 `domain/focus-mode.ts`，保证高内聚低耦合、同一规则只有一处来源。

### 运行分流与门禁顺序（D11 / D12）

- `IntentFocusRunner.judge` 固定顺序：`isEnabled=false → EMPTY_RESULT` → 读取 `intent_focus_mode` → `skip=true → 写 skipped 记录(带模式) → EMPTY_RESULT` → 按模式分流。
- `llm` 模式**先于** Laya `!config || !client` 门禁分流：不要求 `intent_focus` 配置块、`base_url` 或 Laya client；配置块缺失时使用缺省预算 `timeout_ms=30000`、rewrite 不触发；`resolveIntentFocus` 解析允许 `base_url` 缺省（仅非 LLM 构造 client 时校验）。
- `non_llm` 模式保留现状：缺配置或 Laya client → 写 `unconfigured` 记录（带 `intent_focus_mode='non_llm'`）→ `EMPTY_RESULT`；否则既有 Laya 链路逐字不变。
- 所有早退/跳过/未配置记录均须携带 `intent_focus_mode`；LLM 模式记录 `model` 固定为非空字符串（请求指定值或 `'default'`）。

### 影响面与契约同步矩阵

| 契约点 | 契约文档 | 前端类型/视图 | 后端结构 | 测试 |
|---|---|---|---|---|
| SOUL 字段 `intent_focus_mode` | `contracts/admin-soul-intent-focus-mode.md` + `001/contracts/admin-api.md` | `api/soul.ts`、`SoulEditor.vue`、`constants/agent-design.ts`、`useAgentDesign.ts` | `soul-design.ts`（校验/归一/渲染） | admin 单测/集成 + 组件/组合式测试 |
| SOUL 物化 `intent_focus_mode: llm` | 同上 + `contracts/agent-intent-focus-llm.md` | 不涉及 | `renderSoulMd` ↔ `soul.ts` 解析 | admin `materialize` 单测 + agent `soul` 单测 |
| step1/step2 提示词输入/输出 | `contracts/intent-focus-prompt-contract.md` | 不涉及 | `llm-focus/prompts.ts`、`parse.ts` ↔ `infra/focus-llm.ts` | agent prompt/parse/adapter 单测 |
| LLM 模式编排与早退 | `contracts/agent-intent-focus-llm.md` | 不涉及（不发澄清事件） | `llm-focus/run.ts`、`extract.ts`、`runner.ts`、`run-tail.ts` | agent 单测 + 集成（桩 LLM） |
| 本体字段兼容 | `001/data-model.md`（016 口径修订） | 不涉及 | `ontology-loader.ts`、`types.ts` | loader 单测 + runner 集成 |
| `intent-focus.jsonl` 记录 | `contracts/agent-intent-focus-llm.md` + 036 契约 | 不涉及（只写不读） | `record.ts`、`store.ts`、`run-record.ts`、`run-outcomes.ts` | agent record/store 单测 + 旧行夹具回归 |
| 无分数契约 | `contracts/agent-intent-focus-llm.md` | 不涉及 | `types.ts`、记录类型、`layers.ts` | layers/record/runner 单测 |
| 非 LLM 模式零回归 | 各既有契约不变 | 无改动 | `runner.ts` 非 LLM 分支逐字行为 | 既有 Laya 全量回归 |

## Complexity Tracking

> 本特性仅登记一项宪章原则五的例外，其余无违规。

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| CT-1：LLM 模式每轮最多两次串行 LLM 语义调用（step1 选技能 + step2 选概念），无法保证 `agent-backend` 对话首包前的聚焦阶段在 500ms 内完成（宪章原则五后端接口 P95 ≤500ms，LLM/Agent 推理类流式接口除外） | FR-013/FR-014 要求复用本轮对话模型完成业务领域与本体概念两级语义判断，模型首字与生成耗时由推理服务决定，平台不可控；该调用属于 LLM 推理链路的一部分（与 027 改写同类） | ① 只用 Laya 词表命题：失去 LLM 语义聚焦的产品目标（且用户明确要求 LLM 模式）；② 只调用一次 LLM 合并选技能+概念：与“先领域后概念”的两段口径不一致，候选概念全集过大会稀释精度且难以在提示词内分组约束数量；③ 异步后台聚焦：聚焦结果必须进入本轮系统提示词，无法后补。缓解：共享既有 `intent_focus.timeout_ms`（缺省 30s）整轮预算，step1 空立即短路不调 step2，每次调用有界超时、不重试、响应中止信号；失败/超时静默降级为空聚焦结果并结构化告警（不阻塞回答）；候选描述 120 字截断与候选上限控制请求体积；在 `quickstart.md` 记录实测耗时与空结果率。 |

平台差异风险：本特性不新增原生模块；新增的只有固定 ASCII 字段名（`intent_focus_mode`）与既有 `intent-focus.jsonl` 追加一行；不新增文件路径或大小写敏感行为，无新的 Windows/Linux 平台差异风险。仓库内无未提交的无关改动需避让记录（实现时以 `git status` 为准，只改本计划列出的文件）。

## Phase 0: Outline & Research

已完成并写入 [research.md](./research.md)，涵盖以下决策（均含被否决方案）：

- **R1** 模式字段命名、枚举、默认值与物化策略（`non_llm` / `llm`；仅 `intent_focus && llm` 写键；运行侧缺键/非法按 `non_llm`）
- **R2** 管理端设计态存储、保存拒绝 vs 读取归一、复制/脏检查与 UI 控件语义
- **R3** 运行侧 LLM 调用复用 `LlmProvider`、模型选择、无工具/非流式、有界超时与中止的信号设计
- **R4** step1/step2 提示词契约、数量约束与“宁缺毋滥”实现边界（提示词约束为主 + 程序仅校验/兜底）
- **R5** 本体数据模型扩展：`concepts[].description` 解析、行为 `concept ?? related_concept` 兼容、0 阶读取 concepts
- **R6** step3 确定性提取规则：行为/函数匹配、多概念函数、对象层限定、取数行为仅按聚焦概念派生
- **R7** 无分数契约与下游兼容：可空 `score`、概念种子对象层、排序、无澄清、早退矩阵
- **R8** 记录落盘：复用 `intent-focus.jsonl`、顶层 `intent_focus_mode`、旧行兼容、早期退出也落档
- **R9** 异常降级、日志与中止语义（空结果、原因码、`alert: true`、不记录原文/完整提示词）
- **R10** 非 LLM 模式零回归、存量兼容与四侧契约/测试同步
- **R11** 模块拆分与高内聚低耦合（抽取共用尾部、策略与适配器分离、避免 runner 超 500 行）

所有 Unknowns 已解决，无遗留 `NEEDS CLARIFICATION`。

## Phase 1: Design & Contracts

- 数据模型：[data-model.md](./data-model.md)
  - 管理端 `SoulDesign.intent_focus_mode` 字段/校验/归一/物化规则
  - 运行端 `SoulMeta` 读取、`OntologyConcept.description`、行为概念字段兼容
  - LLM 模式候选/选择/提取的核心类型与状态流转（step1→step2→step3→共用尾部）
  - `intent-focus.jsonl` 记录新增字段、可空 `score`、旧行兼容、早退原因码表
  - 校验矩阵（正常/异常/边界）与 LLM 请求/响应模型
- 接口契约：
  - [contracts/admin-soul-intent-focus-mode.md](./contracts/admin-soul-intent-focus-mode.md)：管理端 SOUL 字段读写、校验/默认、部署物化、复制语义、UI 行为与错误码（复用 `VALIDATION_FAILED`，无新端点）
  - [contracts/agent-intent-focus-llm.md](./contracts/agent-intent-focus-llm.md)：运行端 `SOUL.md` 字段、模式分流、早退矩阵、提示词输入输出摘要、`intent-focus.jsonl` 记录结构、日志与降级
  - [contracts/intent-focus-prompt-contract.md](./contracts/intent-focus-prompt-contract.md)：step1/step2 提示词逐条规则、输入/输出 JSON schema、120 字截断、解析与白名单校验、示例
- 验证指南：[quickstart.md](./quickstart.md)
  - 三侧本地门禁命令（`admin-frontend` / `admin-backend` / `agent-backend`；`agent-frontend` 无改动）
  - 必测用例清单（组件/组合式/单测/集成/桩 LLM/旧数据夹具）
  - 手动与非交互验证场景（SOUL 配置→部署产物→LLM 模式成功/早退/失败/无澄清/记录字段/非 LLM 回归）

## Phase 2: Task Planning Approach

（由 `/speckit.tasks` 展开）建议任务顺序：

1. **规格修订同步**：更新 `spec.md` 字段名（`intent_focus_mode`）、016/031/036/027 口径与 `001` 契约索引；建立 039 契约文档。
2. **`admin-backend`**：`SoulDesign` 字段/校验/归一/物化 + 单测与集成。
3. **`admin-frontend`**：类型/默认值/常量/`cloneSoul`/`SoulEditor` 单选与说明文案 + 组件/组合式测试。
4. **`agent-backend` 基础数据层**：`soul.ts` 模式读取；`ontology-loader.ts` 的 `description` 与行为字段兼容；`types.ts` 可空分数与 `FocusMode`；记录/store/outcomes/record 字段与旧行兼容 + 单测。
5. **`agent-backend` LLM 策略模块**：`focus-llm.ts` 适配器、`prompts.ts`、`parse.ts`、`extract.ts`、`run.ts`（早退矩阵、调用次数、提示词/白名单/120 字截断）+ 单测。
6. **`agent-backend` 编排与共用尾部**：抽出 `run-tail.ts`（保证 Laya 行为不变），`runner.ts` 模式分流、无澄清、概念种子对象层、记录写入 + 单测/集成（桩 LLM）。
7. **契约、文档与回归**：同步契约文档与测试夹具；三侧本地门禁全绿；`quickstart.md` 验证步骤实际执行并记录结果。

### 测试与验证策略（对应 SC）

| SC | 验证方式 |
|---|---|
| SC-001 | admin 前端 `SoulEditor`/`useAgentDesign`/`AgentDesigner` 测试断言默认、切换、置灰保留、复制；admin 后端 `soul-design`/`agent-design`/`materialize`/集成测试断言保存校验、读取归一、物化四组合（开关 × 模式） |
| SC-002 | agent 单测断言 LLM 候选只来自本体技能、非本体技能不出现；mode=llm 时 Laya 客户端零调用（桩断言无调用）；依赖审查确认无新增包 |
| SC-003 | agent `prompts`/`parse` 单测断言 0~3 技能 / 0~10 概念约束文案、候选白名单、伪造/重复项丢弃、描述 120 字码点截断、超限防御截断、严格 JSON 解析 |
| SC-004 | agent `run`/`runner-llm` 单测覆盖早退矩阵（step1 空、候选概念空、聚焦概念空、非法 JSON、超时/失败）；断言返回 `EMPTY_RESULT`、无提示、无工具提示、`planEligible=false`、无澄清、记录含 `intent_focus_mode='llm'` 与原因；step3 行为与函数同空且概念非空时断言仅概念级聚焦成功（只追加概念对象提示、无工具提示/规划资格/发散、记录 `focused`、不写 `llm_no_capability`） |
| SC-005 | agent `extract`/`layers`/`runner-llm` 断言确定性规则、多概念函数、取数行为仅聚焦概念、对象层来源、无澄清事件/记录、分数全为 `null` |
| SC-006 | 复用共用尾部回归：Laya 与 LLM 路径共用 `run-tail.ts` + `composeFocusPrompt`/`buildFocusToolTips`/`runExpansionStage`；断言提示/卡片结构、`depth=0` 不发散、五元组格式不变 |
| SC-007 | agent `focus-llm` 适配器与 run 单测注入超时/抛错/中止/记录写入失败；断言回答路径不受影响、错误日志字段完整、不含用户原文/提示词；`record.spec` 断言落档失败不抛 |
| SC-008 | agent 既有 Laya 全量测试回归；record/store 旧行夹具回归（缺 `intent_focus_mode` 按 `non_llm`）；admin 旧设计 JSON 无字段回归 |
| SC-009 | 夹具兼容测试（旧 SOUL/旧 `intent-focus.jsonl`）+ `agent-frontend` 零改动核对；`git diff --stat` 检查接口 wire 无增删 |
| SC-010 | 在 `quickstart.md` 记录标注评测集（≥30 条）与实测结果：技能/概念 Precision/Recall、空结果率、P90 聚焦耗时、失败/早退原因分布；LLM 桩测试保证逻辑回归，人工标注集评测在实现完成后执行 |
| SC-011 | 各侧单命令门禁通过；覆盖率报告核对新增/改动模块 ≥80%；`check:lines`、`check:deps`、`check:contract` 通过 |

## 修订记录

- 2026-12-22：初稿（`/speckit.plan` 生成）。按现技术栈落位四侧改动；统一模式字段名 `intent_focus_mode`（设计态/SOUL/记录/日志同名同义，同步修订 `spec.md`）；登记 CT-1（LLM 两次语义调用属推理链路，超出 500ms P95 口径的既有例外）；明确 `runner.ts` 拆分与共用尾部抽取方案、`agent-frontend` 不改动与存量补测结论；产出 `research.md`、`data-model.md`、3 份契约与 `quickstart.md`。
