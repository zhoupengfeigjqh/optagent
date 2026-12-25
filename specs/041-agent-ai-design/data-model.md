# Data Model: 数字人 AI 生成（041-agent-ai-design）

> 本文件定义请求/事件/模型输出协议、模板字段的产出与兜底矩阵、校验修复矩阵与前端状态机。
> 所有字段名、默认值、范围与既有实现（`AgentDesignPayload`、`SoulDesign`、`SoulLimits`、`AgentScenario`、`KnowledgeSearchConfig`）保持逐字一致，不新增设计态字段。

## 1. 请求模型 `AgentAiDraftRequest`

| 字段 | 类型 | 必填 | 约束 | 说明 |
|---|---|---|---|---|
| `requirement` | `string` | 是 | 去空白后长度 10~2000 | 场景描述（核心需求）。超界 400 `VALIDATION_FAILED` |
| `name` | `string` | 否 | ≤64、`isSafeName`、不与既有数字人重名 | 用户指定名称；非法或已存在 → 409 `ADM_AGENT_NAME_TAKEN` |
| `expected_output` | `string` | 否 | ≤500 | 期望输出说明，供模型写入 `prompt_extra` |
| `style` | `string` | 否 | ≤200 | 回复风格，供模型写入 `prompt_extra` |
| `input_types` | `Array<'excel' \| 'image' \| 'text' \| 'none'>` | 否 | 去重；出现未知枚举 → 400；`none` 与其他值共存 → 400 | 用户输入数据类型（驱动场景块 `data_prep_dirs`/`data_prep_uploads`） |
| `preferred_resources` | `{ mcp_services?: string[]; skills?: string[] }` | 否 | 值必须存在于当前目录；不存在 → 400 `VALIDATION_FAILED`（`details` 列出未知值） | 用户显式勾选的能力，锁定纳入草稿并与模型选择合并 |
| `forbidden` | `string[]` | 否 | 去重；单条 ≤100 字符；最多 20 条 | 用户指定的禁止事项（进入 `soul.forbidden`） |
| `switches` | `{ intent_focus?: boolean; input_rewrite?: boolean; term_normalize?: boolean; task_planning?: boolean; next_action_hints?: boolean }` | 否 | 布尔；缺省取 `false` | 高级开关；`true` 才生效（AI 不自行开启）；归一规则见 §5 |

其他约束：未知顶层字段忽略（沿用本项目宽松入参口径）；类型不符（如 `requirement` 为数字）→ 400 `VALIDATION_FAILED`。
单一事实源：请求字段约束以 `contracts/admin-agent-ai-draft.md` §1 为准，本表与其保持一致；如出现冲突，以契约为准并在 `spec.md` 修订记录登记。

## 2. 响应事件（SSE）

| 事件 | 数据形态 | 说明 |
|---|---|---|
| `step` | `{ step: 'parse' \| 'match' \| 'soul' \| 'capabilities' \| 'validate'; status: 'start' \| 'done' \| 'failed'; message: string }` | 五步必须按顺序至少各一对 `start`/`done`；任一步失败时发 `status:'failed'` 后发 `error` 并关闭流 |
| `soul_delta` | `{ field: 'intro' \| 'welcome' \| 'mission' \| 'capability_tags' \| 'forbidden' \| 'prompt_extra' \| 'starters'; delta: unknown }` | 每字段仅发一次整段值（`capability_tags`/`forbidden`/`starters` 为数组，其余为字符串）；前端按字段整段赋值（不累加）；分片不在本版本范围（见契约 §3.2） |
| `draft` | `{ draft: AgentDesignPayload; warnings: AgentAiWarning[] }` | 终态之一（成功）；`draft` 与 `AgentDesignPayload` 同形（不含 `code`/`revision`/`abnormal*`/`updated_at`） |
| `error` | `{ error: { code: string; message: string; details?: unknown } }` | 终态之一（失败）；`error` 形态与全局错误信封内层一致 |

流以 `event: draft` 或 `event: error` 后的连接关闭为结束；期间服务端每 10s 发送 `: keep-alive\n\n` 注释行（客户端忽略）。

## 3. 模型输出协议 `AgentAiModelOutput`（模型必须输出的 JSON）

```json
{
  "name": "可选：建议的数字人名称",
  "intro": "≤100 字角色简介",
  "welcome": "≤100 字首屏欢迎语",
  "mission": "≤4000 字主要使命",
  "capability_tags": ["≤20 字的标签"],
  "forbidden": ["≤100 字的禁止事项"],
  "prompt_extra": "≤4000 字补充说明",
  "starters": [{ "prompt": "≤150 字开场问题" }],
  "resources": {
    "mcp_services": ["目录内 MCP 服务 name"],
    "skills": ["目录内技能 name"],
    "ontologies": ["目录内「场景名/本体名」"],
    "knowledge_bases": ["目录内知识库 name"]
  }
}
```

- 模型只允许输出以上字段；`starters` 不带 `tools`；`resources` 只能取提示词白名单内的值。
- 服务端解析：取 `choices[0].message.content` → 去首尾空白 → 若为 ```json 围栏则剥壳 → 提取首个平衡 JSON 对象 → `JSON.parse` → 结构校验（字段类型）。
- 不可解析 / 缺 `intro`、`welcome`、`mission` / 类型错误 → 失败 `ADM_AGENT_AI_INVALID_OUTPUT`（不做静默兜底）。
- 可缺失且走缺省兜底的：`name`、`capability_tags`、`forbidden`、`prompt_extra`、`starters`、`resources.*`。

## 4. 最终草稿字段产出与兜底矩阵

> `W` = `AgentAiWarning.code`。所有由 AI/规则补齐或修改的项必须有一条 warning。

| 草稿字段 | 产出方 | 规则 / 来源 | 兜底或纠正 | W |
|---|---|---|---|---|
| `name` | 规则（用户优先，模型建议其次） | 用户 `name` 原样；否则模型 `name` 经 `isSafeName`；否则需求提炼名 | 需求提炼：去空白与句末标点取前 12 字 + 「数字人」，逐项清洗 `/` `\` `..` 控制字符且 ≤64；空则「智能助手数字人」；重名追加 `-2`… | `auto_named` / `name_deduplicated` |
| `soul.intro` | 模型 | ≤100 | 超长裁剪（保留前 99 + `…`） | `field_truncated` |
| `soul.welcome` | 模型 | ≤100 | 同上 | `field_truncated` |
| `soul.starters` | 模型 | 0~4 条，每条 `prompt` ≤150；`tools` 恒 `[]` | 超过 4 条裁剪；单条超长裁剪；模型给出 0 条时补 2 条通用开场问题（见下） | `field_truncated` / `default_starters` |
| `soul.mission` | 模型 | ≤4000 | 超长裁剪 | `field_truncated` |
| `soul.capability_tags` | 模型 | 单条 ≤20；去重；最多 20 条 | 为空 → `['业务分析']`；超长裁剪；重复去重 | `default_capability_tags` / `field_truncated` |
| `soul.forbidden` | 用户 + 模型 | 用户 `forbidden` ∪ 模型生成；单条 ≤100；最多 20 条；去重 | 合并后为空 → `['不要编造数据', '不要未经同意修改数据']` | `default_forbidden` |
| `soul.prompt_extra` | 模型（+ 规则追加） | ≤4000；若不含"不要编造"类约束则追加固定句 `仅依据工具返回结果作答；无法回答时直接说明，不要编造。`（以换行拼接） | 追加后超限先裁剪模型文本再拼；模型为空时即为该固定句 | `default_prompt_constraint` |
| `soul.next_action_hints` | 请求 `switches`（默认 false） | 归一：见 §5 | 互斥时置 false；依赖时补 `intent_focus=true` | `switch_conflict_fixed` / `switch_dependency_fixed` |
| `soul.next_action_hints_count` | 默认常量 | 恒 `3`（`SOUL_LIMITS.nextActionHintsDefault`） | — | — |
| `soul.intent_focus` | 请求 `switches`（默认 false） | 归一：见 §5 | 子开关为真时自动补 `true` | `switch_dependency_fixed` |
| `soul.intent_focus_depth` | 默认常量 | 恒 `0`（`SOUL_LIMITS.focusDepthDefault`） | — | — |
| `soul.intent_focus_mode` | 默认常量 | 恒 `'non_llm'`（`INTENT_FOCUS_MODE_DEFAULT`） | — | — |
| `soul.input_rewrite` | 请求 `switches`（默认 false） | 归一：见 §5 | — | — |
| `soul.term_normalize` | 请求 `switches`（默认 false） | 归一：见 §5 | — | — |
| `soul.task_planning` | 请求 `switches`（默认 false） | 归一：见 §5 | 与 `next_action_hints` 同开时保留自身 | — |
| `mcp_services` | 用户预选 ∪ 模型选择，白名单过滤 | 目录 `mcp_services[].name` | 越界剔除 `resource_pruned`；两者均为空且需求未提及 → `resource_unmatched`；去重 | 同上 |
| `skills` | 同上 | 目录 `skills[].name` | 同上 | 同上 |
| `ontologies` | 同上 | 目录 `metadata.scenario_name + '/' + metadata.ontology_name` | 同上 | 同上 |
| `knowledge_bases` | 同上 | 目录 `knowledge_bases[].name` | 同上 | 同上 |
| `knowledge_search` | 默认常量 | 恒 `{ mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 }` | — | — |
| `scenario.scenario` | 规则 | 最终 `name` 去掉尾部「数字人」→ 清洗（`/` `\` `..` 控制字符）→ ≤64 | 为空 → 「业务场景」 | — |
| `scenario.data_prep_dirs` | 规则 | `['算法规则']`（预定义） + 当 `input_types` 含 `excel`/`image`/`text` 时追加 `${场景名}数据`（清洗、去重、`isSafeName`） | — | — |
| `scenario.data_prep_fields` | 规则 | 恒 `{}` | — | — |
| `scenario.data_prep_uploads` | 规则 | 仅对追加的数据目录：`excel → ['.xlsx','.xls']`、`image → ['.png','.jpg','.jpeg']`、`text → ['.txt','.csv']`（并集去重，均在 `DATA_PREP_UPLOAD_EXTS` 内） | 无数据类型 → `{}` | — |

说明：
- `default_starters` 的 2 条通用开场问题（仅在模型未给出时使用）：
  1. `请帮我分析我上传的文件。`
  2. `你能提供哪些帮助？请列出你的主要能力。`
- `starters[].tools` 恒为 `[]`，管理员可在设计器绑定；不自动绑定可避免引用未挂载/不存在工具导致保存期 `readStarters` 拒绝。
- 能力标签/禁止事项的"最多 20 条"沿用 `SOUL_LIMITS.listItems`。
- 模型选择资源为空但用户预选非空时，不产生 `resource_unmatched`。
- 目录白名单中的 `builtin_tools` 仅作模型上下文参考，不进入草稿任何字段（`draft` 无内置工具字段）；`builtin_tools_error` 非空不影响生成与草稿结构。

### Warning 实体 `AgentAiWarning`

```ts
interface AgentAiWarning {
  code:
    | 'auto_named'
    | 'name_deduplicated'
    | 'default_forbidden'
    | 'default_prompt_constraint'
    | 'default_capability_tags'
    | 'default_starters'
    | 'resource_unmatched'
    | 'resource_pruned'
    | 'switch_conflict_fixed'
    | 'switch_dependency_fixed'
    | 'field_truncated';
  field?: string;     // 相关字段名（如 'soul.intro'、'mcp_services'）
  message: string;    // 可读中文说明，直接用于结果预览
  details?: unknown;  // 可选结构化细节（如被剔除的资源值数组）
}
```

## 5. 开关归一跳板（生成期，落进草稿）

输入：`switches`（缺省全 false）+ 默认 `intent_focus=false`。

1. 若 `task_planning && next_action_hints` → `next_action_hints = false`；warning `switch_conflict_fixed`（保留 `task_planning`，与物化期"规划优先"口径一致）。
2. 若（`task_planning || next_action_hints || input_rewrite || term_normalize`）且 `intent_focus === false` → `intent_focus = true`；warning `switch_dependency_fixed`。
3. `next_action_hints_count = 3`、`intent_focus_depth = 0`、`intent_focus_mode = 'non_llm'`。

结果恒满足保存期 `normalizeSoulDesign` 的布尔校验（无互斥对；子开关依赖已满足）。

## 6. 校验与修复矩阵

| 类别 | 触发 | 动作 | 结果 |
|---|---|---|---|
| 超长裁剪 | 任一内容字段超 `SOUL_LIMITS` | 截断到上限：文本保留 `上限-1` 字 + `…`；数组保留前 N 项（`capability_tags`/`forbidden` 取前 20 项，`starters` 取前 4 条，单条超长同文本规则） | 继续；W `field_truncated` |
| 目录外引用剔除 | 模型选择的资源值不在白名单 | 从结果中移除该项 | 继续；W `resource_pruned` |
| 开关归一 | §5 两条 | 修改开关值 | 继续；W |
| 场景键/扩展名不合法 | 追加目录名清洗后仍非法 | 丢弃该目录及其 uploads 配置 | 继续（实际规则保证不触发，作为防御） |
| 无法解析/缺必填/类型错误 | 模型输出非 JSON、缺 `intro`/`welcome`/`mission`、字段类型不符 | 不修复 | 失败 `ADM_AGENT_AI_INVALID_OUTPUT` |
| 最终整份校验失败 | 复用的保存同源校验（`validateAgentInput` / `normalizeSoulDesign` / `normalizeScenario`）报错 | 不修复（说明前面的规则遗漏） | 失败 `ADM_AGENT_AI_INVALID_OUTPUT`（`details` 带校验消息） |

**保存同源校验**：草稿构建后调用 `validateAgentInput(draft, { index, takenNames })`（`agent-design.ts` 已导出）与 `normalizeScenario`/`normalizeSoulDesign`；确保"生成通过 ⇒ 可以直接走 POST/PUT 保存"。名称占用（`takenNames`）在名称推导阶段已避开；采用后用户若改名不在本特性范围（设计器名称只读）。

## 7. 前端状态模型（`useAgentAiDraft`）

```ts
type AiDesignMode = 'ai' | 'manual';                       // 弹窗模式（默认 'ai'）
type AiDesignPhase = 'form' | 'generating' | 'result' | 'error';

interface AiDesignState {
  mode: AiDesignMode;
  phase: AiDesignPhase;
  catalog: {
    status: 'idle' | 'loading' | 'ready' | 'error';
    error: string | null;
    mcpServices: McpServiceListItem[];
    skills: SkillListItem[];
    ontologies: OntologyCandidate[];
    knowledgeBases: KnowledgeListItem[];
  };
  form: {
    requirement: string;
    name: string;
    expectedOutput: string;
    style: string;
    inputTypes: Array<'excel' | 'image' | 'text' | 'none'>;
    preferredMcp: string[];
    preferredSkills: string[];
    forbidden: string[];
    switches: { intent_focus: boolean; input_rewrite: boolean; term_normalize: boolean; task_planning: boolean; next_action_hints: boolean };
  };
  progress: {
    steps: Array<{ step: AgentAiStep; status: 'pending' | 'running' | 'done' | 'failed'; message: string }>;
    streamed: Partial<Pick<SoulDesign, 'intro' | 'welcome' | 'mission' | 'capability_tags' | 'forbidden' | 'prompt_extra' | 'starters'>>;
  };
  result: { draft: AgentDesignDraft | null; warnings: AgentAiWarning[] } | null;
  error: { code: string; message: string } | null;
}
```

状态转移：
- `form --提交校验通过--> generating --draft 事件--> result`
- `generating --error 事件/流异常/超时--> error`；`generating --取消/关闭--> form`（丢弃一切中间态）
- `result --重新生成--> generating`；`result --返回修改--> form`（保留表单值）；`result --采用--> emit confirm(prefill)` 并关闭弹窗
- `error --重试--> generating`；`error --返回修改--> form`

持有者：
- 状态：`useAgentAiDraft`（`admin-frontend/src/composables/useAgentAiDraft.ts`），内部持有 `AbortController`；组件卸载/弹窗关闭时 `abort()`。
- 展示组件：`CreateAgentDialog.vue`（壳：模式页签、阶段切换、底部操作、提交/采用 emit）、`AiDesignForm.vue`、`AiDesignProgress.vue`、`AiDesignResult.vue`。
- 采用时 `draft` 深拷贝一次交给父级。

## 8. 一致性、无副作用与并发

- 生成端点不写任何存储：`ctx.agents.names()`/目录快照只读；`POST/PUT /api/admin/agents` 才落库（由设计器保存触发）。
- 单请求独立状态；模型调用以 `AbortController` 绑定连接关闭；同一次生成使用同一目录快照。
- 同管理员重复提交由前端在 `generating` 阶段禁用按钮 + footer 仅保留「取消生成」；服务端不引入额外限流状态（无共享可写状态）。
- 名称唯一性判断基于 `ctx.agents.names()`；极端并发下（两人同时保存同名）由既有保存路径的 `ADM_AGENT_NAME_TAKEN` 兜底。
