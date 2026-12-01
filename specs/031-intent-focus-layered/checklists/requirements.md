# Specification Quality Checklist: 意图聚焦分层组织与意图澄清（031）

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-11-30
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- 本清单由 `/speckit.specify` 生成并维护；标记语义为「该条需求质量准则已复核通过」。
- 校验迭代 1（2026-11-30，澄清前）：除「No [NEEDS CLARIFICATION] markers remain」外均通过。
  首轮存在 3 处标记（FR-015 澄清弹窗时机、FR-017 候选清单范围、FR-045 是否新增独立开关），
  三者均会显著改变实现范围与用户可见行为，已按「scope > UX > 技术细节」优先级向用户提问。
- 校验迭代 2（2026-11-30，澄清后）：全部 16 项通过。逐项复核结论如下。
  - **No [NEEDS CLARIFICATION] markers remain**：已通过。3 处标记全部被用户选项替换为
    可判定的成文需求（FR-015 轮内挂起、FR-017 全局 top5+top5、FR-045 跟随既有开关），
    `grep 'NEEDS CLARIFICATION' spec.md` 命中 0。
  - **No implementation details**：通过。规格只描述「三层结构、领域 / 对象 / 功能」等业务概念与
    用户可见行为；既有实现路径（判定模型、挂起机制、前端基件）仅作为「假设」中的复用说明出现，
    未规定具体类、端点路径与库。
  - **Focused on user value / non-technical stakeholders**：通过。6 个用户故事均以
    「用户看到什么、能纠偏什么」叙述；假设与决策段落用于承接技术细节，不进需求正文。
  - **All mandatory sections completed**：通过。用户场景与测试、需求、成功标准、假设齐备；
    关键实体与边界情况按特性实际涉及补齐，无「N/A」占位。
  - **Requirements are testable and unambiguous**：通过。阈值口径、对象口径、读写口径、
    候选排序口径、三层挂载口径、澄清与阈值口径在「术语与口径」中钉死；每条 FR 均可写成验收用例。
  - **Success criteria are measurable**：通过。SC-001 ~ SC-009 均为可判定的比例 / 时长 / 一致性判据。
  - **Success criteria are technology-agnostic**：通过。未出现框架、数据库、模型名等实现词。
  - **All acceptance scenarios are defined**：通过。6 个用户故事各带 Given/When/Then 验收场景（16 条）。
  - **Edge cases are identified**：通过。「边界情况」列出 12 条（空本体、判分失败、得分缺失、
    中断、重复选择、无对象行为、多本体、对象去重、非本体 skill、超长裁剪、聚焦关闭等）。
  - **Scope is clearly bounded**：通过。「非目标」6 项 + 「影响面评估」界定两侧改动面
    （`admin-backend` / `admin-frontend` 判定为不改动）+ 口径决策 D1 ~ D9。
  - **Dependencies and assumptions identified**：通过。「假设」10 条 + 「上游依据」5 份既有规格
    （013 / 016 / 019 / 027 / 028）。
  - **All functional requirements have clear acceptance criteria**：通过。FR-001 ~ FR-045 与
    KFR-001 ~ KFR-006 均可映射到至少一条验收场景或一条成功标准；映射表在 `/speckit.plan`
    阶段逐条核验。
  - **User scenarios cover primary flows**：通过。领域 → 行为 → 功能 → 澄清 → 三层表示 → 既有能力
    不受影响，六条主流程齐备，且每条可独立测试。
  - **Feature meets measurable outcomes defined in Success Criteria**：通过。SC 与 FR 的对应关系
    可逐条核验，无悬空指标。
  - **No implementation details leak into specification**：通过。与上一项互为复核，
    结论一致（仅「假设」段落提及复用既有机制，属依赖说明而非实现规定）。
- 澄清收敛结论已回写 `spec.md` 的 `## Clarifications`、FR-015 / FR-017 / FR-045、
  「影响范围」、「影响面评估」、「口径决策」（D7 ~ D9）与「修订记录」（v0.2）。
- 校验迭代 3（2026-11-30，v0.3 追加「弹窗展示中文标题」口径）：16 项仍全部通过。
  - 新增 / 修订内容：术语表新增「人读标题（title）」与「展示口径（弹窗）」「展示口径（提示）」；
    FR-018 扩写为主展示文本口径；用户故事 4 补验收场景 6、7（中文标题展示 / 缺标题兜底）；
    「边界情况」补 2 条（缺标题兜底、所属本体与对象缺名兜底）；关键实体「澄清候选」标明主展示文本；
    SC-010 新增；口径决策 D10 新增；修订记录 v0.3。
  - **No implementation details**：仍通过——「人读标题」是本体既有字段的业务概念，
    未规定取字段的代码位置或渲染实现。
  - **Requirements are testable and unambiguous**：仍通过——FR-018 与 SC-010 给出可判定断言
    （主展示文本是中文标题 / 缺标题时兜底 / 不出现空标题 / 不出现英文名主位）。
  - **All acceptance scenarios are defined**：仍通过——用户故事 4 验收场景由 5 条增至 7 条。
  - **Scope is clearly bounded**：仍通过——展示口径只约束弹窗呈现，未扩展到本体内容维护，
    未要求改动既有提示渲染方式（口径 D10 已声明沿用）。
- 校验迭代 4（2026-11-30，v0.4 追加「澄清等待时间不计入耗时预算」口径）：16 项仍全部通过。
  - 新增 / 修订内容：新增需求组「五、耗时预算与计时口径」（FR-046 ~ FR-048）与 KFR-007；
    术语表补「耗时预算口径」；「边界情况」补 2 条（停留超预算不降级、断连不额外扣减）；
    用户故事 4 补验收场景 8；SC-007 修正基线口径（只计系统侧耗时）、新增 SC-011；
    「假设」补 1 条；口径决策 D11 新增；修订记录 v0.4。
  - **No implementation details**：仍通过——「暂停计时 → 恢复计时」是需求级的计时语义，
    未指定具体计时器实现或字段名（该实现细节留给 `/speckit.plan`）。
  - **Requirements are testable and unambiguous**：仍通过——FR-046 ~ FR-048 与 SC-011 给出
    可判定断言（用户停留超预算不降级、恢复后剩余预算与挂起前一致、挂起时限独立计时）。
  - **Success criteria are measurable**：仍通过——SC-007 的基线口径已修正为「不含用户思考时间」，
    与 FR-046 不再互相矛盾；SC-011 可由「停留超预算后仍正常响应」直接判定。
  - **Scope is clearly bounded**：仍通过——本次只调整计时口径，不改判定模型、不改挂起时限数值、
    不改既有聚焦预算的缺省值。
- 校验迭代 5（2026-11-30，`/speckit.analyze` 复核后的 v0.5 / v0.6 措辞收敛）：16 项仍全部通过。
  - 新增 / 修订内容：FR-035 裁剪优先级收敛为与改造前完全同序（v0.5）；FR-037 / FR-038 补留档
    顶层字段名 `layers` / `clarification`；SC-008 由「完全可用」改写为 5 条可判定无障碍要求；
    KFR-002 明确「轮次」= 判定模型调用次数；KFR-001 补「归属映射唯一实现、渲染层不得重算」；
    KFR-005 补日志落点 `src/logging.ts` 与六态事件；术语表补「功能 / 行为条目 / 函数条目」消歧；
    FR-041 补等价表述（v0.6）。
  - **Success criteria are measurable**：仍通过——SC-008 现为 5 条可逐条判定项（键盘可达、
    Esc 不丢已选、`role="alert"`、非颜色承载信息、`aria-live="polite"`）；SC-001 ~ SC-012 共 12 条。
  - **No implementation details**：仍通过——v0.6 的补强只增加**可判定性**与**契约键名**
    （`layers` / `clarification` 属留档对外形状，与既有 `behaviors[]` 同级），未规定代码位置。
  - **Requirements are testable and unambiguous**：仍通过——FR-037 / FR-038 的字段名与
    `data-model.md` §3.1 / §3.2 一致，KFR-005 的六态事件名可由日志断言逐条核验。
- 校验迭代 6（2026-12-01，用户追加的澄清弹窗界面口径 → spec v0.7）：16 项仍全部通过。
  - 新增 / 修订内容：FR-018 增补「MUST NOT 呈现得分」；FR-023 增补「MUST 展示剩余时间倒计时
    （剩余秒数、逐秒更新），归零即按跳过收尾并关闭弹窗」；FR-014 补等价表述
    （「行为与函数同时为空」≡「对象与功能同时为空」）；「展示口径（弹窗）」补候选不展示得分、
    标题固定文案、倒计时可见；新增 **SC-012**；`## Clarifications` 新增 Session 2026-12-01（3 问 3 答）。
  - **Success criteria are measurable**：仍通过——SC-012 给出 3 条可逐条判定项（0% 呈现得分、
    标题文案固定、倒计时可见且逐秒更新）。
  - **No implementation details**：仍通过——标题文案与「不展示得分」属**界面呈现口径**，
    未规定实现位置；得分字段保留在 wire 与留档中（仅排序 / 可观测），未要求改动判定模型。
  - **Requirements are testable and unambiguous**：仍通过——FR-014 的两种表述在「对象只由入选
    行为 / 函数派生」的前提下**恒等**，并注明 MUST 按同一判据实现，不会出现两套口径。
- 校验迭代 7（2026-12-01，澄清弹窗候选收窄为「只留中文标题」→ spec v0.8）：16 项仍全部通过。
  - 新增 / 修订内容：FR-018 收窄为「候选条目**只呈现中文人读标题**一条文本，MUST NOT 呈现
    英文标识名、类别 / 读写标签、所属对象、所属本体与得分」；SC-010 改为「100% 仅以中文人读标题呈现」；
    SC-008 ④ 改为「候选条目只呈现中文标题」；用户故事 4 验收场景 6 同步收紧；
    术语表「人读标题」、关键实体「澄清候选」、口径决策 D8 / D10、`## Clarifications` 同步改写。
  - **Success criteria are measurable**：仍通过——SC-010 给出可判定项「候选区域内不出现英文标识名、
    类别 / 读写标签、所属对象、所属本体」；SC 仍 12 条。
  - **No implementation details**：仍通过——只约束**展示什么**，不规定组件结构与文件位置；
    数据层字段（类别 / 本体 / 对象 / 得分）保留在留档，未规定存储实现。
  - **Requirements are testable and unambiguous**：仍通过——「只呈现中文标题」是单值判据，
    并保留「本体未写标题时以英文标识名兜底填入标题位」这一唯一例外，避免空标题。
  - **Scope is clearly bounded**：仍通过——本次只收窄弹窗展示，FR-022 的对象补全、
    留档明细与后端候选构造口径均不变。
- 校验迭代 8（2026-12-01，第二次 `/speckit.analyze` 复核 → spec v0.9）：16 项仍全部通过。
  - 修订内容：裁剪优先级统一为 FR-035 的 4 级；KFR-003 补数值（时限 300 秒 / 并发上限 3）；
    FR-023 补时限数值；FR-030 限定为「提示词呈现」并补「呈现两义消歧」；FR-038 补 `candidate_count`；
    SC-012 收窄（「0% 呈现得分」并入 SC-010）。
  - **Success criteria are measurable**：仍通过——SC 仍 12 条且每条可逐项判定。
  - **No implementation details**：仍通过——补的是**数值口径与判据**，未规定实现位置。
  - **Requirements are testable and unambiguous**：仍通过——裁剪优先级两处已同序；「呈现」两义已消歧。
- 下一步：三件套已产出，两次复核均完成，进入 `/speckit.implement`。


