# 034 数据模型（Phase 1）

> 本特性不新增数据库、不新增文件类型；只对会话元数据加一个可选字段，并改变历史消息的**写入时机**。所有落点沿用 009/002 既有的「用户 → 数字人 → 会话目录」布局。

## 1. 会话元数据 `meta.json`

路径：`users/{userId}/user-data/{agentName}/threads/{threadId}/meta.json`（由 `domain/dirs.ts` 单点解析）。

| 字段 | 类型 | 必填 | 语义 | 本次变更 |
|---|---|---|---|---|
| `thread_id` | string | 是 | 会话标识（UUID） | 不变 |
| `agent_name` | string | 是 | 归属数字人；生命周期内不可变更（009 FR-022） | 不变 |
| `title` | string \| null | 是 | 用户命名；空则按首条 user 消息派生 | 不变 |
| `created_at` | string（ISO） | 是 | 创建时刻 | 不变 |
| `first_turn_at` | string（ISO） | 否 | **首次轮次开始时刻；写入一次后不再改写** | **新增** |
| `updated_at` | string（ISO） | 是 | 最近一次活动时刻：轮次开始与收尾各推进一次 | **语义扩展** |
| `source` | object | 否 | 定时任务来源标记（015）；普通会话不出现该键 | 不变 |

**校验规则**

- `first_turn_at` 缺失 = 该会话从未开始过轮次（新建但未发消息，或配额占用后未开跑即失败）。
- `first_turn_at` 一旦写入，后续 `touch` MUST NOT 修改它（仅 `updated_at` 变化）。
- 两个时间戳 MUST 由服务端生成，MUST NOT 由客户端传入。

## 2. 历史消息 `history.jsonl`

路径：同目录下 `history.jsonl`；一行一条 JSON，append-only。

| 行类型 | 关键字段 | 说明 |
|---|---|---|
| user 消息 | `role: 'user'`、`content`、`id`、`ts`、`client_message_id?`、`attachments?`、`skill?` | **写入时机改为轮次开始**；`id`/`ts` 在开始时定稿，收尾不再变化 |
| assistant 消息 | `role: 'assistant'`、`content`、`id`、`ts`、`status`、`usage?`、`duration_ms?`、`agent_name`、`error?` | 仍在收尾（`done`/`error`）写入；`aborted` 不写 |
| 反馈行 | `type: 'feedback'`、`message_id`、`value`、`ts` | 不变 |

**顺序不变量**：同一会话内，任一轮的 user 行 MUST 排在其 assistant 行之前；不同会话之间无顺序要求（按会话串行链）。

## 3. 轮次（运行期，内存）

| 属性 | 语义 |
|---|---|
| `runId` | 该轮 assistant 的 `message_id`（启动时生成，既有事实） |
| `state` | `running` / `done` / `aborted` / `error` / `draining` |
| `userRecord` | 本轮 user 的历史记录（含 `id`/`ts`），启动时构建 |
| `userPersisted` | `Promise<boolean>`：user 行是否已成功落盘（失败则收尾补写） |

进程重启后全部丢失；**不得**作为持久可见性的唯一依据（可见性由 meta + 历史决定）。

## 4. 状态迁移

### 4.1 会话

```
created（无 first_turn_at）
  ├─ 未发消息 ────────────────────────────► 不可见（可被显式删除）
  ├─ 开跑成功 ──► started（first_turn_at 写入）
  │                 ├─ 收尾成功/失败 ──► 有历史（可见）
  │                 └─ 进程崩溃 ──────► 若有 user 行：可见且「未完成」；若尚无：定向校验后不可见
  └─ 配额占用后未开跑即失败 ─────────────► 仍为 created（不可见）
```

### 4.2 轮次

```
startRun 成功
  ├─ stream done ─────────► 写 assistant（status=completed）
  ├─ stream error ────────► 写 assistant（status=failed）
  ├─ stop / shutdown ─────► aborted：不写 assistant（user 行已在）
  └─ 进程终止 ────────────► 无终态：文档只留下 user 行
```

## 5. 可见性判定（单点：`ThreadStore.list`）

```
输入：meta（m）、活跃判据 isActive(threadId)、历史存在性 hasAny(threadId)

visible(m) =
    isActive(m.threadId)
 or m.first_turn_at != null                     // 已开始过轮次
 or m.updated_at != m.created_at                // 存量兼容（本特性前写入的会话）

// 崩溃窗口定向校验：仅对「已开始但尚未收尾」的条目做一次存在性检查
if visible 且 m.first_turn_at != null 且 m.updated_at == m.first_turn_at 且 !isActive：
    visible = hasAny(m.threadId)                // 无消息 → 不返回
```

- `hasAny` 用文件存在性 + 大小 > 0 判定，O(1)，只作用于「本轮尚未收尾」的条目（数量受并发上限约束，≤ 每用户 3）。
- 正常路径只读 `meta.json`，不逐条读历史（009 FR-016 的零 N+1 口径保留）。

## 6. 派生视图（不落盘）

| 名称 | 判据 | 用途 |
|---|---|---|
| 列表项 `running` | `runManager.hasActive(threadId)` | 左栏「生成中」标记；删除确认文案 |
| 未完成轮次 | 最后一条消息 `role === 'user'` 且 `!running` | 中栏「本轮未生成回复 + 重试」 |
| 可恢复 | 详情 200 且（`total > 0` 或 `running`） | 刷新恢复；否则回空态并清指针 |

## 7. 不变量

1. `first_turn_at` 写入 MUST 早于本轮 user 行落盘。
2. 任一轮最多一条 user 行（同 `client_message_id` 复用，不重复追加）。
3. 同一会话内 user 行早于其 assistant 行。
4. `aborted` 不产生 assistant 行；已落盘的 user 行 MUST NOT 被回滚。
5. `meta.json` 的写入 MUST 原子替换（tmp + rename），不得留下半写文件。
6. 可见性判据 MUST 由 `ThreadStore.list` 单点实现，路由与前端不得各自判定。
7. 从未开始过轮次的会话 MUST NOT 返回列表，且 MUST NOT 被自动删除。
