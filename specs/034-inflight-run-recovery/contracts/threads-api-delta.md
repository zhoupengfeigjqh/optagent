# 034 契约增量：会话列表与详情

> 只记录与本次改动相关的字段与语义。**无新增端点、无新增错误码、SSE 事件不变**。所有新增字段可选，旧客户端忽略即可。

## 1. `GET /api/threads`

**变更**：每项新增可选字段 `running`。

```jsonc
[
  {
    "thread_id": "0f0c…",
    "agent_name": "数字人A",
    "title": "帮我查一下库存",
    "created_at": "2026-12-02T06:10:00.000Z",
    "updated_at": "2026-12-02T06:10:03.000Z",
    "running": true,          // 新增；缺省 false
    "source": {               // 既有，可选
      "type": "scheduled_task",
      "task_id": "…",
      "task_name": "…",
      "triggered_at": "…"
    }
  }
]
```

**语义**

- 返回集合＝「已开始过至少一轮」**或**「当前有活跃轮次」；从未开始过轮次的会话不返回。
- `running` 与 `GET /api/threads/:id` 的 `running` 同源（`runManager.hasActive`），反映**请求时刻**的瞬时状态。
- 排序仍按 `updated_at` 倒序；轮次开始时即推进 `updated_at`，因此进行中的会话排在最前。
- 正常路径只读各会话 `meta.json`，不逐条读 `history.jsonl`。

**兼容**

| 客户端 | 行为 |
|---|---|
| 旧客户端 | 忽略 `running`；集合范围变大（进行中的会话也会出现），这是本次修复的目标 |
| 新客户端 | 用 `running` 渲染「生成中」标记 |

## 2. `GET /api/threads/:id`

**响应不变**（`running` / `pending_interaction` / `pending_clarification` 均已有）。**语义澄清**：

- 轮次进行中时，`messages` / `total` 已包含本轮 user 消息（写入先行）；assistant 消息在本轮收尾后才出现。
- 空壳会话（`total === 0 && running === false`）仍返回 200；客户端 MUST 视为「不可恢复」并回空态，MUST NOT 视为「已删除」。

```jsonc
{
  "thread_id": "…",
  "total": 3,                      // 进行中：含本轮 user 行
  "messages": [ /* 分页，尾部一页 */ ],
  "running": true,
  "pending_interaction": null,
  "pending_clarification": null
}
```

## 3. `POST /api/threads/:id/messages`

**请求/响应 schema 不变**（`client_message_id` 为 033 既有可选字段）。**行为增量**：

| 情形 | 行为 |
|---|---|
| 同 `client_message_id` 已存在 **user + assistant** 且 `content` 一致 | 沿 033：回放既有结果，不重跑（不变） |
| 同 `client_message_id` 已存在 **仅 user**（上一轮进行中或已中断），`content` 一致 | **复用该 user 行**，不新增；只在本轮收尾时追加 assistant |
| 同 `client_message_id` 已存在但 `content` 不同 | 按新请求执行（沿 033），新增一对消息 |
| 本轮已在进行 | `409 THREAD_RUN_ACTIVE`（不变） |

**副作用顺序**（服务端内部契约）：写 `first_turn_at` → 落 user 行 → 开跑；收尾只写 assistant。

## 4. `POST /api/threads/:id/stop`

**行为不变**：`{ stopped: boolean }`。**新增使用场景**：刷新后本端未接流时，客户端可用它停止服务端仍在跑的轮次；停止后该轮成为「未完成轮次」（历史仅 user 行）。

## 5. 文件契约：`meta.json`

```jsonc
{
  "thread_id": "…",
  "agent_name": "…",
  "title": "…",
  "created_at": "2026-12-02T06:10:00.000Z",
  "first_turn_at": "2026-12-02T06:10:03.120Z",   // 新增；可选；写入后只读
  "updated_at": "2026-12-02T06:10:03.120Z"
}
```

- 写入 MUST 原子替换（`meta.json.tmp` + `renameSync`）；失败时降级直写并告警。
- 旧文件无 `first_turn_at`：读取时按 `undefined` 处理，行为由兼容判据接管。
- 本文件不对外暴露（仅运行环境内部），但属于 009 `data-model.md` 的登记范围，须同批回写。

## 6. 兼容性矩阵

| 项 | 改前 | 改后 | 兼容性 |
|---|---|---|---|
| 列表集合 | 只含有消息的会话 | 含「已开始」及「进行中」的会话 | 范围扩大；旧客户端渲染不受影响 |
| 列表字段 | 6 个 | +`running?` | 向后兼容 |
| 详情语义 | 进行中 `total` 只含已完成轮次 | 进行中 `total` 含本轮 user 行 | 语义增强；字段不变 |
| 幂等重试 | 中断后重跑会新增一对消息 | 复用 user 行，只新增 assistant | 修复重复 user 行 |
| 历史文件 | 收尾写两条 | 开始写 user、收尾写 assistant | 文件格式不变，旧数据可读 |
| 错误码 | — | 无新增 | 完全兼容 |
