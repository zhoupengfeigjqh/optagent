# 快速验证指南：意图聚焦分层组织与意图澄清（031）

- **规格**：[spec.md](./spec.md) ｜ **计划**：[plan.md](./plan.md)
- **数据模型**：[data-model.md](./data-model.md) ｜ **契约**：[contracts/](./contracts/)
- **日期**：2026-11-30
- **说明**：本文是**跑起来看效果**的指南，不是实现说明。测试只在宿主机本地执行（宪章原则三），
  容器只负责部署与运行。

---

## 0. 前置条件

| 项 | 要求 |
|---|---|
| 运行时 | Node.js ≥ 20 |
| 依赖 | `agent-backend` 与 `frontend` 各自 `npm ci`（或已有 `node_modules`） |
| 配置 | `agent-backend/config.yaml` 含 `intent_focus` 块（`base_url` / `api_key` 必填）；判定模型可达 |
| 数据 | 至少一个**本体 skill**（`SKILL.md` 头部 `metadata` 同时含 `ontology_id` 与 `ontology_name`），且其 `ontology.yaml` **非空**——否则澄清路径不可达 |
| 开关 | 该数字人的 SOUL frontmatter `intent_focus: true`（澄清**跟随**此开关，无独立开关，FR-045） |
| 平台 | Windows 本地开发 / Linux 容器部署；中文路径已被既有 `domain/fs-safe.ts` 覆盖 |

---

## 1. 一键门禁（两端各自单条命令）

```powershell
# 后端
cd agent-backend
npm run gate            # = typecheck && lint && test:coverage && build

# 前端
cd frontend
npm run lint
npm run typecheck
npm run test:coverage
npm run build
```

**期望**：全部退出码 0；覆盖率不低于 `frontend/vite.config.ts` 的全局阈值
（statements 81 / branches 78 / functions 74 / lines 82），且新增的
`src/composables/useClarificationGate.ts` 单列条目 80/80/80/80 达标。

**回归基线**：改造前后 `intent-focus` / `plan` / `next-actions` 相关既有测试 MUST 全绿——
这是「不破坏其他无关功能」的判定依据（spec SC-006）。

---

## 2. 单元验证（按能力分层）

### 2.1 三层结构

```powershell
cd agent-backend
npx vitest run tests/unit/intent-focus-layers.spec.ts
npx vitest run tests/unit/intent-focus-prompt.spec.ts
```

**期望**：

| 场景 | 期望结果 |
|---|---|
| 1 个本体领域 + 2 行为（各 1 对象）+ 1 函数（2 对象） | `domains=1`、`objects=3`、`capabilities=3`；函数出现在**两个**对象下 |
| 行为无 `concept` | 该行为计入 `capabilities`，`objectNames=[]`，**不生成空对象** |
| 非本体 skill 入选 | `objects` / `capabilities` 中**无**该领域任何条目 |
| 渲染 | 输出含「对象 {名}（{标识}）」「· 写行为：」「· 读行为：」「· 函数：」；**不含**「关键行为」「关键函数」两段标题 |
| 非本体 skill 渲染 | 输出 `技能 X（非本体技能）`，无对象段、无功能段 |
| 提示超长 | 按「路径行 → 取数行为行 → 函数条目 → 直接行为行」顺序丢弃；`truncated === true` |

### 2.2 澄清候选与校验

```powershell
npx vitest run tests/unit/intent-focus-clarification.spec.ts
npx vitest run tests/unit/clarification.spec.ts
```

**期望**：

| 场景 | 期望结果 |
|---|---|
| 8 个行为候选 + 9 个函数候选（均已判分） | 候选共 **10** 条：行为 5 条 + 函数 5 条，各按得分降序 |
| 得分并列 | 保持判分原序（`index` 升序） |
| 候选未判分（得分缺失） | **不进候选** |
| 候选 `label` | 为本体条目的**中文标题**；本体未写标题时为英文标识名 |
| 候选的展示层 | **只渲染 `label`**：界面上不出现英文标识名、类别 / 读写标签、所属对象、所属本体与得分（FR-018 / SC-010） |
| 候选 `score` 字段 | **仍参与排序与留档**，但**不进入展示层**（界面上不出现任何分数 / 百分比） |
| `validateClarificationSelection`（选 0 项） | 返回错误（「请至少选择一个聚焦点」） |
| `validateClarificationSelection`（选了不存在的 id） | 返回错误 |
| `validateClarificationSelection`（选 1 个合法 id） | 通过 |

### 2.3 计时暂停

```powershell
npx vitest run tests/unit/intent-focus-runner.spec.ts
```

**期望**：桩挂起期间推进 `now` 超过聚焦预算 → 澄清**仍能正常落定**，本轮**未**被判为聚焦超时降级；
挂起前后的系统侧耗时之和 ≤ 预算。

---

## 3. 端点与事件集成验证

```powershell
cd agent-backend
npm run test:integration
```

**期望**（`POST /api/threads/:id/clarification`）：

| 场景 | 期望 |
|---|---|
| 挂起存在 + `action=submit` + 合法 `selected` | `202` + `{ accepted: true, result: 'settled' }` |
| 重复提交同一 id | `202` + `result: 'already-resolved'`（幂等，**不重复并入**） |
| `action=submit` 但 `selected` 为空 | `400` + `CLARIFICATION_INVALID`；**挂起保持**，可改正后重提 |
| `action=submit` 且 `selected` 含未知 id | `400` + `CLARIFICATION_INVALID` |
| `action=reject` | `202`；本轮按「只有领域层」继续 |
| 挂起已超时 | `409` + `CLARIFICATION_EXPIRED` |
| id 不存在 | `404` + `CLARIFICATION_NOT_FOUND` |
| 请求体含未知字段 | `400` + `VALIDATION_FAILED` |

**SSE 验证**（同一 run 内）：

| 场景 | 期望 |
|---|---|
| 领域命中本体 skill 且对象与功能均空 | 收到**恰好 1 个** `intent_clarification_request`，`options` 非空且 ≤ 10 |
| 事件载荷 `title` | 「请问你想聚焦哪方面信息（可多选）」；`timeout_seconds` 为挂起时限（缺省 300） |
| 用户提交选择 | 后续 `focus.prompt` 的三层结构中含被选项；`plan` 正常启动（资格满足） |
| 用户跳过 | 本轮 `focus.prompt` 只含领域层；`plan.skipped(reason: 'no_focus_capability')` |
| 对象或功能已有命中 | **零个** `intent_clarification_request` |
| 意图聚焦关闭 | **零个**事件、零额外调用 |

---

## 4. 端到端手工验证（本地跑起来看）

```powershell
# 终端 1：后端
cd agent-backend
npm run dev            # http://localhost:3000

# 终端 2：前端
cd frontend
npm run dev            # http://localhost:5173（/api 代理到 3000）
```

### 4.1 场景 A：触发澄清并选择

1. 选一个已开启「意图聚焦」的数字人，进入会话。
2. 发送一条**宽泛**的话（例如只说领域名、不点具体对象），使**本体 skill 命中、但行为与函数都没命中**。
3. **期望**：流式过程中弹出澄清弹窗，标题为「请问你想聚焦哪方面信息（可多选）」；
   候选列表每行**只有中文标题**一条文本——不出现英文标识名、类别 / 读写标签、所属对象、所属本体，
   也不出现任何得分 / 百分比；弹窗内可见**剩余时间倒计时**（逐秒递减）。
4. 勾选 2 条 → 点「确认」。**期望**：弹窗关闭，本轮继续输出；
   回答的用词落在所选对象 / 功能上。

### 4.2 场景 B：跳过

1. 同 4.1 触发澄清 → 直接点「跳过」。
2. **期望**：弹窗关闭，本轮**不中断**、正常出答案；界面提示已跳过意图澄清。

### 4.3 场景 C：至少选一项

1. 同 4.1 触发澄清 → **不勾选任何项**。
2. **期望**：「确认」按钮为禁用态并给出原因提示；「跳过」仍可用。

### 4.4 场景 D：超时不降级

1. 同 4.1 触发澄清 → **放置不操作**（超过聚焦耗时预算）。
2. **期望**：挂起时限到达后弹窗自动关闭，本轮按「只有领域层」继续，**不出现**「聚焦超时」类降级提示。

### 4.5 场景 E：既有功能不回归

| 检查点 | 期望 |
|---|---|
| 下一步动作卡片 | 仍只来自「直接命中行为 + 下游发散行为」；函数与取数行为**不出现** |
| 上下游发散 | 图路径段照旧出现在提示末尾，独立成段 |
| 任务规划 | 开启规划时，规划提示词的「直接命中」段与系统提示词**层级一致**；进度条照旧 |
| 工具调用确认弹窗 | 行为与改造前一致（不出现澄清弹窗） |
| 术语替换弹窗 | 行为与改造前一致（发送前预检，与澄清互斥触发） |

### 4.6 场景 F：键盘与读屏（SC-008）

逐条对照 `spec.md` SC-008 的 5 条可判定要求：

| # | 操作 | 期望 |
|---|---|---|
| 1 | 弹窗打开后连续按 `Tab` | 「确认」「跳过」与每个候选复选框**均可达**（焦点环可见） |
| 2 | 焦点停在某候选复选框上按 `Space` / `Enter` | 该候选**被勾选**（`Tab` 不改变勾选状态） |
| 3 | 先勾选 2 条，再按 `Esc` | 弹窗按「跳过」关闭，**已选的 2 条不丢弃**（本轮按只有领域层继续） |
| 4 | 不勾选任何项，直接点「确认」 | 按钮禁用且给出原因；错误位以 `role="alert"` 呈现，读屏可播报 |
| 5 | 观察候选列表 | 每行**只有中文标题**；把页面调成灰度后标题与勾选状态**不丢失**；**候选区域内不出现英文标识名、类别 / 读写标签、所属对象、所属本体、得分等任何其他文本** |
| 6 | 观察倒计时 | 剩余秒数带 `aria-live="polite"`，读屏可播报，读屏不打断；数字**逐秒递减**，归零后弹窗按「跳过」关闭 |

> 复现命令：`npm run dev`（后端 3000 / 前端 5173），按 §4.1 触发澄清后按上表逐条操作。

### 4.7 场景 G：先看 demo（不启服务）

纯静态，双击即可打开（不依赖后端 / 不依赖构建）：

| Demo | 覆盖环节 | 能看到什么 |
|---|---|---|
| [demo/focus-layers.html](./demo/focus-layers.html) | 环节①② | 三个场景切换（**三层齐全 / 只命中领域→触发澄清 / 只有行为过阈值**）、判分明细与三类阈值、三层树、**系统与规划两处提示词并列（逐字一致）**、裁剪优先级、留档 `layers` + 既有字段 |
| [demo/clarification-flow.html](./demo/clarification-flow.html) | 环节③④ | 9 步时序（判分 → 候选 → 挂起 → SSE → 弹窗 → 提交 → 并入 → 发散铸提示 → 留档）、**四结局分支**（提交 / 跳过 / 超时 / 中断）、SSE payload、请求体、幂等、留档 `clarification` |
| [demo/clarification-dialog.html](./demo/clarification-dialog.html) | 环节③前端 | 弹窗交互：倒计时、多选、未选禁用、`role="alert"` 错误位、Esc 跳过不丢已选、灰度模式 |

- 弹窗 demo：打开后点「打开澄清弹窗」→ 候选 10 条（行为 5 + 函数 5），每行**只有中文标题**，
  无英文标识名 / 类别 / 对象 / 本体 / 得分；
- 勾选 2 条 → 「确认（2）」可用；不勾选 → 「确认」禁用并提示「请至少选择一个聚焦点」；
- 点「模拟后端 400」→ 出现 `role="alert"` 错误位，**已选不丢**；
- 按 `Esc` → 按跳过收尾，**已选保留**；
- 勾「灰度模式」→ 标题仍是**文本**，信息不丢失。

---

## 5. 留档核对

聚焦留档在**线程目录**下
（`agent-backend/.opt-agent/users/{uid}/user-data/{数字人}/threads/{threadId}/intent-focus.jsonl`）。

```powershell
Get-Content "agent-backend\.opt-agent\users\admin\user-data\<数字人>\threads\<threadId>\intent-focus.jsonl" -Tail 1 |
  ConvertFrom-Json | Select-Object -Property disposition, layers, clarification | ConvertTo-Json -Depth 8
```

**期望**：

| 场景 | 期望 |
|---|---|
| 有直接命中 | `layers.domains` / `layers.objects` / `layers.capabilities` 非空；`capabilities[].origin` ∈ `judged` / `rule` / `user`（036 起；本层不写 `direction`） |
| 触发过澄清 | `clarification.triggered === true`；`outcome` ∈ `selected` / `skipped` / `expired` / `aborted`；`candidate_count ≤ 10`；`selected` 为用户实际勾选的 id 数组（跳过 / 超时 / 中断时为空数组） |
| 未触发澄清 | `clarification.triggered === false` 或该键不存在 |
| 既有字段 | `behaviors[]` / `functions[]` / `concepts[]` / `tool_tip_behaviors[]` 的内容与改造前同构 |

---

## 6. 部署后非交互冒烟（宪章原则八）

```powershell
docker compose up -d --build
# ① 服务可达
curl -s -o NUL -w "%{http_code}" http://localhost:82/api/threads
# ② 既有端点状态码不变（登录态缺失时返回 401/403 即为正常）
curl -s -o NUL -w "%{http_code}" http://localhost:82/api/threads/00000000-0000-0000-0000-000000000000
```

**期望**：① `200`；② `401` / `403` / `404`（取决于登录态与线程是否存在），**不得** `500`。

> 冒烟只确认「部署本身成功」，**不替代**本地测试结论（宪章原则三 / 原则八）。
