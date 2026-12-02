# 契约：意图澄清（031）

- **规格**：[../spec.md](../spec.md) ｜ **数据模型**：[../data-model.md](../data-model.md) §2
- **日期**：2026-11-30
- **wire 约定**：全部 **snake_case**；仓库无自动 camelize/snakeize 工具，两侧**逐字段手写映射**

---

## 1. SSE 事件 `intent_clarification_request`（唯一新增事件）

```
event: intent_clarification_request
data: {"clarification_id":"i_m1x2y3_abcd","title":"请问你想聚焦哪方面信息（可多选）","options":[{"id":"b:order_scheduling::submit_purchase_order","label":"提交采购订单","description":"submit_purchase_order","group":"订单调度","tags":["写行为","对象：采购订单"],"score":0.62}],"min_select":1,"allow_skip":true,"timeout_seconds":300}
```

| 字段 | 类型 | 口径 |
|---|---|---|
| `clarification_id` | `string` | 挂起 id；前端回传时原样带回 |
| `title` | `string` | 弹窗标题；**固定文案「请问你想聚焦哪方面信息（可多选）」** |
| `options` | `ClarificationOption[]` | 候选清单；**空数组不应下发**（无候选即不发事件） |
| `min_select` | `number` | 至少选择数；当前恒为 1 |
| `allow_skip` | `boolean` | 是否允许跳过；当前恒为 `true` |
| `timeout_seconds` | `number` | 挂起时限（独立计时，缺省 300）；前端据此展示**剩余时间倒计时** |

### 1.1 候选项 `ClarificationOption`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | `string` | 候选标识，一次澄清内唯一且稳定（`b:` / `f:` 前缀 + `ontologyId::name`）；前端原样回传 |
| `label` | `string` | **弹窗唯一呈现项 = 中文人读标题**；本体未写标题时以英文标识名兜底（FR-018） |
| `description` | `string \| null` | 英文标识名；**仅数据层**（留档 / 排障），MUST NOT 渲染 |
| `group` | `string \| null` | 所属领域（本体名）；**仅数据层**，MUST NOT 渲染 |
| `tags` | `string[]` | 文本标签：行为 → `['写行为' \| '读行为', '对象：X']`；函数 → `['函数', '对象：X、Y']`；**仅数据层**，MUST NOT 渲染 |
| `score` | `number \| null` | 判分得分；**仅用于排序与留档，前端 MUST NOT 渲染**（FR-018 / SC-012）；取数行为类候选无分时为 `null` |

### 1.2 发点与频次

| 项 | 口径 |
|---|---|
| 发点 | 意图聚焦的澄清阶段（能力判分之后、发散与铸提示之前） |
| 频次 | 每轮**至多 1 次**；无候选、判分失败、聚焦关闭、走了既有跳过路径时**零发** |
| 持久化 | **不落盘、不进 `history.jsonl`、不进尾部块**；仅进 `intent-focus.jsonl` 的 `clarification` 字段（只写不读） |
| 载荷边界 | MUST NOT 携带用户原话、工具结果或本体全文 |
| 与 `interaction_request` 的关系 | 二者**互斥**：同一时刻只挂起一个；分流依据是挂起负载里 `clarification` 是否存在 |

### 1.3 前端消费

| 环节 | 口径 |
|---|---|
| 事件名常量 | `constants/events.ts` 的 `SSE_EVENT.INTENT_CLARIFICATION_REQUEST` |
| 解析 | `api/messages.ts` 的 `decodeStreamEvent` 新增分支；结构非法 → 整条丢弃返回 `null`（不产生半截弹窗） |
| 状态持有 | `useChatStream.ts` 的**独立** `pendingClarification` ref（不与 `pendingInteraction` 混用） |
| 渲染 | `ChatPanel.vue` 按 `pendingClarification` 挂载 `IntentClarifyDialog.vue`；候选行**只渲染 `options[].label`**（中文标题）+ 复选框 |
| 标题 | 服务端 `title` 下发，固定文案「请问你想聚焦哪方面信息（可多选）」；前端 MUST NOT 改写 |
| 倒计时 | 按 `timeout_seconds` 展示剩余秒数、**逐秒更新**；归零即按跳过收尾并关闭弹窗 |
| 候选元信息 | `options[].description` / `group` / `tags` / `score` **MUST NOT 被渲染**（只用于排序、留档与排障；FR-018 / SC-010 / SC-012） |
| 心跳 | 有澄清挂起时**不判 stalled**（用户在思考，不是系统卡住） |
| 清理 | `reset` / 终局（`done` / `error`）/ 网络错误 / `stop` 均清空 |
| 断连恢复 | `GET /api/threads/:id` 的 `pending_clarification` → `useThreads.refresh()` 回填 |

---

## 2. `POST /api/threads/:id/clarification`（唯一新增端点）

### 2.1 请求

```json
{ "clarification_id": "i_m1x2y3_abcd", "action": "submit", "selected": ["b:order_scheduling::submit_purchase_order"] }
```

| 字段 | 类型 | 必填 | 校验 |
|---|---|---|---|
| `clarification_id` | `string` | 是 | `minLength: 1` |
| `action` | `'submit' \| 'reject'` | 是 | 枚举 |
| `selected` | `string[]` | `action === 'submit'` 时是 | 每项必须是本轮候选 `id`；长度 ≥ `min_select`；MUST NOT 重复 |

- 请求体为 **strict 语义**：出现未知字段 → `400 VALIDATION_FAILED`。
  （实现不开 `additionalProperties: false`：Fastify 默认 `removeAdditional` 会静默删掉多余字段，
  那样 strict 就是空话；未知字段由 handler 显式比对后拒绝，对外行为与本条一致。）
- `action === 'reject'` 表示**跳过**：`selected` MUST NOT 出现（出现即 `400`）。

### 2.2 响应

| 状态码 | 体 | 场景 |
|---|---|---|
| `202` | `{ "accepted": true, "result": "settled" }` | 首次落定成功 |
| `202` | `{ "accepted": true, "result": "already-resolved" }` | 重复提交（幂等，返回首次结果） |
| `400` | `{ "error": { "code": "CLARIFICATION_INVALID", "message": "请至少选择一个聚焦点", "details": ["..."] } }` | 未选够 / 选了不存在的候选 / `reject` 时带了 `selected`；**挂起保持，可重提** |
| `404` | `{ "error": { "code": "CLARIFICATION_NOT_FOUND", "message": "该意图澄清不存在或已结束" } }` | 挂起不存在 / 非本线程 / 已落定后再次提交新选择 |
| `409` | `{ "error": { "code": "CLARIFICATION_EXPIRED", "message": "该意图澄清已超时" } }` | 挂起已超时 |

### 2.3 语义

| `action` | 后端行为 | 对聚焦的影响 |
|---|---|---|
| `submit` + 合法 `selected` | 落定 `submit`，`args = { selected }` | 勾选项**绕过阈值**并入直接命中（来源 `clarified`），并补全其关联对象（FR-022） |
| `reject` | 落定 `reject` | 无用户选择 → 本轮按「只有领域层」继续，不中断对话（FR-021） |
| 超时（服务端） | 落定 `expired` | 同 `reject` |
| 中断（用户停止 / 断连） | `gate.drain()` 落定 `reject/aborted` | 同 `reject`（FR-024） |

**幂等**：重复提交同一 `clarification_id` → 返回首次结果（`already-resolved`），
MUST NOT 二次并入聚焦点。

---

## 3. 线程详情的新增字段

`GET /api/threads/:id` 的响应新增**一个可选字段**：

```json
{ "pending_clarification": { "clarification_id": "…", "title": "…", "options": [ … ], "min_select": 1, "allow_skip": true, "timeout_seconds": 300, "remaining_seconds": 120 } }
```

| 项 | 口径 |
|---|---|
| 缺省 | `null`（无挂起） |
| 与 `pending_interaction` 的关系 | **并列**、语义独立：工具确认走 `pending_interaction`，意图澄清走 `pending_clarification`；两者不会同时非空 |
| 既有字段 | `pending_interaction` 的语义**不变**（仍只返回工具类挂起） |

---

## 4. 错误码与前端处置

| 错误码 | 前端处置 |
|---|---|
| `CLARIFICATION_INVALID` | **保留弹窗**并展示 `message`（用户可改正后重提）；不得清空已选 |
| `CLARIFICATION_NOT_FOUND` | 关闭弹窗 + toast 提示（挂起已不存在） |
| `CLARIFICATION_EXPIRED` | 关闭弹窗 + toast 提示（本轮已按跳过继续） |
| `VALIDATION_FAILED` | 关闭弹窗 + toast（请求体非法，属前端缺陷） |

> 对照既有 `useInteractionGate`：`SCHEMA_VALIDATION_FAILED` / `VALIDATION_FAILED` 保留弹窗，
> 其余清 pending 并 toast。澄清沿用同一处置口径。

---

## 5. 不变量

| 编号 | 不变量 |
|---|---|
| C-1 | 澄清请求与用户选择 MUST NOT 进对话历史、不作为用户可见消息出现在聊天区、不进记忆（FR-025） |
| C-2 | 澄清请求与用户选择 MUST NOT 进系统提示词的用户可见段落；只以「三层结构中的功能条目」形式进入聚焦提示 |
| C-3 | 既有 `interaction_request` 事件、`POST /api/threads/:id/interaction` 端点、`pending_interaction` 字段的 wire 与语义 MUST NOT 变更 |
| C-4 | 澄清挂起 MUST 有界（时限 + 并发上限）；超时与中断 MUST 有确定的收尾路径 |
| C-5 | 澄清失败（构造异常、挂起异常、提交异常）MUST 降级为「不澄清、按只有领域层继续」，MUST NOT 中断本轮对话 |
| C-6 | 候选总数 MUST ≤ 10（行为全局 top5 + 函数全局 top5） |
