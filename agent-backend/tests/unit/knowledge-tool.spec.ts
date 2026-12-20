import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createKnowledgeTool } from '../../src/infra/knowledge-tool.js';
import type { KnowledgeClient } from '../../src/infra/knowledge-client.js';
import type { AgentTool } from '@earendil-works/pi-agent-core';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
const config = {
  bases: ['A', 'B'],
  mode: 'vector' as const,
  top_k: 5,
  summary_threshold: 0.6,
  text_threshold: 0.4,
};
const ctx = { userId: 'u1', agentName: 'a1', threadId: 't1' };

function makeTool(client: KnowledgeClient): AgentTool {
  return createKnowledgeTool(config, client, ctx, logger);
}

function successClient(hits: unknown[] = []): KnowledgeClient {
  return {
    search: vi.fn(async () => ({
      note: '',
      total_chunks: hits.length,
      elapsed_ms: 5,
      hits,
    })),
  } as unknown as KnowledgeClient;
}

describe('createKnowledgeTool', () => {
  it('工具名与入参 schema（仅 query）', () => {
    const tool = makeTool(successClient());
    expect(tool.name).toBe('knowledge_search');
    expect((tool.parameters as Record<string, unknown>).required).toEqual(['query']);
  });

  it('成功返回精简 JSON，多余参数被忽略，并按配置阈值调用客户端', async () => {
    const client = successClient([{ kb_name: 'A', file_id: 'f', file_name: 'x.txt', chunk_index: 1, text: 't', summary: 's', keywords: ['k'], questions: [], score: 0.9 }]);
    const tool = makeTool(client);
    const result = await tool.execute('c1', { query: '问题', extra: 1 });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    const payload = JSON.parse(text);
    expect(payload.hits[0].kb_name).toBe('A');
    expect(payload.hits[0].file_name).toBe('x.txt');
    expect(payload.hits[0]).not.toHaveProperty('extra');
    expect(payload).not.toHaveProperty('engine');
    expect(payload).not.toHaveProperty('degraded');
    expect(client.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: '问题',
        kb_names: ['A', 'B'],
        mode: 'vector',
        top_k: 5,
        summary_threshold: 0.6,
        text_threshold: 0.4,
      }),
    );
  });

  it('非法 query 返回失败结果', async () => {
    const tool = makeTool(successClient());
    const result = await tool.execute('c1', { query: '' });
    expect((result.details as Record<string, unknown>).toolError).toBeDefined();
  });

  it('失败透传错误码（toolErrorResult）', async () => {
    const client = {
      search: vi.fn(async () => { throw Object.assign(new Error('知识库检索超时，请稍后重试'), { code: 'KNOWLEDGE_SEARCH_TIMEOUT' }); }),
    } as unknown as KnowledgeClient;
    const tool = makeTool(client);
    const result = await tool.execute('c1', { query: 'q' });
    expect((result.details as Record<string, unknown>).toolError).toMatchObject({ code: 'KNOWLEDGE_SEARCH_TIMEOUT' });
  });
});
