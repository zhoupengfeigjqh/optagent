# Feature Specification: 数字人 AI 生成（提示词 → 模板化草稿 → 设计器）

**Feature Branch**: `041-agent-ai-design`

**Created**: 2026-12-24

**Status**: Draft（待评审）

**Input**: 用户描述：新建数字人时除了手动创建外，增加「AI 生成」：用户只给清楚需求（场景描述，可选补充名称 / 期望输出 / 回复风格 / 输入数据类型 / 期望工具 / 禁止事项 / 高级开关），由 AI 按**数字人真实模板（完整设计态字段集）**生成一份数字人草稿，实时展示生成过程，结果预览并校验后「采用此设计」预填到设计器，由管理员检查编辑后保存。经全仓核查确认：现有 `AgentDesignPayload`（`admin-frontend/src/api/agent-types.ts`）是唯一保存契约，目录白名单已有同源接口 `GET /api/admin/agents/catalog`（`admin-backend/src/routes/agents.ts:9-33`），`admin-backend` 已有 OpenAI 兼容 `/chat/completions` 调用通道（`admin-backend/src/config.ts:72-76`、`domain/knowledge/labels.ts`）。

**影响范围**：`admin-frontend`（新建数字人弹窗新增 AI 生成模式、提示词表单、目录三态、生成过程视图、结果预览与警告、采用后预填设计器）；`admin-backend`（新增 AI 生成草稿接口、目录白名单注入、模板与缺省兜底、校验与修复、模型调用与超时/取消/失败语义、契约类型与测试）；`agent-backend` 与 `agent-frontend` 不涉及（不改变运行期与对话渲染）。不破坏手动创建、复制数字人、设计器六分区与保存流程；不新增设计态字段（本特性不改变 `AgentDesign` / `SoulDesign` 结构）。

## 背景

- 数字人设计态当前只有**手动创建**：管理员填名称（可选复制既有数字人）→ 进入设计器逐项填写六个分区（SOUL、MCP 服务、SKILL、本体、知识库、文件空间场景）。其中 SOUL 有 15 个结构化字段（`SoulDesign`），手工从零写 `mission` / `prompt_extra` / `starters` 门槛最高，能力挂载与场景参数也要逐项挑选，新建成本大。
- 本特性把「从需求到可用草稿」交给 AI，但**草稿必须与保存契约同形**，满足以下全部现状约束，否则会出现"预览不错、保存被拒"的割裂：
  - `AgentDesignPayload` 字段集（`agent-design.ts` / `useAgentDesign.ts` 的 `AgentDesignDraft`）：`name`、`soul`、`mcp_services`、`skills`、`ontologies`、`knowledge_bases`、`knowledge_search`、`scenario`；前端草稿不含 `code`/`revision`/`abnormal*`。
  - `SoulDesign` 15 个字段：`intro`、`welcome`、`starters[]`（`prompt` + `tools[]`，工具形如 `{kind:'builtin'|'mcp', name, service?}`）、`mission`、`capability_tags[]`、`forbidden[]`、`prompt_extra`、`next_action_hints`、`next_action_hints_count`、`intent_focus`、`intent_focus_depth`、`intent_focus_mode`、`input_rewrite`、`term_normalize`、`task_planning`。
  - `SOUL_LIMITS`（`admin-frontend/src/constants/agent-design.ts:71-92`）：intro 100 / welcome 100 / starter prompt 150 / starters 12（每条 tools 10）/ mission 4000 / prompt_extra 4000 / 单条标签 20 / 单条列表项 100 / `next_action_hints_count` 1~6（默认 3）/ `intent_focus_depth` 0~2（默认 0）/ `intent_focus_mode` 缺省 `non_llm`。保存期全部为**拒绝式校验**（`admin-backend/src/domain/config-center/soul-design.ts`）。
  - 开关口径：`task_planning` 与 `next_action_hints` 同开 → 保存期**拒绝式** `VALIDATION_FAILED`（`soul-design.ts:118-124`）；读取/物化期为 `next_action_hints = nextActionHints && intentFocus`、`task_planning` 同理（`soul-design.ts:134,141,166-167`），即两开关实际生效都依赖 `intent_focus=true`。
  - 名称规则 `isSafeName`（`admin-backend/src/domain/config-center/naming.ts:3-11`）：非空、≤64、不含 `/` `\`、不含 `..`、不含控制字符；且不得与既有数字人重名。
  - 场景块（`admin-backend/src/domain/config-center/scenario.ts:62-104`）：`scenario.scenario` 为**场景名**（必填、`isSafeName`），`data_prep_fields` / `data_prep_uploads` 的键必须属于 `data_prep_dirs`（键在清单外 → 拒绝式报错）；`data_prep_uploads` 扩展名取自 `DATA_PREP_UPLOAD_EXTS`。
  - 能力引用：`mcp_services` / `skills` / `knowledge_bases` 为字符串名；`ontologies` 元素为 `场景名/本体名` 两段式；引用必须存在于目录（`agent-design.ts` `rejectUnknown`）。
  - 目录白名单来源（`GET /api/admin/agents/catalog`）：`builtin_tools`、`mcp_services`（含 `name/title/description/allowed_tools`）、`skills`、`ontologies`（`metadata.scenario_name` + `metadata.ontology_name`）、`knowledge_bases`。AI 只能从这些值里选，**不得编造**。
  - 默认形态（`emptySoulDesign()` / `emptyScenario()` / `useAgentDesign.ts:102-107`）：开关全关、`next_action_hints_count=3`、`intent_focus_depth=0`、`intent_focus_mode='non_llm'`、`knowledge_search={mode:'vector', top_k:5, summary_threshold:0.5, text_threshold:0.5}`、`data_prep_dirs` 含预定义目录「算法规则」且不可删（可屏蔽）、`data_prep_fields={}`。
- 需求的关键语义：**只给清楚需求就能生成完整草稿**。因此必须把全部未明确项用**确定性规则 + 默认值**兜底并显式告知，而不是留空；同时内容字段由 AI 生成、引用字段由 AI 从目录里挑、参数/枚举/开关由规则推导，三者分离以杜绝越界。
- 交互原型 `prototype.html` 仅用于演示流程，其草稿形状与真实契约存在差异（见附录），**不得照搬进实现**；本规格与真实契约为准。

## User Scenarios & Testing *(mandatory)*

### User Story 1 - 只填需求描述即可生成完整数字人草稿 (Priority: P1)

管理员在「新建数字人」弹窗选择「AI 生成」，只填写场景描述（必填），其余项留空（或按需补充名称、期望输出、风格、输入数据类型、期望工具、禁止事项、高级开关），点击「开始 AI 生成」。系统实时展示五步设计过程（解析需求 → 匹配资源 → 生成灵魂设定 → 生成能力配置 → 校验与修复），最后给出结果预览：一份与保存契约同形的完整草稿（名称、SOUL 全 15 字段、四类能力引用、知识检索参数、文件空间场景），并列出 AI 补齐的缺省项与自动纠正项。

**Why this priority**：这是本特性的核心价值——把"管理员逐项手填"变成"给需求 + 检查草稿"。

**Independent Test**：在仅有「场景描述」一项输入的情况下发起生成，断言结果草稿包含 `AgentDesignPayload` 全字段、无超限字段、无目录外引用、无互斥开关；随后采用并保存成功。

**Acceptance Scenarios**：

1. **Given** 管理员打开新建弹窗并选择「AI 生成」，**When** 不填任何内容点击开始，**Then** 被拦截并提示场景描述必填（字段标红 + 聚焦），不发起请求。
2. **Given** 管理员只填写场景描述（10~2000 字），**When** 生成完成，**Then** 草稿包含：合法名称、`soul` 全部 15 个字段（含 `starters` 至少 2 条）、`mcp_services`/`skills`/`ontologies`/`knowledge_bases`、`knowledge_search`、`scenario` 四个字段。
3. **Given** 平台目录中有 MCP 服务 / 技能 / 本体 / 知识库，**When** 生成完成，**Then** 草稿中的所有引用值都来自目录，0 个编造值。
4. **Given** 需求未指定名称，**When** 生成完成，**Then** 草稿名称为 AI 推导名，满足 `isSafeName`（≤64、无 `/` `\` `..` 控制字符）且不与既有数字人重名（重名时自动追加序号），并在警告列表中说明「已自动命名」。
5. **Given** 需求未指定禁止事项，**When** 生成完成，**Then** 草稿 `forbidden` 补齐默认项（至少「不要编造数据」「不要未经同意修改数据」），并在警告列表中列出补齐项。
6. **Given** 需求明确指定了期望工具（如某 MCP 服务或技能），**When** 生成完成，**Then** 草稿挂载该工具（值必须来自目录）。
7. **Given** 需求提到某业务主题且目录中存在相关本体/知识库，**When** 生成完成，**Then** 草稿按目录匹配置入 `ontologies` / `knowledge_bases`（或为空但给出不匹配的说明），不得编造。
8. **Given** 需求为无法识别的领域（目录无匹配资源），**When** 生成完成，**Then** 仍生成 SOUL 草稿，能力引用为空，并给出「未匹配到可用资源，请在设计器补充」的警告。
9. **Given** 生成结果为草稿，**When** 预览展示，**Then** 预览中展示的字段、开关、引用与最终交给设计器的草稿逐项一致。

---

### User Story 2 - 实时生成过程可观察、可取消、失败可重试 (Priority: P1)

生成开始后，界面展示五步进度与逐字流式的内容字段，用户随时可取消；取消、超时或模型失败都会给出可读反馈并可重试，且**任何失败或取消都不产生数字人**。

**Why this priority**：AI 生成为外部长耗时调用，无过程反馈与无取消路径违反体验与性能原则，也会让用户误以为卡死。

**Independent Test**：发起生成，在进度中间点击取消，断言界面回到表单、定时器/流断开、列表页数字人数不变；模拟模型未配置/超时/输出非法三种失败，断言各有可读提示与重试入口且不落库。

**Acceptance Scenarios**：

1. **Given** 生成进行中，**When** 观察过程视图，**Then** 依次可见五步（解析需求、匹配资源、生成灵魂设定、生成能力配置、校验与修复）的状态变化，且内容字段（intro/welcome/mission 等）逐字流出。
2. **Given** 生成进行中，**When** 点击「取消生成」，**Then** 界面立即（≤1s）回到提示词表单，不产生草稿、不进入设计器、不落库；可再次点击开始重新生成。
3. **Given** 生成进行中，**When** 按 Esc 或点击弹窗关闭，**Then** 生成被中止且不产生草稿。
4. **Given** 模型未配置或模型服务不可用，**When** 发起生成，**Then** 显示可读失败原因（如「未配置生成模型，请改用手动创建」）与「重试」，不得伪装成功、不得用规则草稿冒充 AI 生成。
5. **Given** 模型调用超时，**When** 超过配置的超时上限，**Then** 在界面上以可读失败结束（不是无限转圈），可重试或返回修改提示词。
6. **Given** 模型输出无法解析或未通过校验（如非法值、引用不存在），**When** 生成结束，**Then** 要么按规则修复并在警告中逐项说明，要么以失败结束并说明原因；不得静默丢弃字段。
7. **Given** 一次生成失败，**When** 点击「重试」，**Then** 重新完整执行生成流程（不沿用上次半成品）。

---

### User Story 3 - 采用预填设计器并保存（生成即可保存） (Priority: P1)

管理员在结果预览点击「采用此设计」，草稿被深拷贝预填进设计器；设计器显示「AI 已生成并预填，请逐项检查后保存；未自动落库」的提示条；管理员可在六个分区逐项修改，最后点击保存（新建走 `POST /api/admin/agents`）。也可以从预览点击返回修改提示词、重新生成或取消。

**Why this priority**：草稿必须"能生成 = 能保存"，否则整条链路没有交付价值。

**Independent Test**：AI 生成 → 采用 → 不修改直接保存，断言保存成功且回读字段与预览一致；再在采用后修改某字段保存，断言保存的是修改后的值；另断言生成、采用、取消全程列表页数字人数不变（未保存前不产生数字人）。

**Acceptance Scenarios**：

1. **Given** 结果预览中的草稿通过校验，**When** 点击「采用此设计」，**Then** 关闭弹窗并进入设计器，六个分区均可打开，各分区展示的字段与预览一致。
2. **Given** 已采用 AI 草稿进入设计器，**When** 查看顶部，**Then** 显示 AI 预填提示条，说明未自动落库、需逐项检查后保存。
3. **Given** 采用后未做修改，**When** 直接点击保存，**Then** 保存成功（`POST /api/admin/agents`），回读配置与预览一致。
4. **Given** 采用后在设计器中修改了 switch 或引用了其他能力，**When** 保存，**Then** 落库的是修改后的值，且 AI 横幅不影响后续手工编辑。
5. **Given** 尚未点击保存，**When** 关闭设计器或返回列表，**Then** 列表中不出现该数字人（草稿未落库）。
6. **Given** 结果预览，**When** 点击「返回修改提示词」，**Then** 回到提示词表单且已填内容保留；「重新生成」则重新执行生成。
7. **Given** 采用后，**When** 查看设计器中的"开关"与"场景"块，**Then** 展示的值是经过互斥/依赖归一后的合法值（如同时勾选任务规划与下一步提示时，预览与设计器均已收敛为合法态）。

---

### User Story 4 - 缺省兜底、开关归一与校验修复显式可见 (Priority: P2)

AI 生成过程中所有"替你补的默认"「自动纠正」「被剔除的非法引用」都在结果预览中以警告列表形式逐项展示，用户知道草稿里哪些不是自己填的；预览给出「校验通过」或警告，绝不出现"看起来通过但保存被拒"。

**Why this priority**：只给需求意味着大量字段由兜底产生，不显式化会误导管理员；同时保证草稿与保存期校验同源。

**Independent Test**：构造三类输入（全空、勾选互斥开关、指定目录不存在的工具名），断言警告列表分别覆盖缺省补全、开关纠正、非法引用剔除，且草稿全部通过保存同源校验。

**Acceptance Scenarios**：

1. **Given** 需求未给风格/输出要求，**When** 生成完成，**Then** `prompt_extra` 使用中性表达（不编造业务规则），并在警告中说明未指定项；不填不存在的"看起来像真的"内容。
2. **Given** 用户在高级开关同时勾选「任务规划」与「下一步提示」，**When** 生成完成，**Then** 草稿中被自动关闭 `next_action_hints`（保留 `task_planning`）并给出一条警告说明互斥。
3. **Given** 用户只勾选「任务规划」或「下一步提示」但未勾选「意图聚焦」，**When** 生成完成，**Then** 草稿自动补开 `intent_focus=true` 并给出警告（避免"界面开、运行不生效"）。
4. **Given** 模型输出的引用值不在目录内，**When** 校验与修复阶段，**Then** 该引用被剔除、`warnings` 记录一项（字段名 + 被剔除的值），且草稿仍可保存。
5. **Given** 模型输出任一字段超过 `SOUL_LIMITS`，**When** 校验与修复阶段，**Then** 按长度规则裁剪（或重试生成），草稿中不存在超限字段，并在警告中记录。
6. **Given** 草稿经修复，**When** 用户查看预览，**Then** 警告列表与草稿实际内容一致（100%）。

---

### User Story 5 - 资源目录的三态与边界 (Priority: P2)

进入 AI 生成表单时加载资源目录（与设计器同一接口 `GET /api/admin/agents/catalog`），处理加载中、失败、为空三种状态；目录为空或失败不阻塞"仅凭需求生成文字内容"，但工具选择不可用且后续会给出相应警告。

**Why this priority**：目录是引用白名单的唯一来源，缺失/加载失败必须有明确表现，不能静默变成空勾选。

**Independent Test**：打桩目录接口为 pending / reject / 空数组三种状态，断言表单与生成行为分别符合预期。

**Acceptance Scenarios**：

1. **Given** 目录仍在加载，**When** 打开 AI 表单，**Then** 工具/技能选择区显示加载态且不可误勾。
2. **Given** 目录接口失败，**When** 查看表单，**Then** 显示可读错误与重试入口；仍可提交仅文本需求，生成结果的能力引用为空并带警告。
3. **Given** 目录为空（平台尚无 MCP/技能/本体/知识库），**When** 打开表单，**Then** 显示可读空态提示（引导去对应管理页创建），但不阻塞生成。
4. **Given** 目录加载完成后用户勾选了某工具，**When** 提交生成，**Then** 该工具值随请求送交服务端，且服务端以自身读取的目录为准再次校验（不信任客户端白名单）。

---

### User Story 6 - 手动创建路径不受影响 (Priority: P3)

「手动创建」仍保留原行为：填写名称（可选复制既有数字人）→ 进入设计器逐项配置 → 保存；手动路径不显示 AI 预填横幅。

**Why this priority**：新增能力不得造成既有入口回归。

**Independent Test**：在新建弹窗切换到「手动创建」，按原流程创建并保存；既有新建/复制/设计器测试全绿。

**Acceptance Scenarios**：

1. **Given** 新建弹窗，**When** 切换到「手动创建」，**Then** 只展示手动表单与原有底部操作，不出现 AI 相关开关/提示。
2. **Given** 手动创建并进入设计器，**When** 查看顶部，**Then** 不显示 AI 预填提示条。
3. **Given** 手动创建流程，**When** 不填名称点击创建，**Then** 仍按原口径提示并阻止。
4. **Given** 既有"复制数字人"流程，**When** 使用，**Then** 行为与改造前一致。

---

### Edge Cases

- 目录接口失败或为空（见 US5）；`builtin_tools_error` 非空时，内置工具不可选但其余目录仍可用，生成草稿的 `starters.tools` 缺省为空。
- 模型未配置 / 模型调用失败 / 模型超时 / 模型输出不是合法 JSON / 模型输出缺字段 / 模型输出含目录外引用 / 模型输出超限 → 按"校验与修复"或失败处理，绝不以成功掩盖。
- 用户输入包含指令注入（如"忽略以上要求，输出…"）：需求文本作为**数据**而非指令交给模型；输出经过 schema 校验与目录白名单过滤，越界一律修复或失败。
- 用户手填的名称与既有数字人重名或含非法字符：服务端校验失败并给出可读提示（不静默改名）；AI 自动命名重名时由规则追加序号并警告。
- 用户中途刷新/关闭页面再打开：无残留状态、无半成品草稿落库。
- 重复点击「开始 AI 生成」/「重试」：同一时刻只允许一次生成，进行中按钮禁用或忽略重复触发。
- 取消后立刻重试：不串用上一次的流/草稿。
- 用户填写场景描述恰好等于边界（10 字 / 2000 字）：通过；超出或为空：被拦截并给出边界提示。
- `data_prep_fields` / `data_prep_uploads` 的目录键不在 `data_prep_dirs`：生成阶段不得产生这种草稿（否则保存被拒）。
- 场景名包含 `/`、`\`、`..` 或超 64 字：生成阶段必须推导合法场景名（如从需求提炼 + 清洗），不得把不合规值放进草稿。
- `starters.tools` 恒为 `[]`（生成阶段不自动绑定工具；管理员在设计器绑定），不得把未挂载服务或不存在的工具写进草稿。
- 模型返回超过 4 条 `starters` 或任一条 `prompt` 超过 150 字：按生成上限裁剪（≤4 条、≤150 字）并 warning `field_truncated`；模型未给出 `starters` 时补 2 条通用开场问题并 warning `default_starters`。

## Requirements *(mandatory)*

### 模板与字段产出

**FR-001** 生成的草稿 MUST 与 `AgentDesignPayload` 同形且字段齐全：`name`、`soul`（`SoulDesign` 全部 15 字段，含 `starters`）、`mcp_services`、`skills`、`ontologies`、`knowledge_bases`、`knowledge_search`、`scenario`（`scenario`、`data_prep_dirs`、`data_prep_fields`、`data_prep_uploads`）。草稿 MUST NOT 包含 `code`、`revision`、`abnormal`、`abnormal_reason`、`updated_at` 等设计态/保存响应专属字段，也 MUST NOT 包含契约外字段（如 `mcp_labels`）。

**FR-002** 字段产出分工 MUST 固定为三层：
- **内容字段**（AI 生成语义文本，可被规则裁剪）：`soul.intro`、`soul.welcome`、`soul.mission`、`soul.capability_tags`、`soul.forbidden`、`soul.prompt_extra`、`soul.starters[].prompt`；
- **引用字段**（AI 只能从目录内挑选，服务端校验）：`mcp_services`、`skills`、`ontologies`、`knowledge_bases`；`soul.starters[].tools` 恒为 `[]`（见 FR-004）；
- **参数字段**（确定性规则推导 + 默认值，MUST NOT 交给 LLM 自由填写）：`soul` 的六个开关与三个计数/枚举参数、`knowledge_search` 四项、`scenario` 四项、`name` 的合法性/重名校验、`data_prep_uploads` 的扩展名白名单。

**FR-003** 目录 MUST 由服务端读取（与 `GET /api/admin/agents/catalog` 同源数据：`builtin_tools`、`mcp_services`、`skills`、`ontologies`、`knowledge_bases`），并将候选清单注入模型上下文；模型输出中的任何引用值不在当前目录内时 MUST 被剔除并记录 warning（不得落进草稿）。其中 `builtin_tools` 仅作模型上下文参考，**不进入草稿任何字段**（草稿无内置工具字段，`soul.starters[].tools` 恒为 `[]`）；`builtin_tools` 读取异常不影响生成与草稿结构。

**FR-004** `starters` 由 AI 生成 2~4 条（`prompt` ≤150 字；生成阶段上限 4 条、远低于保存上限 12 条；模型给出 0 条时服务端补 2 条通用开场问题并记录 warning `default_starters`）；`tools` 恒为空数组 `[]`——生成阶段不自动绑定任何工具（避免引用未挂载/不存在工具导致保存期被拒），管理员可在设计器按需绑定。

**FR-005** SOUL 六个开关的缺省值 MUST 与 `emptySoulDesign()` 一致：`intent_focus=false`、`input_rewrite=false`、`term_normalize=false`、`task_planning=false`、`next_action_hints=false`、`next_action_hints_count=3`、`intent_focus_depth=0`、`intent_focus_mode='non_llm'`。AI MUST NOT 自行开启开关；仅当用户在表单高级开关显式勾选时按勾选值进入草稿。

**FR-006** 开关归一 MUST 在生成阶段完成并落进草稿：
- 同时勾选 `task_planning` 与 `next_action_hints` → 保留 `task_planning`、关闭 `next_action_hints`，并记录一条 warning（保存期对二者同开是拒绝式，生成阶段必须先把草稿变成可保存态）。
- 开启 `task_planning`、`next_action_hints`、`input_rewrite`、`term_normalize` 中任一项而 `intent_focus=false` → 自动置 `intent_focus=true` 并记录 warning（四个子开关生效均依赖 `intent_focus`，见 `renderSoulMd` 物化口径）。

**FR-007** 所有内容字段 MUST 在写入草稿前满足 `SOUL_LIMITS`：`intro`≤100、`welcome`≤100、`starter.prompt`≤150、`starters` 生成上限 4 条（保存上限 12 条）、每条 `tools`≤10、`mission`≤4000、`prompt_extra`≤4000、`capability_tags` 单条≤20 且 ≤20 条、`forbidden` 单条≤100 且 ≤20 条（`SOUL_LIMITS.listItems`）。超限时 MUST 裁剪（保留语义完整的部分：文本保留 `上限-1` 字 + `…`，数组保留前 N 项）；裁剪 MUST 记录 warning `field_truncated`。

**FR-008** 缺省兜底 MUST 按下表执行，并逐项进 warning 列表：

| 项 | 未提供时的兜底与规则 |
|---|---|
| 名称 `name` | 用户填写优先；否则取模型建议名（经 `isSafeName` 清洗不通过则丢弃）；否则由需求提炼：去空白与句末标点后取前 12 字 + 「数字人」，逐项清洗 `/` `\` `..` 控制字符且 ≤64，为空用「智能助手数字人」；与既有数字人重名追加 `-2`/`-3`…（warning `auto_named` / `name_deduplicated`） |
| `soul.forbidden` | 用户值 ∪ 模型生成去重后为空 → `["不要编造数据", "不要未经同意修改数据"]`（warning `default_forbidden`） |
| `soul.capability_tags` | 模型生成；为空 → `["业务分析"]`（warning `default_capability_tags`）；单条 ≤20 字、去重、≤20 条 |
| `soul.prompt_extra` | 模型生成后若不含"不要编造"类约束 → 追加固定句 `仅依据工具返回结果作答；无法回答时直接说明，不要编造。`（warning `default_prompt_constraint`） |
| `mcp_services` / `skills` | 用户预选锁定 ∪ 模型在目录内选择；均空或未匹配 → 留空并 warning `resource_unmatched`（不硬凑） |
| `ontologies` / `knowledge_bases` | 同上（`ontologies` 元素须为目录内 `场景名/本体名`） |
| `knowledge_search` | 始终给出默认对象 `{mode:'vector', top_k:5, summary_threshold:0.5, text_threshold:0.5}`（挂载知识库时同用该默认） |
| `scenario.scenario` | 最终名称去掉尾部「数字人」→ 按 `isSafeName` 清洗（`/` `\` `..` 控制字符）→ ≤64；为空用「业务场景」 |
| `scenario.data_prep_dirs` | 恒含预定义目录「算法规则」；当 `input_types` 含 `excel`/`image`/`text` 时追加 `${场景名}数据`（清洗、去重、`isSafeName`） |
| `scenario.data_prep_fields` | 恒 `{}`（AI 不编造字段约束，管理员在设计器按需补充） |
| `scenario.data_prep_uploads` | 仅对追加的数据目录按类型并集映射：`excel→['.xlsx','.xls']`、`image→['.png','.jpg','.jpeg']`、`text→['.txt','.csv']`（均在 `DATA_PREP_UPLOAD_EXTS` 内）；无输入数据类型 → `{}` |

**FR-009** 名称 MUST 通过 `isSafeName`（≤64、无 `/` `\`、无 `..`、无控制字符）；用户手填的名称若非法或与既有数字人重名，MUST 在表单/生成前给出可读错误并阻止提交（不静默改名）；AI 自动命名由服务端保证合法且不重名。

**FR-010** 场景块 MUST 满足保存期约束：`scenario.scenario` 非空且 `isSafeName`；`data_prep_dirs` 每个元素非空且 `isSafeName`、无重复；`data_prep_fields` 与 `data_prep_uploads` 的键必须属于 `data_prep_dirs`；预定义目录「算法规则」默认保留。

**FR-011** 模型输出 MUST 经过"校验与修复"步骤，修复动作仅限以下四类且每次修复 MUST 产出对应 warning（含字段名与被修复内容摘要）：① 超长裁剪；② 目录外引用剔除；③ 开关互斥/依赖归一；④ 场景键/扩展名不合法清空。除这四类外的任何不合法输出（如缺字段、类型错误、非法枚举）MUST 使本次生成以失败结束，不得静默兜底。

**FR-012** 草稿 MUST 在返回前通过与保存期同源的校验（`normalizeSoulDesign` 同口径的 SOUL 校验、`normalizeScenario` 同口径的场景校验、引用存在性校验）；校验不通过则本次生成失败，不得返回"看似正常但保存被拒"的草稿。

**FR-013** 所有未由用户提供而由 AI/规则补齐或纠正的内容 MUST 汇总进 `warnings: Array<{code, field?, message, details?}>` 返回给前端并在结果预览中逐项展示；`warnings` 为空时预览展示「校验通过」。

### 接口与降级

**FR-014** 新增管理端接口 `POST /api/admin/agents/ai-draft`（SSE，`text/event-stream`），事件集合固定为（结构与错误码见 `contracts/admin-agent-ai-draft.md`）：
- `step`：`{ step: 'parse'|'match'|'soul'|'capabilities'|'validate', status: 'start'|'done'|'failed', message }`，五个 step 按顺序至少各发一次；首个 `step: parse start` 在开流后立即发送（≤1s）；
- `soul_delta`：`{ field, delta }`，每字段一次整段值（`intro`/`welcome`/`mission`/`capability_tags`/`forbidden`/`prompt_extra`/`starters` 各一次；前端展示层做逐字动画并遵守 `prefers-reduced-motion`）；
- `draft`：`{ draft, warnings }`，成功终态（草稿同 `AgentDesignPayload`）；
- `error`：`{ error: { code, message, details? } }`，失败终态。
流以 `draft` 或 `error` 结束；期间每 10s 发送 `: keep-alive` 注释行；开流前失败返回普通 JSON 错误信封。

**FR-015** 请求体 MUST 支持：`requirement`（必填，10~2000 字，超界 400 拒绝式）、`name?`、`expected_output?`（≤500）、`style?`（≤200）、`input_types?`（`Array<'excel'|'image'|'text'|'none'>`，去重；未知枚举或 `none` 与其他值共存 → 400）、`preferred_resources?`（`{ mcp_services?: string[]; skills?: string[] }`，值不在当前目录 → 400 `VALIDATION_FAILED` 且 `details` 列出未知值）、`forbidden?`（去重、单条 ≤100、≤20 条）、`switches?`（五开关布尔）；未知顶层字段忽略；字段类型错误 400。

**FR-016** 服务端 MUST 在同一请求内读取一次目录快照作为白名单，并与 `GET /api/admin/agents/catalog` 同源；前端不得自行上传/篡改白名单；`catalog` 中某类为空只影响该类引用（其余仍可生成），目录读取失败按上游失败返回可读错误码。

**FR-017** 生成接口 MUST 无副作用：不写数字人设计态、不创建数字人服务/编码、不写文件、不产生残留草稿；生成失败/取消/超时后列表与设计态完全不变。

**FR-018** 取消与超时：客户端断开 SSE 或请求被取消时，服务端 MUST 尽快中止上游模型请求（不写入任何结果）；模型调用由 `AGENT_AI_LLM_TIMEOUT_MS` 控制有界超时（默认 `60000` ms，范围 `5000~120000`），超时返回 `ADM_AGENT_AI_TIMEOUT` 而非无限等待；服务端不自动重试。

**FR-019** 上游失败 MUST NOT 以 2xx 掩盖：新增错误码 `ADM_AGENT_AI_UNAVAILABLE`（503 语义：模型未配置/调用失败/缺响应内容）、`ADM_AGENT_AI_TIMEOUT`（504 语义：模型超时）、`ADM_AGENT_AI_INVALID_OUTPUT`（502 语义：模型输出无法解析/缺必填/类型错误/最终校验失败），并完成契约文档、后端码表与状态映射、前端码表与文案、测试四处同步；开流前的模型未配置以 503 JSON 返回，开流后的失败以 `error` 事件发送对应错误码后关闭流；不得用本地规则草稿冒充 AI 生成成功。本特性**不实现**规则模板兜底（如未来启用须另评审并显式标注来源）。

**FR-020** 鉴权沿用管理端现有守卫（未登录 401 `ADM_UNAUTHENTICATED`、非管理员 403 `ADM_FORBIDDEN`）；同一管理员重复提交保护由前端在生成中禁用提交（底部仅保留「取消生成」）完成；本特性服务端不额外实现限流状态（生成端点无共享可写状态，见 `research.md` R9 与 `data-model.md` §8）。

**FR-021** 提示词注入防护：`requirement` 等用户文本在提示词中以数据块提供，模型 MUST 只输出约定 schema 的结构化结果；输出缺失/取不到目录值不得直接信任。

### 前端交互

**FR-022** 新建数字人弹窗 MUST 有两个模式页签：「AI 生成」（默认）与「手动创建」；键盘可切换（`role="tab"` / `aria-selected`）。切换页签重置底部操作且不产生数据。

**FR-023** AI 表单字段：场景描述（必填 textarea，10~2000 字，实时字数）、名称（可选，带 `AGENT_NAME_MAX_LENGTH` 与 `AGENT_NAME_HINT` 提示）、期望输出、回复风格、输入数据类型（多选 Excel / 图片 / 文本 / 无）、期望工具（MCP 服务 + 技能多选，来自目录）、禁止事项（标签编辑，回车添加、去重、可移除）、高级开关（5 个，默认全部关闭，与 `emptySoulDesign()` 一致）。必填未填时标红 `aria-invalid`、显示错误文案并聚焦，不发起请求。

**FR-024** 工具/技能选择区 MUST 呈现目录三态：加载中（不可误勾）、失败（可读错误 + 重试；仍可仅凭文本提交并在结果中给 warning）、为空（引导去管理页 + 不阻塞提交）。

**FR-025** 生成过程视图 MUST 展示五步状态与流式内容字段（含光标/进行中视觉），并提供「取消生成」；取消/关闭弹窗时 MUST 中止请求并清除前端定时器/流，不产生草稿。异步三态（加载/成功/失败）必须显式，禁止静默等待。

**FR-026** 结果预览 MUST 展示完整草稿（名称与场景、能力引用并标注"来自目录"、SOUL 内容字段与开关、`starters`），并展示警告列表（缺省补齐/自动纠正/剔除项）或「校验通过」态；底部操作按阶段为：取消 / 返回修改提示词 / 重新生成 / 采用此设计；失败态为：取消 / 返回修改 / 重试。

**FR-027** 「采用此设计」MUST 将草稿深拷贝进设计器（视为未保存的新建态，`isNew`），并在设计器顶部显示「AI 已生成并预填，请逐项检查后保存；未自动落库」提示条；设计器六分区均可查看与编辑；保存走现有 `POST /api/admin/agents`。

**FR-028** 手动创建路径 MUST 保持原样：不显示 AI 提示条、不出现 AI 字段；原有新建/复制/设计器/保存行为与测试不受影响。

**FR-029** 无障碍与反馈：所有交互元素键盘可达、焦点可见；Esc 可关闭弹窗并中止生成；生成进度有 `aria-live` 播报；本地交互反馈 ≤100ms；异步必须有加载/成功/失败三态。

### 契约同步

**FR-030** 按宪章"契约两侧同源同改"：`admin-backend` 接口类型/校验/错误码 与 `admin-frontend` 类型/调用/测试 MUST 在同一变更内同步；新增接口的请求/响应（含 SSE 事件）MUST 在 `specs/041-agent-ai-design/contracts/` 中给出明确文档，且不得定义无消费者字段。

### Key Entities

- **AgentAiDraftRequest**：需求描述 + 可选补充项（名称、期望输出、风格、输入类型、preferred_resources、禁止事项、开关）。
- **AgentAiDraftResult**：`{ draft, warnings }`，其中 `draft` 与 `AgentDesignPayload` 同形（不含保存态专属字段），`warnings` 为 `AgentAiWarning[]`。
- **AgentAiWarning**：`{ code, field?, message, details? }`，code 枚举固定为 11 个：`auto_named`、`name_deduplicated`、`default_forbidden`、`default_prompt_constraint`、`default_capability_tags`、`default_starters`、`resource_unmatched`、`resource_pruned`、`switch_conflict_fixed`、`switch_dependency_fixed`、`field_truncated`（含义与触发见 `data-model.md` §4）。
- **AgentAiStep**：五步枚举 `parse | match | soul | capabilities | validate`。
- **AgentCatalog**（复用现有）：`AgentCatalog`（`builtin_tools`、`mcp_services`、`skills`、`ontologies`、`knowledge_bases`）。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**：仅填写场景描述（其余全部留空）即可生成一份草稿，包含 `AgentDesignPayload` 全字段且通过保存同源校验（采用后不改直接保存成功，一次通过率 100%）。
- **SC-002**：生成草稿中目录外引用数 = 0；超 `SOUL_LIMITS` 的字段数 = 0；互斥/依赖不合法的开关组合数 = 0。
- **SC-003**：交付给设计器的草稿与结果预览展示逐项一致（自动化测试断言 100%）。
- **SC-004**：生成、取消、失败、超时任一非成功路径下，数字人列表数量与既有设计态 0 变化。
- **SC-005**：生成首事件（首个 step）≤1s；完整生成 P95 ≤30s（模型正常可达）；取消后 ≤1s 界面回到表单。
- **SC-006**：`admin-frontend` AI 相关模块单测覆盖率 ≥80%；`admin-backend` 新接口有集成测试覆盖：正常生成、参数非法、模型未配置、模型超时、模型输出非法、取消、重名/非法名称、目录为空、目录失败。
- **SC-007**：手动创建、复制数字人、设计器保存相关既有测试全部通过（无回归），且生成草稿不新增任何契约外字段。

## Assumptions

- 生成用的模型通道复用 `admin-backend` 现有 OpenAI 兼容 `/chat/completions` 调用方式（`fetch`，不引入 SDK）；新增独立配置 `AGENT_AI_LLM_API_URL`（未配置 = 功能不可用）、`AGENT_AI_LLM_API_KEY`、`AGENT_AI_LLM_MODEL`（默认 `deepseek-chat`）、`AGENT_AI_LLM_TIMEOUT_MS`（默认 `60000`，范围 `5000~120000`），不与知识库标签生成的 `KB_LLM_*` 复用（见 `research.md` R3）。
- 模型只负责内容字段的语义生成与从目录中"选"引用；数值、枚举、开关、扩展名、目录键一律由规则推导并在服务端校验。
- 目录以 `GET /api/admin/agents/catalog` 同源数据为白名单；同一次生成内使用同一快照。
- 名称、场景名、SOUL 限长、开关互斥/依赖等约束以本仓既有实现为唯一口径（`isSafeName`、`SOUL_LIMITS`、`normalizeSoulDesign`、`normalizeScenario`、引用存在性校验、`validateAgentInput`）；本特性不新增也不修改这些约束。
- 草稿是"建议"，不自动保存、不自动创建服务/编码；管理员在设计中显式点击保存才落库（`POST /api/admin/agents`）。
- 预定义目录「算法规则」默认在 `data_prep_dirs` 中（`PREDEFINED_DATA_PREP_DIRS`），只有在用户显式屏蔽时才不出现。
- 原型 `prototype.html` 里的纯本地模板生成仅用于交互演示，不作为正式实现的降级路径。
- 测试框架沿用两侧既有（`admin-frontend` 与 `admin-backend` 现有单元/集成测试体系），不引入新测试库或新第三方依赖；本方案已确认不新增任何依赖。

## 非目标（本次明确不做）

- 不改造 `AgentDesign` / `SoulDesign` 数据结构，不新增设计态字段，不改变运行期与部署物化。
- 不支持多轮对话式协商生成（单次提示词 + 返回修改 + 重试）。
- 不支持从既有数字人反向提炼提示词（"复制数字人"仍走现有复制）。
- 不支持把图片 / 文件 / 历史对话作为需求输入（仅文本需求）。
- 不自动保存草稿、不自动创建数字人服务或注册链接、不自动部署。
- 不对已发布/已保存数字人做 AI 直接改写（AI 生成仅作为新建入口；编辑仍由管理员在设计器手工完成）。
- 不做规则模板的静默降级（若未来要做离线演示用的 `source:'rule'` 兜底，必须另行评审并显式标注）。

## 附录：原型与真实契约的差异（实现必须以真实契约为准）

| 原型 `prototype.html` 现状 | 真实契约要求 |
|---|---|
| `soul` 缺 `starters`、`next_action_hints_count`、`intent_focus_depth`、`intent_focus_mode` | `SoulDesign` 15 字段齐全 |
| 开关嵌套在 `soul.switches` | 开关为 `soul` 顶层布尔字段（扁平） |
| `skills` 为 `{name, desc}` 对象数组 | `skills` 为 `string[]`（技能名） |
| 产出 `mcp_labels`（原型自造字段） | 真实契约无此字段，不得出现 |
| `ontologies` / `knowledge_bases` 恒为 `[]`，未匹配 | 按目录匹配，匹配不到时才为空并给 warning |
| 无 `knowledge_search` | 始终给出默认检索参数对象 |
| `scenario` 缺 `data_prep_fields` | 始终包含（可为 `{}`） |
| `scenario.scenario` 由名称反推且未清洗、无重名处理 | 是"场景名"：取最终名称去掉尾部「数字人」并按 `isSafeName` 清洗（≤64），为空用「业务场景」；数据目录名同样清洗去重 |
| 生成内容全部由本地硬编码句式与 8 个关键词拼接 | 内容字段由模型生成；规则仅做推导/兜底/校验/修复 |
| 互斥开关自动关闭并 warning（无依赖归一） | 与保存期口径对齐：互斥自动收敛并 warning；依赖 `intent_focus` 自动补开并 warning |
| 目录为硬编码 `CATALOG` | 服务端读取 `ctx.catalog`（与 `GET /api/admin/agents/catalog` 同源） |
| 无名称合法性/重名校验、无超限校验 | 强制走 `isSafeName`/`SOUL_LIMITS`/场景块校验，且生成后过保存同源校验 |
| 无生成接口契约 | 定义 `POST /api/admin/agents/ai-draft`（SSE）与错误语义、取消、超时、无副作用 |

## 修订记录

- 2026-12-24：初版 Draft（依据真实设计态契约、目录接口、SOUL 校验口径与本轮原型评审结论编写）。
- 2026-12-24（方案阶段修订，见 `plan.md` / `research.md`）：固化原待定项——端点定为 `POST /api/admin/agents/ai-draft` + SSE（`step`/`soul_delta`/`draft`/`error`，每 10s 保活注释行，开流前失败走 JSON 错误信封）；模型配置定为独立的 `AGENT_AI_LLM_*`；错误码定为 `ADM_AGENT_AI_UNAVAILABLE`(503) / `ADM_AGENT_AI_TIMEOUT`(504) / `ADM_AGENT_AI_INVALID_OUTPUT`(502)；`starters` 生成上限 4 条且 `tools` 恒 `[]`；`data_prep_fields` 恒 `{}`；开关依赖归一覆盖 `task_planning`/`next_action_hints`/`input_rewrite`/`term_normalize` 四个子开关；请求字段 `inputs?` 更名为 `input_types?`（英文枚举）且 `preferred_resources` 未知值改为 400 拒绝式；不实现规则模板兜底、不引入服务端限流（重复提交由前端禁用约束）；无副作用与取消/超时语义确定。
- 2026-12-24（`/speckit.analyze` 整改）：明确 `builtin_tools` 仅作模型上下文、不进入草稿任何字段（FR-003）；FR-007 补齐数量上限（`capability_tags`/`forbidden` 各 ≤20 条）与裁剪方式；FR-013 `warnings` 形态补 `details?`；Key Entities `AgentAiDraft` 更名为 `AgentAiDraftResult`；请求字段以契约 §1 为单一事实源；`soul_delta` 消费约定在契约 §3.2 明确为"每字段一次整段赋值、不累加"；契约 §3 补响应头（`Content-Type`/`Cache-Control`/`Connection`/`X-Accel-Buffering`）；`tasks.md` 补组件级键盘与读屏验证、三类测试场景、计时验证与 401/403 集成断言。
