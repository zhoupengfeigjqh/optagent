# 032 任务清单

## 第一批：可观测 + 消除尾部风险

- [x] T01 `config.ts`：新增 `runtime.mcp_list_timeout_ms`（缺省 15000，区间与交叉校验）+ `AppConfig.mcpListTimeoutMs`
- [x] T02 `McpManager`：`listTools` 使用独立超时；能力清单缓存 + 并发去重 + 三处失效
- [x] T03 `agent-factory.ts`：装配并行化（`allSettled` 保序 + 失败隔离），保留告警文案；合并逻辑抽到 `infra/mcp/list-tools-merge.ts`
- [x] T04 `agent-factory.ts`：`tools.assembled` 埋点（`assemble_ms` / `mcp_list_ms` / 数量）
- [x] T05 `run-consume.ts`：`ttft_ms` 写入 `run.end`
- [x] T06 `routes/chat.ts`：`prepare_ms` / `sse_ready_ms` 打点（`chat.request.prepared`）
- [x] T07 前端 `useThrottledSegments` + 接入 `useChatPanel`
- [x] T08 前端 `firstTokenMs` 记录

## 第二批：上下文读取解耦

- [x] T09 `run-consume.buildPrompt`：`produced` 提前发起

## 测试

- [x] T10 后端 `mcp-manager.spec.ts`：缓存命中、并发去重、独立超时、降级失效（+4 例）
- [x] T11 后端 `mcp-list-tools-merge.spec.ts`：配置顺序保持、单台失败隔离、跨服务不交错、下标防御（4 例）
- [x] T12 后端 `run-manager-log.spec.ts`：`ttft_ms` 有字/无字两态（+2 例）
- [x] T13 前端 `useThrottledSegments.spec.ts`（4 例）、`useChatStream.spec.ts` 的 `firstTokenMs`（3 例）

## 收尾

- [x] T14 后端 `npm test` + lint；前端 `npm test` + lint
- [x] T15 回写 `spec.md` 修订记录与实测口径

## 第二批：全链路复读后的去重与并行（2026-12-01 同日）

- [x] T16 `McpTimeoutError` 独立失败类别：`listTools` 超时**不再**判服务不可用（只跳过本轮），
      使超时从 90s 收紧到缺省 **5s** 不再是"掉线阈值"
- [x] T17 `soul.ts`：SOUL.md 单轮 6 次 `readFileSync`+`parseYaml` → 按 `mtime+size` 签名缓存（1 次）
- [x] T18 `ontology-loader.ts`：本体索引按「数字人目录 + 目录签名」缓存（聚焦与规划共享，2×N → N）
- [x] T19 `skill-header.ts`：技能头按 `skills/` 目录签名缓存（每轮扫盘 → 一次）
- [x] T20 `history.ts`：**按字节增量解析**（只解析新增行，文件截断自动重建；半行不消费；`disposeThread` 释放缓存）
- [x] T21 `run-consume.ts`：意图聚焦 `judge` 与上下文组装 `buildPrompt` **并行发起**（入参无依赖）
- [x] T22 前端：`streamingText` / `toolCalls` 改为 `segments` 的派生视图，删除双写
- [x] T23 新增 `tests/unit/history-incremental.spec.ts`（7 例）

## 回归结果（2026-12-01，含第二批）

| 项 | 结果 |
|---|---|
| 后端单测 + 集成 | 170 文件 / 2167 用例 全绿 |
| 后端 `tsc --noEmit` | 通过 |
| 后端 `eslint .` | 0 error |
| 前端单测 | 142 文件 / 1603 用例 全绿 |
| 前端 `vue-tsc` | 通过 |
| 前端 `eslint .` | 0 error（5 条存量 warning 在 `z-gantt-table` / `datapage/task-result`，与本次无关） |

> `produced.spec.ts` 在满载并行下曾出现 1 次于 5s 用例上限超时，单跑 37/37 通过、全量复跑全绿，
> 属既有对机器负载敏感的用例，非本次改动引入。

## 复读后的更正（原先判断有误，已撤销）

1. **「改写 + 判定合并」技术上不可能**：改写走主对话 LLM（`rewrite-llm.ts`），判定走 Laya
   `/v1/systemone` 批量打分（`laya-client.ts`）——不同服务、不同模型，且判定确实依赖改写结果
   （`runner.ts` 中 `rewrite.state`）。只能落地为"周边并行"，已由 T21 实现。
2. **`nextActions.clear` 不是无效 IO**：它防的是"开关关闭后上一轮卡片残留"，条件化会引入回归，
   保持无条件执行。
3. **零生产调用的导出不删**：`soul.ts` 三个函数、`next-actions.spec.ts` 的 `sanitizeActions`、
   `runtime.availableTools` / `run.calledTools` 均被测试直接引用，删除需改 5 个契约测试，净负收益。

## 第三批：装配预热 + 死出口清理（2026-12-01 同日，零功能变更红线）

- [x] T24 **能力清单预热**：`ChatAgent.prefetchTools?()` / `RunAgentLike.prefetchTools?()`（可选方法）。
      只把每台可用服务的 `tools/list` 提前打出去，命中 `McpManager` 实例缓存；**装配代码一行未改**。
      失败静默（内部 `catch`）+ 调用处 `try/catch` 兜底，确保预热永不成为功能前置条件
- [x] T25 前端删除零消费出口 `hasThinking`（实现 + 类型）
- [x] T26 `produced.spec.ts` 中 55 次上传的用例显式 `timeout: 20_000`（测试健壮性，产品代码未动）
- [x] T27 `run-manager-log.spec.ts` 补预热用例（+2）：每轮触发一次、实现同步抛错也不影响本轮
- [-] T28 前端「每事件整数组重建」：**评估后不做**。现状是 O(段数)，而段数通常 1–3；
      改原地更新必须同时改 `useThrottledSegments` 的 watch 判据（现依赖数组引用变化），
      收益 O(1) vs O(3) 却要动节流核心——违背「零破坏」红线，不值得

## 第三批回归（2026-12-01）

| 项 | 结果 |
|---|---|
| 后端单测 + 集成 | **170 文件 / 2169 用例 全绿** |
| 后端 `tsc` / `eslint` | 通过 / 0 error |
| 前端单测 | **142 文件 / 1603 用例 全绿** |
| 前端 `vue-tsc` / `eslint` | 通过 / 0 error（5 条存量 warning 无关） |

## 第四批：全链路逻辑审查后的缺陷修复（2026-12-01 同日）

按「影响面」而非责任归属排序（数据错误 > 用户可感知 > 资源泄漏 > 一致性瑕疵）。

- [x] T29 `history.ts`：截断判据由 `size` 升级为 **inode + mtime + size** 组合
      （追加只让 size/mtime 同时增大；换 inode / 变短 / mtime 倒退 才判「被替换」）
- [x] T30 `run-consume.ts`：上下文构建失败时 `run.controller.abort()`，
      取消并行发起的聚焦请求——避免额度已归还后仍在消耗模型并落「幽灵记录」
- [x] T31 `agent-loop.ts`：终止标记改为 `finally` 投递（恰好一次），
      消除「库正常 resolve 但零 emit → 消费端永久死等 → 额度悬挂」
- [x] T32 `run-impl.ts`：新增 `hasTerminalState()`（显式终态集合），
      `run-consume` 不再用 `state !== 'running'`——修 `draining` 被误判为已收尾
- [x] T33 `run-finalize.ts`：卡片快照移到 **落库成功之后、广播之前**，
      避免落库失败留下指向不存在 `message_id` 的卡片
- [x] T34 `summary.ts`：写入改为「临时文件 + rename」原子替换，与 next-actions 口径统一
- [x] T35 `useThreads.ts`：`refresh` / `loadMore` 响应回来后**复核会话归属**，
      丢弃过期响应（修跨会话覆盖）
- [x] T36 `useChatStream.ts`：新增 `pendingTerminal`，把「切相」推迟到权威数据到达之后，
      使流式气泡与乐观用户气泡在同一帧被历史替换——同时修掉「气泡闪空」与「用户消息重复」
- [x] T37 新增 `useThreads.spec.ts` 会话归属守卫 2 例

## 第四批回归（2026-12-01）

| 项 | 结果 |
|---|---|
| 后端单测 + 集成 | **170 文件 / 2169 用例 全绿** |
| 后端 `tsc` / `eslint` | 通过 / 0 error |
| 前端单测 | **142 文件 / 1605 用例 全绿** |
| 前端 `vue-tsc` / `eslint` | 通过 / 0 error（5 条存量 warning 无关） |

> T36 的连带影响已处理：`done` 到历史返回之间不再置 COMPLETED，
> 因此 `send()` 的守卫改为「STREAMING 且尚未登记终态」才拒绝，避免该窗口内新消息被静默丢弃。

## 仍未做（需单独立项，附理由）

1. **`toolEvents.readAll` 全量读**：与 history 不同，它需要"跨按 call_id 去重合并"，游标语义不同，
   未与 T20 同批改动。
2. **`scanProduced` 跨会话扫描**：`后台产出/` 目录同时服务「列表页（全局视图）」与「对话注入
   （本会话视图）」，按 thread 前移过滤需改数据布局（目录按 thread 分片）。
3. **markdown 流式增量解析**：目前每个节流窗口仍对整段文本重解析；改为"稳定前缀 + 活跃尾部"
   需改 `MessageContent` 的块切分契约。
4. **`firstTokenMs` 暂无生产消费方**：前端无上报通道，字段作为可观测出口保留，待接上报后启用。

