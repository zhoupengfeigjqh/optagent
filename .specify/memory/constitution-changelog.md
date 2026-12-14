# optagent 宪章变更日志 (Constitution Changelog)

本文件是 `constitution.md` 的**完整修订台账**：2026-10-12 由宪章文首「同步影响报告」
**逐字拆分**而来（内容未改写、未删减），此后每次修订的明细也登记在这里。
宪章文首从此只保留"当前版本 + 最近一次修订摘要 + 仍生效的待办与口径"（规范性摘要）。

- 规范落点：宪章正文是唯一规范来源；本文件只作**记录与追溯**，两者冲突时以宪章正文为准。
- 规则依据：宪章「治理 § 修订程序」——修订 MUST 写明变更理由，并把完整明细登记到本文件。
- 版本编号沿用历史（1.0.0 → 2.2.0）；规格文档中出现的「宪章 2.0.0 / 2.0.2 / 2.1.1 / 2.2.0…」
  即指本文件的对应条目。

---

## 2.3.1（2026-12-14）Agent 前端命名统一

本次修订 (2.3.0 → 2.3.1) 判定为 PATCH：只改子项目标识名与路径，不新增、不删除、
不改写任何原则条文的语义。

变更理由（用户 2026-12-14 提出）:
  - 目录名 `frontend` 与对侧 `agent-backend` 不对称，而 `admin-backend` ↔ `admin-frontend` 是对称的；
  - 运维与排障全部以 compose 服务名为真名（`docker compose logs/exec/up`、gateway upstream、
    镜像标签 `optagent-<service>`），只改目录会留下"目录一个名、服务另一个名"的长期不一致。

修改范围:
  - 目录：`frontend/` → `agent-frontend/`（`git mv`，保留文件历史）；
  - `docker-compose.yml`：服务键 `frontend` → `agent-frontend`、`depends_on` 同改、
    `build: ./agent-frontend`；`container_name` 保留 `optagent-frontend`（避免 `optagent-agent-frontend` 叠字）；
  - `gateway/nginx.conf`：`proxy_pass http://frontend:80` → `http://agent-frontend:80`；
  - 宪章正文 6 处子项目名：文首待办 1、开篇子项目清单、原则七、原则八、技术栈「组成与端口」、
    治理「受约束的子项目」；
  - `README.md`：服务表、仓库结构树、本地开发命令、compose 启动命令、门禁表、源码路径引用。

未改（已实测零引用，无需动作）:
  - `agent-backend` / `admin-backend` / `admin-frontend` 源码；
  - 各服务 `.env` 与运行态数据（`admin-backend/.platform-data`、`agent-backend/.opt-agent`）；
  - 历史 `specs/**`：保留原表述，其中的 `frontend/` 指代同一子项目的旧名。

部署注意: 服务名变更后 MUST 先 `docker compose down --remove-orphans` 再 `up -d --build`，
  否则旧 `frontend` 容器成为孤儿；镜像标签由 `optagent-frontend` 变为 `optagent-agent-frontend`。

---

## 2.3.0（2026-11-26）注释极简

本次修订 (2.2.0 → 2.3.0) 判定为 MINOR:
  理由：对原则二（代码质量与模块化边界）的**实质性扩展**——把"注释说明为什么"升级为
  "注释默认不存在，只有代码无法表达的为什么才可留存"，并首次写入删除口径与工具指令豁免。

变更理由（用户 2026-11-26 提出）:
  - 仓库内代码与配置文件的注释过多、过长，且部分注释的逻辑已与实现脱节；
  - 注释被当成"后续开发的重要参考"是错误期待——正确的参考是代码本身与类型定义；
  - 啰嗦注释提高阅读成本，还会制造"第二份真相"（注释与代码不一致时无人察觉）。

修改的原则:
  - 二、代码质量与模块化边界：原条文"命名与注释 MUST 说明'为什么'，MUST NOT 用注释复述代码"
    替换为「注释极简（NON-NEGOTIABLE）」五条子规则：
    ① 注释 MUST 简洁清晰、不冗余啰嗦；理解代码 MUST 以读代码为准，MUST NOT 以注释为参考；
    ② 允许留存的注释 MUST 表达代码无法表达的信息并压缩到最短必要句；
    ③ 五类 MUST NOT 留存（复述代码 / 过程流水账 / 设计宣讲 / 过期实现说明 / 装饰性横幅与复读型 JSDoc）；
    ④ 改动即清旧注释：修改代码或配置后 MUST 同步删除或改写对应旧注释，MUST NOT 留下与实现不一致的注释；
    ⑤ 工具指令原样保留（`eslint-disable*`、`@ts-*`、`/// <reference>`、`@vitest-environment`、
       `prettier-ignore`、`/*#__PURE__*/`、`@vite-ignore`、`TODO`/`FIXME`）；
    ⑥ 注释 MUST NOT 承载契约或需求，新增注释视为技术债。
  - 原则二的"理由"段补充：注释是会随代码漂移的第二份真相。

修改的非原则章节:
  - 治理 § 适用范围与不追溯：新增"一次性例外（2026-11-26）"——授权四侧存量注释清理，
    仅删减/压缩注释、不改代码行为，清理后 MUST 跑通各侧本地门禁。

新增章节: 无。删除章节: 无。

配套实施（同次改动）:
  - 范围：`agent-backend` / `frontend` / `admin-backend` / `admin-frontend` 的 `src`、`tests`
    与各自配置文件（`vitest.config.ts`、`eslint.config.mjs`、`vite.config.ts`），以及仓库根
    `docker-compose.yml`、`gateway/nginx.conf`、`frontend|admin-frontend/nginx.conf`、
    四个 `Dockerfile`、`agent-backend/config.yaml` 与 `config.example.yaml`。
  - 结果：901 个文件改动，删 26662 行 / 增 513 行（新增主要是空 `catch` 块的一句说明与
    配置重排）。分侧注释删除：`agent-backend` 3428、`frontend` 3915、`admin-backend` 1013、
    `admin-frontend` 986。工具指令（`eslint-disable*`、`@ts-*` 等）原样保留。
  - 未触碰：`frontend/src/views/demo/**`、`frontend/src/views/datapage/**`（由该区域负责人处置，
    2026-10-12 用户已明确不再改动）；各侧 `package-lock.json`、`dist/`、`.opt-agent/`。
  - 验证（均本地）：`agent-backend` typecheck / lint / 单元 122 文件 1670 用例 / 集成 31 文件
    280 用例全绿；`frontend` typecheck 0 error、lint 0 error（5 条存量 warning）、128 文件
    1484 用例全绿；`admin-backend` typecheck / lint / 58 文件 725 用例全绿；`admin-frontend`
    typecheck / lint / 57 文件 687 用例全绿。`config.yaml` / `config.example.yaml` 仍可正常解析。
  - 已知限制：`frontend` 默认并发（每文件一个 jsdom worker）在开发机上会因资源不足出现
    `Worker exited unexpectedly with exit code 134`；以 `--pool=forks --maxWorkers=4` 复跑全绿，
    与本次注释清理无关。

待确认（deferred）:
  - 仓库内 Python 子项目（`ocr-service` / `jev-service` / `bom-service` / `fresh-service-*` /
    `laya-service`）不在四侧受约束范围内，其注释未纳入本次清理；是否纳入需另行确认。

---

## 原「同步影响报告」全文（逐字保留，含版本变更列表与 7 次修订明细）

版本变更: 无版本（未填充的模板骨架） → 1.0.0（首次落地）
          → 1.1.0（新增"适用范围与不追溯"）
          → 1.2.0（测试执行环境改为分层：本地反馈 + 容器门禁）
          → 1.3.0（新增原则八：测试与部署的简单可控）
          → 2.0.0（测试环境改为**仅本地**；容器职责收缩为"只做部署"）
          → 2.0.1（非语义补记：关闭已解决待办、登记 ESLint 配置缺口与前端覆盖率现状）
          → 2.0.2（非语义补记：前端补 utils 测试后，缺口形态由"门禁红"改写为"20 模块仍为 0%"）
          → 2.1.0（新增原则九：优雅降级与故障可观测）
          → 2.1.1（非语义补记：清理存量门禁红灯、界定 lint 覆盖范围、拆分触及的超限文件、上调覆盖率地板）
          → 2.1.2（非语义补记：**处置变更**——上述存量清理与拆分已按用户要求整体回滚，2.1.1 的门禁登记作废）
          → 2.2.0（新增：明确受约束子项目为 `agent-backend` / `admin-backend` / `frontend` / `admin-frontend` 四侧）

本次修订 (2.1.2 → 2.2.0，2026-10-12) 判定为 MINOR:
  理由：把宪章的**适用对象**由"两侧（`agent-backend` + `frontend`）"扩展为"四侧"
  （+ `admin-backend`（数字人管理平台：管理服务）+ `admin-frontend`（数字人管理平台：管理界面））——
  直接改变"谁必须遵守"，属「治理 § 版本策略」中"对既有原则的实质性扩展"，故 MINOR
  （不是 PATCH 的措辞澄清）。

  修改的条文（**未新增、未删除任何原则**，只改适用对象 + 一处既有失实更正）:
  - 文首适用范围：约束对象由"二者（两侧）"改为四个子项目，并明确跨侧契约 / 共享数据的
    改动 MUST 同步评估、同步修改。
  - 原则七（接口契约与前后端一致性）：首句"本项目由 `agent-backend` 与 `frontend` 共同构成"
    → 四侧；"两侧影响 / 同步修改两侧" → "相关各侧"（规则语义不变，仅适用面扩展）。
  - 原则八（测试与部署的简单可控）："前后端对称"的枚举由两者 → 四个子项目。
    已核对：四者 `package.json` 均具备 `lint` / `typecheck` / `test` / `test:coverage` /
    `check:lines` / `check:deps` 等本地门禁脚本，故本条扩展**不产生新的未达标项**。
  - 技术栈与工程约束（§ 组成与端口之后的工具链条）："工具链大版本 MUST **两侧**一致"
    → "MUST 在**四个子项目间**一致"。已核对四者 `package.json`：TS `^6.0.3`、
    ESLint `^10.10.0`、Vitest `^5.0.0`、`engines.node >= 20`，同样不产生新的未达标项。
  - 治理 § 适用范围与不追溯：新增"受约束的子项目"说明（四个子项目一致适用本节与全部原则）。
  - 原则一：规格目录路径 `agent-backend/specs/NNN-*/`、`frontend/specs/NNN-*/` 更正为
    `specs/NNN-*/`（实测四个子项目均无 `specs/` 目录；`.specify/feature.json` 指向
    `specs/001-digital-human-platform`）。**顺带更正既有失实之处，不改任何原则语义。**

  修改的原则: 无新增、无删除（原则七 / 原则八 的适用对象由两侧扩为四侧）。
  新增章节: 无。删除章节: 无。

  待确认（deferred，需人工补充）:
  - 仓库内另有 `gateway`、`ocr-service`、`jev-service` 三个子项目，本次**未**列入受约束范围；
    是否纳入 MUST 由用户另行确认。
  - 「技术栈与工程约束 § 组成与端口」目前只登记 `gateway` / `frontend` / `agent-backend` /
    `ocr-service`，未含 `admin-backend` / `admin-frontend` 的端口与部署位置；补齐需其端口信息，
    本次不臆测。

  **处置变更（回滚）**：甘特演示区（`frontend/src/views/demo/**`）与解析结果页
  （`frontend/src/views/datapage/**`）由其他人负责，用户明确要求**不再改动**，
  故把 2.1.1 第 1、3、3b 条登记的"存量门禁清理"与"超限文件拆分"整体回滚到该区域
  改动前的状态（`git checkout HEAD` 恢复受控文件 + 删除新增文件）：

  | 项 | 2.1.1 登记 | 回滚后实测（2026-10-12） |
  |---|---|---|
  | 该两个目录相对 HEAD | 死代码清理 + 类型/真实缺陷修复 + 3 个超限文件拆分 | **零改动**（`git status` 无输出） |
  | 拆分产物（4 个文件） | `task-result.columns.ts`(52) / `gantt-demo.data.ts`(364) / `urgent-insert-result.gantt.data.ts`(325) / `urgent-insert-result.gantt-after.data.ts`(262) | **已删除，均不存在** |
  | `npm run lint` | 0 error（余 34 warnings） | **50 problems（16 errors / 34 warnings）** |
  | `npm run typecheck` | 0 error | **10 errors** |
  | 单文件 ≤500 行 | 触及的 3 个原超限文件均已拆分 | `urgent-insert-result.data.ts` **970**、`gantt-demo.vue` **603**、`task-result.vue` **507**（超限，属存量） |
  | 测试 | 47 文件 / 580 用例 | **43 文件 / 562 用例全绿**（差额即回滚时删掉的 5 个 spec / 21 用例） |

  **回滚范围**：仅 `frontend/src/views/demo/**` 与 `frontend/src/views/datapage/**` 两个目录
  （含其上的一次性清理与拆分产物）。**未回滚、继续有效**：
  - `frontend/src/router/index.ts` 的未使用参数修复 —— `typecheck` 因此比 2.1.1 登记的 11 条
    少 1 条，回滚后为 **10** 条；
  - `frontend/eslint.config.mjs` 的**按路径放开**（对 `z-gantt*` / `z-table` / `views/datapage/**`
    / `views/demo/**` 关闭 4 条与搬运方式绑定的规则）—— `lint` 由 2.1.1 登记的 100 errors 降到
    **16** errors，主因即此；`src/components/z-gantt*`、`src/components/z-table/**` 在本轮清理中
    本就**未做代码改动**（只靠上述放开），故不存在"回滚波及"。
  上述两处保留，以及"`views/**` 不加入覆盖率模块阈值清单"的口径，均**仍然有效**。

  上述 16 条 lint error 与 10 条 typecheck error **全部落在回滚回来的文件内**，其它文件为 0。
  其中 4 条 typecheck error 是**真实缺陷**：`task-result.vue` 的 `card.label` / `item.label`
  指向数据源里不存在的字段（指标卡标题与图例**渲染为空**）、`ColumnConfig.customRender`
  签名与数据源实际形状不符。按「治理 § 适用范围与不追溯」，这些缺陷与超限行数
  **保持原状、由该区域的负责人处置**；本报告只登记现状，**MUST NOT** 被读成
  "存量已达标"，也**MUST NOT** 被读成"红灯可以不处理"。

  逐条更正 2.1.1：
  - 第 1 条（存量门禁红灯清理）：**已回滚**，其结论（`lint` 0 error、`typecheck` 0 error、
    `build` 通过）不再成立；实际状态见上表。
  - 第 3 条（超限文件拆分）：**已回滚**，4 个拆分产物文件已删除，3 个原文件恢复为
    968 / 601 / 507 行。该条确立的口径（"MUST NOT 新增或**保留**超过 500 行的文件"，
    治理把"本次实际改动的文件"纳入适用 ⇒ **触及即拆、不得登记为债务**）**仍然有效**，
    只是本次不再通过修改上述区域来兑现。
  - 第 3b 条（新增模块的覆盖率口径边界）：随第 3 条一并回滚（相关模块已不存在）；
    `vite.config.ts` 的覆盖率地板与本区域无关，**未回滚**。
  - 第 2 条（覆盖率地板上调 53/59/42/52）：**未回滚**，仍然有效。

  修改的原则: 无。
  修改的非原则章节: 无（仅在本报告内更正登记，并同步 `specs/006-mention-popup/` 的
  `tasks.md` / `plan.md` / `spec.md` 中受影响的三处记录）。

本次修订 (2.1.0 → 2.1.1，2026-10-12) 判定为 PATCH:
  理由：未改动任何原则条文与非原则章节的规范内容，只是把"门禁现状"如实登记进本报告。

  1. 【2026-10-12 处置变更：**本条已整体回滚**，结论不再成立，见 2.1.2】**存量门禁红灯清理**（此前门禁长期为空转，特此登记）：
     `frontend` 实测 `npm run lint` **100 errors / 34 warnings**、`npm run typecheck`
     **11 errors**，全部落在 `src/views/demo/**`、`src/views/datapage/**`、
     `src/components/z-gantt*`、`src/components/z-table/**`、`src/router/index.ts`
     等**与当前特性无关的存量文件**——即此前若干提交里"门禁已通过"的结论并不成立。
     本项由用户显式拍板处理，不是借特性改动顺手夹带。
     处置按「治理 § 适用范围与不追溯」**不重写存量代码**：
     - 机械死代码清理 16 处（`no-unused-vars`：未使用的导入 / 局部量 / 参数）；
     - 类型与真实缺陷修复：`router/index.ts` 未使用参数；`task-result.vue` 的
       `card.label` / `item.label` 指向数据源里不存在的字段 → 改为 `title`
       （**这是一个"指标卡标题与图例渲染为空"的真实缺陷**）；
       `ColumnConfig.customRender` 签名对齐数据源的实际形状。
     - `eslint.config.mjs` **按路径**新增一段 override：对移植 / 第三方来源的树
       （`z-gantt*` / `z-table` / `views/datapage/**` / `views/demo/**`）关闭四条
       "与搬运方式绑定"的规则（`no-explicit-any`、`no-this-alias`、
       `no-unsafe-function-type`、`vue/multi-word-component-names`），其余规则照常生效。
       **MUST NOT** 把整棵树塞进 `ignores`（那会把真问题一并放过）：`no-unused-vars`
       就没有放开，故那 16 处是清掉而非忽略。
     - 结果：`lint` **0 error**（余 34 warnings，均为存量模板属性顺序等纯观感项）。
       **未**用 `--fix` 批量改写——其中 `vue/attribute-hyphenation` 会改
       `v-model:activeKey` 这类**指令参数名**，属破坏性改写。`typecheck` 0 error、
       `build` 通过。**MUST NOT** 把本次清理当作"存量已达标"的结论。
  2. **前端覆盖率地板上调**：48/55/38/47 → **53/59/42/52**（2026-10-12 实测
     54.28/60.47/43.03/53.17），仍取"略低于实测值"。符合 2.0.2 确立的"只上不下"。
  3. 【2026-10-12 处置变更：**本条已整体回滚**（4 个拆分产物已删除、原文件恢复为 968/601/507 行），
     但其"触及即拆"的口径仍然有效——见 2.1.2】**改动触及的存量超限文件已按原则二拆分**（口径澄清）：原则二写的是"**MUST NOT 新增或
     保留**超过 500 行的文件"，配合「治理 § 适用范围与不追溯」把"本次需求实际改动的文件"
     纳入适用，结论是——**改动触及的超限文件必须在本次拆到线下，而不是登记为债务**。
     本次按此执行（此前的"登记债务即可"判断已纠正）：
     - `views/datapage/task-result.vue` 507 → **482** + 抽出 `task-result.columns.ts`（52）；
     - `views/demo/gantt-demo.vue` 601 → **251** + 抽出 `gantt-demo.data.ts`（364）；
     - `views/demo/urgent-insert-result.data.ts` 968 → **411** +
       `urgent-insert-result.gantt.data.ts`（325）+ `urgent-insert-result.gantt-after.data.ts`（262）。
     三条处置原则：① 逐字搬运、不改数据与行为；② 导入路径经原文件 **re-export 保持不变**
     （对齐 002 的先例，导入方零改动）；③ 新模块按原则三各配**同目录同名 spec**（共 5 个测试文件 /
     18 用例），因此"拆分不可验证"这一顾虑不成立。
     **MUST NOT** 把本条读成"存量超限文件要发动专项拆分"——它只覆盖**本次改动实际触及**的文件。
  3b. 【2026-10-12 处置变更：**本条随第 3 条一并回滚**（相关模块已不存在），见 2.1.2】**覆盖率口径的边界（登记，勿误用）**：本次新增模块全部落在 `src/views/**`。原则三把
     覆盖率门禁的范围限定在 `src/api` / `src/composables` / `src/utils`，故这些模块**不加入
     模块阈值清单**（纳入需先扩 `coverage.include`，会把全部移植页拖进分母、等于废掉地板）；
     它们按原则三**补同名 spec** 的义务已履行。**MUST NOT** 把本条当作"新增模块可以没有测试"的依据。

  修改的原则: 无。
  修改的非原则章节: 无（仅在本报告内登记现状与待办）。

本次修订 (2.0.2 → 2.1.0，2026-09-17) 判定为 MINOR:
  理由：按「治理 § 版本策略」，新增原则属 MINOR。变更理由：
  - "失败时用户看到什么"的降级决策在本项目已反复出现（SSE 断连重连与快照重建、
    HITL 交互门超时收尾、外部服务调用超时），此前全靠临场决策，无评审依据；
  - "优雅降级"与"不掩盖问题"天然互斥（最易写的是静默 catch + 缺省值），
    原则八已确立"假绿比不测更危险"的价值观，本原则将其推广到运行期行为；
  - 触发面窄（只约束影响用户体验的调用/功能模块），每条均可评审判定：
    降级点、用户可见状态、原始错误去向、重试有界性。

修改的原则:
  - 新增「九、优雅降级与故障可观测」：追加于原则八之后（沿用 1.1.0 编号兼容性约定：
    既有原则语义不变，新增原则一律追加）。含五条 MUST：
    ① 影响用户体验的调用/功能模块设计时 MUST 做降级/容错分析（识别失败模式与
      用户可见行为）；② 降级 MUST 让用户可感知当前状态，MUST NOT 假装正常；
    ③ 原始错误 MUST 落结构化日志/审计（含关联线索），静默吞错视为违规；
    ④ 重试与超时 MUST 有界并暴露等待状态；⑤ 降级路径 MUST 有测试覆盖（衔接原则三）。

修改的非原则章节:
  - 无。其余原则与章节未改动；与原则三（异常流程测试）、原则四（无障碍）、
    原则五（一致性）的边界已在分析中确认不重叠，未改其条文。

本次修订 (2.0.1 → 2.0.2，2026-09-15) 判定为 PATCH:
  理由：仅更新文首"同步影响报告"中前端覆盖率待办的**现状描述**与约束口径
  （补测后地板只可上调），未改动任何原则、未改动非原则章节的规范内容。

本次修订 (2.0.0 → 2.0.1，2026-09-15) 判定为 PATCH:
  理由：仅更新文首"同步影响报告"中的待办项状态与新增待办，未改动任何原则、
  未改动非原则章节的规范内容。按「治理 § 版本策略」属"非语义调整"。

本次修订 (1.3.0 → 2.0.0，2026-09-15) 判定为 MAJOR:
  理由：原则三（NON-NEGOTIABLE）的核心约束被**向后不兼容地重定义**——
  验收证据的来源由"容器内运行结果"改为"本地运行结果"；
  原先合规的"以容器内结果作为验收证据"在新版下不再被承认。
  按「治理 § 版本策略」，原则的重定义属 MAJOR。

修改的原则:
  - 三、测试完备性 (NON-NEGOTIABLE)：测试执行环境由"分层（本地反馈 + 容器门禁）"
    改为"**本地为唯一测试环境**"，容器 MUST NOT 承担任何测试职责。
  - 八、测试与部署的简单可控：删除"容器内门禁服务"与"门禁默认自带 `--build` 重建"
    两条（不再适用）；改为"本地一条命令跑门禁""门禁 MUST 从当前源码重新构建、
    MUST NOT 依赖仓库内的陈旧产物"。保留并强化"部署后 MUST 有非交互冒烟确认"。

修改的非原则章节:
  - 「技术栈与工程约束」：原"容器化唯一形态（交付与验收）"改为
    「**容器职责＝交付与运行**」——容器只做镜像构建、部署与运行；
    测试、lint、类型检查、覆盖率 MUST 在宿主机本地执行。
  - 「开发工作流与质量门禁」：门禁改为"全部 MUST 通过，且 MUST 在**本地**执行"；
    容器相关步骤收敛为"部署 + 非交互冒烟确认"。

关闭的待办:
  - 「为 `frontend` 补齐容器内测试服务」（1.3.0 记入的必须项）：本次修订后**不再需要**，
    待办关闭——该缺口随"容器不承担测试职责"而消失。

已关闭的待办（2026-09-15 补记）:
  - 「后端是否配置 lint 脚本」：脚本存在（`"lint": "eslint ."`），但**全仓库缺少
    `eslint.config.*`**，导致两个子项目的 `npm run lint` 长期以退出码 2 失败、
    本宪章门禁中该项实为空转。现已补齐前后端各自的 ESLint flat config
    （用 `.mjs` 以避开 ESLint 加载 TS 配置所需的 `jiti`，零新增依赖），
    `npm run lint` 前后端均通过。**该缺口此前未被任何记录覆盖，特此登记。**
  - 「`agent-backend` 补覆盖率脚本与阈值配置」：已补 `test:coverage` 脚本与
    `vitest.config.ts`——按「不追溯」分两层：全局"防倒退地板"（略低于实测值）
    + 受门禁约束模块按 80% 校验（`src/domain/dirs.ts` 实测语句覆盖率 92.94%）。
    新增或改动模块时 MUST 把该模块加入模块阈值清单。

新增待办（本次暴露）:
  - **前端覆盖率缺口（未闭合）**：`frontend` 已补 `src/utils/**` 六个模块、114 个用例
    （语句覆盖率 92.55%~100%，全部达标），并把覆盖率门禁改为与后端同口径的两层结构
    （全局"防倒退地板" 14/22/8/14 + 受约束模块 80%），`npm run test:coverage` 现已通过。
    **但这不等于缺口闭合**：`src/api/**` 与 `src/composables/**` 仍有大量模块为 0%，
    当前仅由地板托底（2026-10-12 补记：`006-mention-popup` 只让 `composables/useFileMention.ts`
    的**改动部分**有了覆盖，未构成该模块的补齐）。按「不追溯」，MUST NOT 为存量模块发起
    覆盖率补齐专项；这些模块的补测顺序与范围 MUST 在下一个特性的 `plan.md` 中给出结论。
    该地板 MUST 随补测**上调**、MUST NOT 下调——下调即是本宪章反复禁止的假绿；
    最近一次上调见 2.1.1（53/59/42/52）。
  - 是否补 `test:watch`（前端已有、后端缺）由实现阶段决定，宪章不强制。

⚠️ 本次修订已如实登记的技术后果与风险（**不是反对意见，是变更后果的记录**）:
  - 开发机为 **Windows**，交付目标为 **Linux 容器**：本地测试无法覆盖 Linux 侧行为。
  - 已知差异源：原生模块 `better-sqlite3` 的二进制、文件系统大小写敏感性、
    非 ASCII 路径行为（`domain/fs-safe.ts` 正是为该差异而生）、行尾符。
  - 已内置的两道最小保险（均不依赖容器测试）：
    ① 原则三要求"涉及平台相关行为的改动 MUST 在 `plan.md` 的 Complexity Tracking 中
       登记该风险与被否决的替代方案"；
    ② 原则八要求"部署后 MUST 执行一次非交互冒烟确认"——只证明服务可达与关键接口
       状态码符合预期，MUST NOT 替代测试结论。
  - 若日后出现"本地全绿、部署后不工作"的实例，MUST 走「治理 § 修订程序」重新评估本条款，
    MUST NOT 以静默方式恢复容器测试或绕过本宪章。

被本次修订取代的结论:
  - 1.2.0「测试执行环境（分层）」→ 被 2.0.0 的"仅本地"取代。
  - 1.3.0「容器内门禁 + 一条命令跑容器门禁」「前后端各具备容器内门禁服务」→ 同上。

1.1.0 结论沿用（仍然有效）:
  - 治理 § 适用范围与不追溯：宪章不回溯存量代码，只作用于新编写代码与本次需求实际改动的
    文件/模块；MUST NOT 组织回溯性的重测、补覆盖率或重构专项。
  - 编号兼容性：原则二/三/四/五/六 的既有语义保持不变，新增原则一律追加在其后。
  - 批准日期 (RATIFICATION_DATE) 取 2026-09-14：仓库内不存在更早的已批准记录，
    若团队另有更早的批准日期，请手动修正版本行并同步本报告。

历史: 1.1.0 关闭的待办「后端是否配置 lint 脚本」已确认存在（`"lint": "eslint ."`）。
