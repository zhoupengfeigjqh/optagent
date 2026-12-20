import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { Logger } from 'pino';
import { toolErrorResult } from '../domain/tool-error.js';
import { describeKnowledgeTool, KNOWLEDGE_QUERY_MAX } from '../domain/knowledge-config.js';
import type { KnowledgeSearchConfig } from '../types.js';
import type { KnowledgeClient, KnowledgeSearchSuccess } from './knowledge-client.js';

export interface KnowledgeToolContext {
  userId: string;
  agentName: string;
  threadId: string;
  xRequestId?: string;
}

function textResult(text: string): AgentToolResult<unknown> {
  return { content: [{ type: 'text', text }], details: {} };
}

function toPayload(result: KnowledgeSearchSuccess): string {
  const note = result.note !== '' ? result.note : result.hits.length === 0 ? '未命中相关切片' : '';
  const hits = result.hits.map((hit) => ({
    kb_name: hit.kb_name,
    file_name: hit.file_name,
    chunk_index: hit.chunk_index,
    score: hit.score,
    text: hit.text,
    ...(hit.summary !== '' ? { summary: hit.summary } : {}),
    ...(hit.keywords.length > 0 ? { keywords: hit.keywords } : {}),
    ...(hit.questions.length > 0 ? { questions: hit.questions } : {}),
  }));
  return JSON.stringify({
    note,
    total_chunks: result.total_chunks,
    elapsed_ms: result.elapsed_ms,
    hits,
  });
}

function logBase(ctx: KnowledgeToolContext, config: KnowledgeSearchConfig, startedAt: number) {
  return {
    event: 'agent.knowledge_search',
    alert: false,
    user_id: ctx.userId,
    agent_name: ctx.agentName,
    thread_id: ctx.threadId,
    ...(ctx.xRequestId ? { x_request_id: ctx.xRequestId } : {}),
    kb_count: config.bases.length,
    mode: config.mode,
    top_k: config.top_k,
    summary_threshold: config.summary_threshold,
    text_threshold: config.text_threshold,
    duration_ms: Date.now() - startedAt,
  };
}

/** 构造内置 `knowledge_search` 工具：仅 `query` 入参，范围/方式/条数取自配置 */
export function createKnowledgeTool(
  config: KnowledgeSearchConfig,
  client: KnowledgeClient,
  ctx: KnowledgeToolContext,
  logger: Logger,
): AgentTool {
  return {
    name: 'knowledge_search',
    label: '知识库检索',
    description: describeKnowledgeTool(config),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          minLength: 1,
          maxLength: KNOWLEDGE_QUERY_MAX,
          description: '要在知识库中检索的自然语言问题或关键词',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams): Promise<AgentToolResult<unknown>> => {
      const startedAt = Date.now();
      const params = (rawParams ?? {}) as Record<string, unknown>;
      const query = typeof params.query === 'string' ? params.query.trim() : '';
      if (query === '' || query.length > KNOWLEDGE_QUERY_MAX) {
        logger.warn(
          { ...logBase(ctx, config, startedAt), outcome: 'error', error: '非法 query' },
          '知识库检索参数非法',
        );
        return toolErrorResult(
          `知识库检索失败：query 须为 1..${KNOWLEDGE_QUERY_MAX} 字符`,
          'KNOWLEDGE_SEARCH_FAILED',
        );
      }
      try {
        const result = await client.search({
          query,
          kb_names: config.bases,
          mode: config.mode,
          top_k: config.top_k,
          summary_threshold: config.summary_threshold,
          text_threshold: config.text_threshold,
          ...(ctx.xRequestId ? { xRequestId: ctx.xRequestId } : {}),
        });
        const outcome = result.hits.length === 0 ? 'empty' : 'ok';
        logger.info(
          { ...logBase(ctx, config, startedAt), outcome, hit_count: result.hits.length, error: null },
          '知识库检索完成',
        );
        return textResult(toPayload(result));
      } catch (err) {
        const code = err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'KNOWLEDGE_SEARCH_FAILED';
        const message = err instanceof Error ? err.message : '知识库检索失败';
        const outcome = code === 'KNOWLEDGE_SEARCH_TIMEOUT' ? 'timeout' : 'error';
        logger.warn(
          { ...logBase(ctx, config, startedAt), outcome, error: code },
          `知识库检索失败：${message}`,
        );
        return toolErrorResult(`知识库检索失败：${message}`, code);
      }
    },
  };
}
