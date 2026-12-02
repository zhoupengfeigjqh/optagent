import { describe, expect, it } from 'vitest';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { mergeListedTools } from '../../src/infra/mcp/list-tools-merge.js';
import type { McpServerConfig } from '../../src/types.js';

function cfg(name: string): McpServerConfig {
  return { name, transport: 'streamable-http', url: `http://${name}:8000/mcp` };
}

function tool(name: string): AgentTool {
  return { name, description: '', parameters: {} as never, execute: async () => ({}) } as AgentTool;
}

const SERVERS = [cfg('scheduler'), cfg('stock'), cfg('ocr')];

describe('mergeListedTools —— 并行取清单后的有序合并（032）', () => {
  it('完成顺序与配置顺序无关：工具顺序严格等于配置顺序', () => {
    // 模拟"第三台先返回、第一台最后返回"的乱序完成
    const settled: PromiseSettledResult<AgentTool[]>[] = [
      { status: 'fulfilled', value: [tool('scheduler__submit')] },
      { status: 'fulfilled', value: [tool('stock__query')] },
      { status: 'fulfilled', value: [tool('ocr__parse')] },
    ];

    const merged = mergeListedTools(SERVERS, settled);

    expect(merged.tools.map((t) => t.name)).toEqual([
      'scheduler__submit',
      'stock__query',
      'ocr__parse',
    ]);
    expect(merged.failed).toHaveLength(0);
  });

  it('单台失败只跳过自己：其余服务工具齐全且不被重排', () => {
    const boom = new Error('tools/list 超时');
    const settled: PromiseSettledResult<AgentTool[]>[] = [
      { status: 'fulfilled', value: [tool('scheduler__submit')] },
      { status: 'rejected', reason: boom },
      { status: 'fulfilled', value: [tool('ocr__parse')] },
    ];

    const merged = mergeListedTools(SERVERS, settled);

    expect(merged.tools.map((t) => t.name)).toEqual(['scheduler__submit', 'ocr__parse']);
    expect(merged.failed).toEqual([{ server: SERVERS[1], reason: boom }]);
  });

  it('一台服务返回多个能力时按返回顺序连续排列（不跨服务交错）', () => {
    const settled: PromiseSettledResult<AgentTool[]>[] = [
      { status: 'fulfilled', value: [tool('a1'), tool('a2')] },
      { status: 'fulfilled', value: [tool('b1')] },
      { status: 'fulfilled', value: [] },
    ];

    const merged = mergeListedTools(SERVERS, settled);

    expect(merged.tools.map((t) => t.name)).toEqual(['a1', 'a2', 'b1']);
  });

  it('settled 比配置长时不越界（防御性：下标无对应服务即忽略）', () => {
    const settled: PromiseSettledResult<AgentTool[]>[] = [
      { status: 'fulfilled', value: [tool('a1')] },
    ];

    const merged = mergeListedTools(SERVERS, settled);

    expect(merged.tools.map((t) => t.name)).toEqual(['a1']);
    expect(merged.failed).toHaveLength(0);
  });
});
