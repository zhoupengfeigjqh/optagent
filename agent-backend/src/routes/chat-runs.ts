import type { FastifyReply } from 'fastify';

import type { AppContext } from '../context.js';
import { SSE_HEADERS, openSseConnection } from '../infra/sse.js';

export interface ReplayQuery {
  userId: string;
  agentName: string;
  threadId: string;
  clientId: string;
  content: string;
}

/**
 * 033 幂等回放：命中已完成且内容一致的一轮时，用历史一次性补 `content` + `done`。
 *
 * 必须在 `acquireQuota` 之前调用：否则重复请求会先占额度、再被 `startRun` 判 409。
 * 返回 true 表示已接管响应，handler 必须直接返回。
 */
export function maybeReplayHit(
  reply: FastifyReply,
  ctx: AppContext,
  query: ReplayQuery,
): boolean {
  const { userId, agentName, threadId, clientId, content } = query;

  // 轮次进行中：user 行还没落盘，历史里查不到这一轮
  if (ctx.runManager.hasActive(threadId)) return false;

  const hit = ctx.history.findByClientMessageId(userId, agentName, threadId, clientId);
  if (hit === null || hit.assistant === undefined || hit.user.content !== content) return false;

  const user = hit.user;
  const assistant = hit.assistant;
  reply.hijack();
  reply.raw.writeHead(200, SSE_HEADERS);
  const sse = openSseConnection(reply.raw);
  sse.event('content', { delta: assistant.content });
  sse.event('done', {
    finish_reason: 'completed',
    usage: assistant.usage,
    duration_seconds: Math.round(assistant.duration_ms ?? 0) / 1000,
    message_id: assistant.id,
    agent_name: agentName,
    ...(user.id !== undefined ? { user_message_id: user.id } : {}),
    ...(user.ts !== undefined ? { user_message_ts: user.ts } : {}),
    ...(assistant.ts !== undefined ? { message_ts: assistant.ts } : {}),
  });
  sse.finish();

  ctx.loggers.logger.info(
    {
      event: 'chat.idempotent.replay',
      user_id: userId,
      agent_name: agentName,
      thread_id: threadId,
      client_message_id: clientId,
      message_id: assistant.id,
    },
    '幂等命中：以既有结果回放本轮',
  );
  return true;
}
