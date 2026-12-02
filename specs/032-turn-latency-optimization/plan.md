# 032 实施计划

## 1. 埋点落点

三段分解与既有的 `run.end.duration_ms` 相加即为端到端：

```
t0 请求进入(handler 开头)
  ├─ prepare_ms  → startRun 返回后
  ├─ sse_ready_ms → openSseConnection 之后
  └─ run.startedAt → 首字 → ttft_ms（写入 run.end）
```

- `routes/chat.ts`：`t0` 打点；`startRun` 后与 SSE 建流后各取一次 `Date.now()`，统一发 `chat.request.prepared`。
- `domain/run-consume.ts`：局部 `firstTokenAt` 在首个非空 `content_delta` 打点，写进 finally 的 `run.end`。
- `infra/agent-factory.ts`：装配前后打点，发 `tools.assembled`。

## 2. 装配并行化

`agent-factory.ts` 的 `for (const server of mcpServers)` 改为：

```ts
const servers = inst.config.mcpServers.filter((s) => mcp.isAvailable(s.name));
const listed = await Promise.allSettled(servers.map(async (server) => { /* 原循环体 */ return agentTools; }));
```

- `Promise.allSettled` **按输入顺序返回**，因此工具顺序与配置顺序严格一致（TR-4）；
- 每台服务的失败在其自身分支处理，保留原 `mcp.listTools.failed` 告警文案（TR-5）；
- `tools.push(...)` 在合并阶段按序执行，不引入共享写入。

## 3. 能力清单缓存与独立超时

`McpManager` 增加：

- `listTimeoutMs`（缺省注入 `config.mcpListTimeoutMs`），`listTools` 使用独立 `withTimeout(p, listTimeoutMs)`；
- `toolListCache: Map<string, McpToolInfo[]>` + `listingFlight: Map<string, Promise<McpToolInfo[]>>`（并发去重，避免同轮三个会话同时打同一服务）；
- 失效点：`adoptClient`（重连成功）、`markUnavailable`（降级）、`closeAll`（实例销毁）。

配置：`runtime.mcp_list_timeout_ms`，缺省 15000，区间 [1000, 600000]，且不得大于 `mcp_timeout_ms`。

## 4. 前端节流

新增 `useThrottledSegments`：对 `StreamSegment[]` 做 50ms 尾随节流，
但**长度变化（新增工具段 / 清空）立即落定**——工具卡片不允许延迟出现或被吞。
`useChatPanel` 的 `streaming.segments` 改读节流视图。

`useChatStream` 增 `firstTokenMs`：首个 `content` 事件时写 `now() - startedAt`，后续不覆盖，`reset` 清空。

## 5. 上下文读取解耦

`run-consume.buildPrompt` 先发起 `deps.produced(...)`，再做 `summary/history/toolEvents` 三路同步读，
最后 `await` 产物文本。内容与顺序不变（TR-10）。

## 6. 测试策略

- 后端单测：`mcp-manager.spec.ts` 补缓存/并发去重/独立超时；新增装配并行保序与失败隔离的用例（沿用现有 fake 客户端桩）。
- 后端单测：`run-consume` 的 `ttft_ms` 与 `buildPrompt` 解耦。
- 前端：`useThrottledSegments.spec.ts`、`useChatStream.spec.ts` 补 `firstTokenMs`。
- 全量：后端 `vitest run`、前端 `vitest run` 与 lint。

## 7. 明确不做（本次）

- 改写与判定的合并：需改 027/016 的提示词与 Laya 契约，影响评测基线，单独立项。
- 历史文件尾读：需引入行偏移索引，影响摘要游标口径，单独立项。
