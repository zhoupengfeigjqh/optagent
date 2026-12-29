# Data Model: 意图聚焦 LLM 模式（非 LLM / LLM 双模式）

**Feature**: 039-intent-focus-llm-mode | **Date**: 2026-12-22

本文件定义本特性的持久化字段、运行期配置投影、核心领域类型、校验/归一矩阵与记录结构。接口格式见 `contracts/`，提示词与解析契约见 `contracts/intent-focus-prompt-contract.md`。

## 1. 共享枚举与命名

| 业务概念 | 字段名 | 类型 | 取值 | 缺省 |
|---|---|---|---|---|
| 意图聚焦模式 | `intent_focus_mode` | `'non_llm' \| 'llm'` | `non_llm` = 当前 Laya 模式；`llm` = LLM 聚焦模式 | `'non_llm'` |

- 同一名称与同一枚举贯穿：设计态 `soul.intent_focus_mode`、部署 `SOUL.md` frontmatter、运行期 `SoulMeta.intentFocusMode`、日志字段、`intent-focus.jsonl` 记录顶层字段。
- 显示文案：`非 LLM 聚焦` / `LLM 聚焦`。
- TypeScript 类型（两侧各自定义同一字面量联合，值完全一致）：
  ```ts
  export type IntentFocusMode = 'non_llm' | 'llm';
  ```

## 2. 管理端设计态（`AgentDesignDocument.soul`）

存储位置：`admin-backend/.platform-data/agents/{name}.json`（`PlatformStore`，既有 `revision` 乐观锁）。

### 2.1 新增字段

| 字段 | 类型 | 必填（请求） | 缺省 | 说明 |
|---|---|---|---|---|
| `soul.intent_focus_mode` | `'non_llm' \| 'llm'` | 否（缺省 `non_llm`） | `'non_llm'` | 数字人级意图聚焦模式；仅在 `soul.intent_focus === true` 时有运行期意义，关闭时保留值 |

响应恒包含该字段（读取归一后始终有值）。

### 2.2 保存期校验（拒绝式）

| 字段/输入 | 规则 | 结果 |
|---|---|---|
| `intent_focus_mode` 缺失 | 接受 | 保存为 `'non_llm'` |
| `intent_focus_mode === 'non_llm'` 或 `'llm'` | 接受 | 原值保存 |
| `intent_focus_mode` 为 `null` / 其它字符串 / 数字 / 布尔 / 对象 / 数组 | 拒绝 | `400 VALIDATION_FAILED`（不隐式转换、不静默归一） |
| `intent_focus === false` 且模式为 `'llm'` | 接受 | 设计态保留 `'llm'`，部署不物化 |

不新增错误码；复用既有 `VALIDATION_FAILED` 与统一错误信封 `{ error: { code, message, details? } }`。

### 2.3 读取期归一（收敛式）

`AgentDesignService.withSoulDefaults` 对存量/手改文档归一：

| 输入异常 | 归一结果 |
|---|---|
| `intent_focus_mode` 缺失 | `'non_llm'` |
| `intent_focus_mode` 非字符串 / 非枚举 | `'non_llm'` |
| 旧文档无 `soul` 结构（legacy） | 走 `fromLegacySoul`，默认 `'non_llm'` |

归一结果写回响应（`GET /api/admin/agents/:name` 与列表内部使用）；下一次保存按保存期规则校验。

### 2.4 创建 / 更新 / 复制 / 脏检查

- **创建**：前端 `emptySoulDesign()` 带 `intent_focus_mode: 'non_llm'`（与后端 `emptySoulDesign()` 同形，避免脏检查误报）。
- **更新**：整份设计提交，包含 `soul.intent_focus_mode`。
- **复制（`resetToCopy`）**：前端 `cloneSoul` 显式复制 `intent_focus_mode`，避免共享引用/丢字段。
- **脏检查**：既有 `JSON.stringify(toDraft(saved)) !== JSON.stringify(draft)` 自动纳入新字段。
- **界面行为**：`SoulEditor.vue` 在配置区**始终渲染**「意图聚焦模式」原生单选组（子组件 `IntentFocusModeField.vue`）；`disabled = soul.intent_focus !== true`；关闭意图聚焦时控件可见但置灰、值保留不清空，重新开启恢复可编辑与原值。

### 2.5 部署物化（`SOUL.md` frontmatter）

物化规则（`renderSoulMd`）：

| `intent_focus` | `intent_focus_mode` | frontmatter |
|---|---|---|
| `false` / 缺省 | 任意 | 不写 `intent_focus`、不写 `intent_focus_mode` |
| `true` | `'non_llm'` / 缺省 | 写 `intent_focus: true`，不写 `intent_focus_mode` |
| `true` | `'llm'` | 写 `intent_focus: true` 与 `intent_focus_mode: llm` |

说明：与同区 `input_rewrite` / `term_normalize` / `task_planning` 一致，仅"开启且非缺省模式"才落键；存量 `non_llm` 数字人部署产物字节不变。

## 3. 运行端 SOUL 读取

`agent-backend/src/domain/soul.ts`：

| 字段 | 说明 |
|---|---|
| `SoulMeta.intentFocusMode` | `IntentFocusMode`，`emptySoulMeta()` 缺省 `'non_llm'` |
| `parseSoulMeta` | 读取 `record.intent_focus_mode`：仅严格等于 `'llm'` 时为 `'llm'`，其余（缺失/非字符串/其它值）为 `'non_llm'`（收敛式、fail-safe） |
| `intentFocusMode(optAgentRoot, userId, agentName, logger?)` | 按文件签名缓存读取（复用 `readSoulField`）；读失败按 `'non_llm'` 并走限流告警 |
| 生效条件 | 仅 `isIntentFocusEnabled(...) === true` 时模式生效；意图聚焦关闭时零副作用 |

- `SOUL.md` 手工改坏不影响打开/对话：最坏回落 `non_llm`。
- 模式变更需重新部署生效（SOUL 文件由部署目录整体替换）。

### 3.1 运行门禁顺序（D11 / D12）

`IntentFocusRunner.judge` 与配置解析的固定顺序：

1. `isEnabled(...) === false` → 直接返回 `EMPTY_RESULT`（不读 SOUL/不写记录，零副作用）。
2. 读取 `intent_focus_mode = getMode(userId, agentName)`（缺省/非法/读失败均为 `'non_llm'`）。
3. `skip === true` → 写 `skipped` 记录（带 `intent_focus_mode`）→ 返回 `EMPTY_RESULT`。
4. `intent_focus_mode === 'llm'`：**不检查** Laya `client`/`base_url`，也**不因缺少 `intent_focus` 配置块判 `unconfigured`**；公共参数缺省 `timeout_ms=30000`、`rewrite_keywords` 缺省为空（rewrite 不触发），继续技能/本体加载、无技能短路、rewrite 与 LLM 步骤编排。
5. `intent_focus_mode === 'non_llm'`：保持现状——缺 `config` 或 Laya `client` → 写 `unconfigured` 记录（带 `intent_focus_mode='non_llm'`）→ 返回空结果；否则走既有 Laya 判分/阈值/澄清链路。

`resolveIntentFocus`（`config.ts`）允许 `intent_focus` 配置块及 `base_url` 缺省：`non_llm` 模式构造 Laya client 时才校验 `base_url`（缺失按 `client` 缺省走 `unconfigured` 降级）；纯 LLM 部署不因缺少 Laya 配置导致启动失败。

## 4. 本体数据模型扩展

### 4.1 类型变化（`agent-backend/src/domain/intent-focus/types.ts`）

```ts
export interface OntologyConcept {
  name: string;
  title: string;
  /** 概念描述；缺失为空串（step2 提示词辅助字段，按 120 字码点截断） */
  description: string;
}

export interface OntologyBehavior {
  name: string;
  title: string;
  description: string;
  opType: string | null;
  /** 所属概念名；兼容读取 ontology.yaml 的 `concept` 与 `related_concept` 字段 */
  concept: string | null;
}
```

- `CapabilityDecision.score: number | null`（原为 `number`）。
- `FunctionDecision.score: number | null`（原为 `number`）。
- 既有 `SkillDecision.score`、`FocusCapability.score`、`FocusDomain.score` 已可空，不变。
- `FocusOrigin` 枚举不变（`judged | rule | user`）；LLM 选中的技能/概念/行为/函数记 `judged`，由函数派生的取数行为记 `rule`。

### 4.2 解析规则（`ontology-loader.ts`）

| 字段 | 读取规则 | 缺失/非法时 |
|---|---|---|
| `concepts[].description` | `normalizeText(record.description) ?? ''` | 空串（概念仍为候选） |
| `concepts[].title` | `normalizeText(record.title) ?? name`（既有） | `name` |
| `behaviors[].concept` | `normalizeText(record.concept) ?? normalizeText(record.related_concept)` | `null` |
| `functions[].related_concepts` | 既有 `normalizeList` | `[]` |
| 读取时机 | 概念始终随本体索引解析；LLM 模式 0 阶也使用 `concepts[]`；关系仍在发散 `depth > 0` 时使用 | — |

索引缓存：复用 `loadOntologyIndex` 按数字人目录签名缓存，双模式共享。

## 5. LLM 模式核心领域模型

### 5.1 候选与选择（`domain/intent-focus/llm-focus/types.ts`）

```ts
export interface SkillPromptCandidate {
  name: string;
  description: string; // 截断 120 码点
  ontology_id: string;
  ontology_name: string;
  scenario_name: string | null;
}

export interface ConceptPromptCandidate {
  ontology_id: string;
  ontology_name: string | null;
  name: string;
  title: string;
  description: string; // 截断 120 码点
}

export interface FocusedConceptRef {
  ontologyId: string;
  name: string;
}

export interface LlmFocusSelection {
  skills: SkillDecision[];                 // 仅本体技能候选，score=null，selected/reason 标记
  selectedSkillCandidates: SkillCandidate[];
  concepts: FocusedConceptRef[];           // 按 LLM 返回顺序，已白名单校验去重
  behaviors: CapabilityDecision[];         // step3 确定性提取，score=null，index=顺序号
  functions: FunctionDecision[];           // step3 确定性提取，score=null，relatedConcepts 保留原值
  conceptQueries: ConceptQueryDecision[];  // 仅按聚焦概念派生
  conceptOnly: boolean;                    // 行为/函数均为空（仅概念级聚焦）时为 true
  selectedOntologies: OntologyDefinition[];
  warnings: string[];
}

export type LlmFocusEarlyExit =
  | { kind: 'empty'; reason: 'llm_no_skill' | 'llm_no_concept_candidates' | 'llm_no_concept' }
  | { kind: 'degraded'; reason: 'llm_skill_failed' | 'llm_concept_failed' | 'llm_bad_json' | 'llm_aborted' | 'llm_budget_exhausted'; detail?: string };
```

### 5.2 step1/step2 请求与响应（LLM 端口）

```ts
export interface FocusLlmRequest {
  systemPrompt: string;
  messages: Array<{ role: 'user'; content: string }>;
  model?: ModelSelection;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface FocusLlm {
  complete(req: FocusLlmRequest): Promise<string>;
}
```

- 适配器 `infra/focus-llm.ts`：`streamChat({ systemPrompt, messages, tools: [], thinking: false, signal })` 聚合 `content_delta`；错误分类：`llm_failed` / `timeout` / `aborted`；无请求 model 用默认 provider，有 `model` 无 `providerFor` 直接失败（不静默换模型）。
- 提示词消息恒为 1 条 user 消息，内容为 `JSON.stringify(payload)`。

### 5.3 提示词输入/输出形状（与契约一致）

**step1 输入**：

```json
{
  "query": "<focusState，尾部 200 字>",
  "skills": [
    {
      "name": "raw-material-inventory",
      "description": "<截断 120 码点>",
      "ontology_id": "1",
      "ontology_name": "原材料采购和库存",
      "scenario_name": "生产调度"
    }
  ]
}
```

**step1 输出**：`{ "skills": ["<skill name>", ...] }`（0~3 个；仅候选白名单内、去重、保序；超限防御性截断到 3）。合法空数组 → `llm_no_skill`；JSON/结构非法 → `llm_bad_json`。

**step2 输入**：

```json
{
  "query": "<focusState>",
  "ontologies": [
    {
      "ontology_id": "1",
      "ontology_name": "原材料采购和库存",
      "concepts": [
        { "name": "PurchaseRecord", "title": "采购记录", "description": "<截断 120 码点>" }
      ]
    }
  ]
}
```

**step2 输出**：`{ "concepts": [{ "ontology_id": "1", "name": "PurchaseRecord" }] }`（0~10 个；`(ontology_id, name)` 必须在候选白名单内、去重、保序；超限防御性截断到 10）。候选概念集合为空 → 不调 LLM，`llm_no_concept_candidates`；合法空/全部非法 → `llm_no_concept`。

### 5.4 step3 确定性提取规则

输入：聚焦概念集合 `S = { (ontologyId, conceptName) }`、step1 选中技能关联本体（按 `ontologyId` 合并去重）。

| 对象 | 规则 | 产出顺序 |
|---|---|---|
| 行为 | `(behavior.ontologyId, behavior.concept) ∈ S` | 本体枚举顺序 → `behaviors[]` 原序；按 `(ontologyId, name)` 去重 |
| 函数 | `function.ontologyId` 匹配且 `relatedConcepts ∩ S_names ≠ ∅`（同本体比较） | 本体枚举顺序 → `functions[]` 原序；按 `(ontologyId, name)` 去重 |
| 取数行为 | `resolveConceptQueries(聚焦函数映射，selectedOntologies，直接行为)`；映射中的 `relatedConcepts` 先过滤为只保留 `S` 中的聚焦概念；`relatedConcepts` 原值仍保留在 `FunctionDecision` 与记录中 | 既有 `resolveConceptQueries` 顺序 |

- 行为 `concept === null` 或函数 `relatedConcepts = []`：不命中（不入选）。
- 多概念函数：只要交集非空即入选；对象层只加入属于 `S` 的概念。
- step3 行为集合与函数集合同时为空且聚焦概念 `S` 非空 → **仅概念级聚焦成功**（`conceptOnly=true`）：不早退，不进入行为/函数发散；只把 `S` 的概念对象追加为辅助提示词（规则见 §5.4.1）；`toolTips=[]`、`planEligible=false`；记录 `disposition='focused'`、`reason=null`、`concepts` 为聚焦概念、`behaviors`/`functions` 为空。
- 仅行为或函数一侧为空（另一侧非空）→ 按原有完整流程继续。

#### 5.4.1 仅概念级聚焦提示词

- 数据：step2 聚焦概念（按返回顺序、去重）+ 所属本体定义；字段取本体 `concepts[]` 的 `name`、`title`、`description`。
- 格式（追加到 agent 系统提示词；不调用额外 LLM）：

```text
［聚焦参考］以下为本轮聚焦到的本体概念对象，仅作背景知识，不是工具清单；可调用工具仍以工具清单为准。

知识领域：本体 订单排程（ontology_id=order-scheduling）
- 订单（Order）：订单概念，表示客户下达的生产订单

使用要求：
1. 回答与选择工具时，优先结合上述概念对象理解用户问题中的业务对象与范围。
2. 上述条目只是概念背景，不是可调用工具；不得把概念名当作工具名调用。
```

- 按本体分组（组顺序为概念首次出现顺序），概念行 `- 标题（name）`，有描述时追加 `：描述`；描述按 120 码点截断；总长度超过上限时从尾部丢弃概念条目（`prompt_truncated=true`）。
- 不输出技能/领域标题、行为、函数、图路径与工具提示；记录 `prompt` 为该提示词，日志 `intent-focus.done` 带 `concept_only: true`。

### 5.5 模式状态流转

```text
isEnabled=false ──▶ EMPTY_RESULT（不读 SOUL/不写记录，既有零副作用）
skip=true ───────▶ 写记录(skipped, intent_focus_mode) ──▶ EMPTY_RESULT
mode=non_llm ────▶ 既有 Laya 链路（仅记录新增 intent_focus_mode='non_llm'）
mode=llm
  ├─ 配置/基线短路（无技能 / 无可聚焦本体技能）
  ├─ rewrite（若开启）→ focusState
  ├─ step1 选技能
  │    ├─ 无可用候选（仅非本体技能/本体不匹配）→ 短路空结果
  │    ├─ 合法空/全部非法 → empty(llm_no_skill)
  │    └─ LLM 失败/超时/非法 JSON/中止 → degraded(llm_*)
  ├─ step2 候选概念为空 → empty(llm_no_concept_candidates)（不调 LLM）
  ├─ step2 选概念
  │    ├─ 合法空/全部非法 → empty(llm_no_concept)
  │    └─ 失败/超时/非法 JSON/中止 → degraded(llm_*)
  ├─ step3 确定性提取
  │    ├─ 行为与函数同时为空（概念非空）→ 仅概念级聚焦：概念对象提示，toolTips=[]、planEligible=false
  │    └─ 否则 → 共用尾部（概念种子对象层；跳过澄清；发散 depth=0 跳过；提示/卡片/落档/返回）
  └─ 仅概念级聚焦：落档 focused（concepts 非空、behaviors/functions 为空）；不发散、不触发任务规划/澄清
```

所有早退/降级写一条记录（含 `intent_focus_mode='llm'`、`disposition`、`reason`、`error`（如有）、已完成步骤的技能/概念等可得数据），返回统一 `EMPTY_RESULT`。

## 6. 聚焦记录（`intent-focus.jsonl`）

存储位置：线程目录 `.opt-agent/users/{uid}/agents/{agent}/threads/{threadId}/intent-focus.jsonl`（既有 `IntentFocusStore`，追加、滚动 200 行或 256KB 保留最近 100 行，只写不读；写入失败只告警不影响对话）。

### 6.1 类型扩展（`store.ts`）

```ts
export interface IntentFocusRecord extends RewriteFocusRecord {
  // ...既有字段不变
  /** 本行产生时的聚焦模式；新写入恒有值，旧行缺键读取时按 'non_llm' 解读 */
  intent_focus_mode?: IntentFocusMode;
  // ...
}

export interface FunctionFocusRecord {
  name: string;
  title: string;
  ontology_id: string;
  ontology_name: string | null;
  /** LLM 模式为 null；非 LLM 模式为数值 */
  score: number | null;
  related_concepts: string[];
}
```

- `RECORD_SCHEMA_VERSION` 保持 `2`（增量字段不触发 v1→v2 迁移；`normalizeRecord` 行为不变）。
- 新写入行（`store.append` 补齐缺省值，与 `REWRITE_RECORD_DEFAULTS` 同范式）：`skipped`、`unconfigured`、`focused`、`empty`、`degraded` 全部携带合法 `intent_focus_mode`；runner 每条路径显式传入当前真实模式（`skip` 与 `unconfigured` 路径同样先读取模式），`store.append` 仅在调用方漏传时兜底 `'non_llm'`；`isEnabled=false` 沿用既有零副作用不写行。
- 旧行缺 `intent_focus_mode`：读取/分析口径视为 `'non_llm'`；类型上字段为可选（读模型），另提供读取 helper（或直接 `record.intent_focus_mode ?? 'non_llm'`）统一缺省，不回写、不迁移。
- `skills[]`：LLM 模式列出本轮 step1 候选本体技能（`score: null`，`selected` 标记，`reason` 为 `llm_selected` / `llm_not_selected`）；非本体技能不出现。非 LLM 模式记录含全部既有技能判定，不变。
- `concepts[]`：LLM 模式为 step2 聚焦概念（`direction='self'`, `hop=0`, `origin='judged'`）+ 上游发散概念；`origin` 字段保持既有类型。
- `behaviors[]` / `functions[]`：step3 结果 + 取数行为 + 上下游发散；`score` 在 LLM 模式为 `null`。
- `layers`：成功时包含三层快照；LLM 模式 `objects` 来自 step2 聚焦概念（及上游发散概念），`capabilities[].score` 可空；仅概念级聚焦时 `capabilities` 为空数组、`objects` 为聚焦概念。
- 仅概念级聚焦：`disposition='focused'`、`reason=null`、`concepts` 为聚焦概念（`direction='self'`）、`behaviors`/`functions`/`tool_tip_behaviors` 为空、`prompt` 概念对象提示词、`prompt_truncated` 反映概念提示词裁剪、无 `clarification` 字段；日志 `intent-focus.done` 默认 `stage='prompt'`、`reason=null` 并带 `concept_only: true`。
- `clarification`：LLM 模式不写该键。
- `model`：LLM 模式记录实际生效模型名，**固定为非空字符串**：请求携带 `ModelSelection.model` 时写该值，未指定时统一写 `'default'`（`ModelSelection.model ?? 'default'`）；非 LLM 模式保持 Laya `config.model`（类型仍 `string | null` 兼容旧行与既有缺省）。测试锁定 LLM 模式 `model` 恒为字符串且只在未指定时为 `'default'`。

### 6.2 早退 / 降级原因码

| 条件 | `disposition` | `reason` | 是否调 LLM |
|---|---|---|---|
| 意图聚焦关闭 | 不写记录（既有） | — | 否 |
| 跳过（预设动作/guidance/显式 skill） | `skipped` | `skip:preset_action`（既有） | 否 |
| 无技能 | `empty` | `no_skills`（既有） | 否 |
| 无可聚焦技能（LLM 模式下含仅非本体技能） | `empty` | `no_focusable_skills`（既有） | 否 |
| step1 合法空 / 全部非法 | `empty` | `llm_no_skill` | 是（step1） |
| step2 候选概念集合为空 | `empty` | `llm_no_concept_candidates` | 否（step2 未发起） |
| step2 合法空 / 全部非法 | `empty` | `llm_no_concept` | 是（step1+2） |
| LLM 调用失败 / 结构非法 | `degraded` | `llm_skill_failed` / `llm_concept_failed` / `llm_bad_json` | 是 |
| 用户中止 | `degraded` | `llm_aborted` | 是 |
| 预算耗尽（剩余预算不足） | `degraded` | `llm_budget_exhausted` | 否/部分 |

> 说明：`llm_bad_json` 按所在步骤也可细分记录于 `error`/日志 stage；`disposition` 语义沿用 016/036：`empty` 为合法无命中、`degraded` 为调用/解析失败。`below_threshold` 仅保留给非 LLM 模式。step3 行为与函数同时为空且概念非空时**不早退、不产生 `llm_no_capability`**：记录 `disposition='focused'`、`reason=null`、`concepts` 为聚焦概念、`behaviors`/`functions` 为空、`prompt` 为仅概念对象提示词。

### 6.3 合并记录示例（LLM 模式核心字段）

```json
{
  "schema_version": 2,
  "intent_focus_mode": "llm",
  "disposition": "focused",
  "reason": null,
  "model": "default",
  "skills": [
    {
      "name": "raw-material-inventory",
      "description": "...",
      "is_ontology": true,
      "ontology_id": "1",
      "score": null,
      "selected": true,
      "reason": "llm_selected"
    }
  ],
  "concepts": [
    {
      "name": "PurchaseRecord",
      "title": "采购记录",
      "ontology_id": "1",
      "ontology_name": "原材料采购和库存",
      "origin": "judged",
      "direction": "self",
      "hop": 0,
      "via_concept": null,
      "via_edges": []
    }
  ],
  "behaviors": [
    {
      "name": "CreatePurchaseRecord",
      "title": "创建原材料采购单",
      "ontology_id": "1",
      "ontology_name": "原材料采购和库存",
      "score": null,
      "origin": "judged",
      "direction": "self",
      "hop": 0,
      "via_concept": "PurchaseRecord",
      "from_concept": null
    }
  ],
  "functions": [
    {
      "name": "sumRawNotArrivalQty",
      "title": "...",
      "ontology_id": "1",
      "ontology_name": "原材料采购和库存",
      "score": null,
      "related_concepts": ["PurchaseRecord"]
    }
  ],
  "layers": { "domains": [], "objects": [], "capabilities": [] },
  "prompt": "...",
  "prompt_truncated": false,
  "depth": 0,
  "warnings": [],
  "error": null
}
```

非 LLM 模式：字段与既有完全一致，仅顶层新增 `"intent_focus_mode": "non_llm"`；示例省略不变字段。

## 7. 三层构建适配（`layers.ts`）

`FocusLayersInput` 新增可选字段（非 LLM 模式不传，行为不变）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `conceptSeeds` | `readonly { ontologyId: string; name: string }[]` | LLM 模式直接聚焦概念；先登记到 `objects`（标题取本体 `concepts[].title`，缺失以 `name` 兜底），归属领域按键 `ontologyDomainKeys` |
| `objectFilter` | `ReadonlySet<string>`（键 `${ontologyId}\u0000${concept}`） | 有值时 `addObject` 仅允许该集合内的概念进入对象层；并限制行为/函数对象的对象名只取该集合 |

- 领域层 `domains` 来自 step1 选中的 LLM 本体技能（`score: null`，顺序保持 LLM 返回顺序；现有 `buildDomains` 空分数稳定排序即可）。
- `conceptSeeds` 处理细节：先按 `ontologyDomainKeys` 将概念映射到所属领域（无关联领域时按现有规则挂到可匹配领域或不生成领域归属）；对象标题取所属本体 `concepts[].title`，本体缺失标题时用 `name` 兜底；`objectFilter` 未传时 `buildFocusLayers` 行为与改造前完全一致；传空集合时仅保留显式 `conceptSeeds` 对象且不添加任何由能力反推的对象。
- 能力层排序沿用 `sortCapabilities`（类别 → 分数降序 → 原序；LLM 全为 null，退化为原序）。行为与函数在顺序上仍"行为在前、函数在后"（既有规则），不新增排序口径。
- 无对象能力直接挂领域下（`objectNames: []`，与既有规则一致）。

## 8. 校验矩阵（摘要）

| 场景 | 期望行为 |
|---|---|
| SOUL 设计态提交非法模式（如 `"LLM"` 大小写错误、`1`、`null`） | 400 `VALIDATION_FAILED` |
| 存量设计文档缺模式 | 读取响应补 `'non_llm'` |
| 意图聚焦关闭但模式为 `llm` | 设计态保留；SOUL 不写键；运行端按关闭零副作用 |
| `intent_focus=true && mode=llm` 部署 | `SOUL.md` 含 `intent_focus_mode: llm` |
| 手改 SOUL `intent_focus_mode: xxx` | 运行端按 `non_llm` 执行 |
| LLM 模式且 `intent_focus` 配置块缺失 / 无 Laya `base_url` / 无 Laya client | 不判 `unconfigured`；按缺省预算（30000ms）执行 LLM 聚焦（rewrite 不触发）；不发起任何 Laya 调用 |
| 跳过（skip）或非 LLM `unconfigured` | 写入记录仍含 `intent_focus_mode`（LLM 为 `'llm'`，非 LLM 或缺省为 `'non_llm'`） |
| LLM 返回技能名不在候选 / 超过 3 个 | 非法项丢弃；保留顺序截断至 3 |
| LLM 返回概念缺 `ontology_id` / 跨本体同名不存在 | 丢弃；全空则 `llm_no_concept` |
| step2 候选概念为空 | 不发起 step2 LLM 调用 |
| 行为用 `concept` 或 `related_concept` | 两种均能按聚焦概念提取 |
| 函数关联 `[A, B]` 仅 A 被选 | 函数入选；对象层仅 A；取数行为仅按 A 派生；记录 `related_concepts: ["A","B"]` |
| step3 仅行为命中无函数 | 继续后续流程（不早退） |
| step3 行为与函数均空（概念非空） | 仅概念级聚焦成功：只追加概念对象提示词；`toolTips=[]`、`planEligible=false`、不发散/规划/澄清；记录 `focused`、概念非空、行为/函数为空 |
| LLM 超时/非法 JSON/中止 | 早退 `degraded / llm_*`，回答正常，记录写失败不影响对话 |
| 旧 `intent-focus.jsonl` 无 `intent_focus_mode` | 读取不报错，语义按 `non_llm` |
