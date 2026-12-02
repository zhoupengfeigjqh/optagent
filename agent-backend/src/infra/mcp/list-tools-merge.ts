import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { McpServerConfig } from '../../types.js';

/**
 * 032：把并行获取的能力清单按 **配置顺序** 合并回工具数组。
 *
 * 顺序是契约的一部分（提示词字节序 → 上游缓存命中 → 评测基线可复现），
 * 而 `Promise.allSettled` 恰好按输入下标返回，因此这里只做「下标对齐」，
 * 不做任何排序——排序会引入第二套顺序口径。
 *
 * 单台失败只进 `failed`，由调用方逐条告警后跳过：与原 `for` 循环里的
 * `try/catch` 语义一致（一台报错不影响其他服务，也不让本轮失败）。
 */
export function mergeListedTools(
  servers: readonly McpServerConfig[],
  settled: readonly PromiseSettledResult<AgentTool[]>[],
): { tools: AgentTool[]; failed: { server: McpServerConfig; reason: unknown }[] } {
  const tools: AgentTool[] = [];
  const failed: { server: McpServerConfig; reason: unknown }[] = [];
  settled.forEach((result, index) => {
    const server = servers[index];
    if (server === undefined) return;
    if (result.status === 'fulfilled') tools.push(...result.value);
    else failed.push({ server, reason: result.reason });
  });
  return { tools, failed };
}
