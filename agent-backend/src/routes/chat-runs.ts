import type { FastifyReply } from 'fastify';

import type { AppContext } from '../context.js';
import { SSE_HEADERS, openSseConnection } from '../infra/sse.js';
import type { HistoryMessage } from '../types.js';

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

  // 轮次进行中：即便 user 行已落盘，结果也还没定稿，不能回放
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

/**
 * 034：可复用的 user 行——上一轮已落盘、尚无 assistant（写入先行后的正常中间态）。
 *
 * 与 `maybeReplayHit` 共用同一判据来源（`findByClientMessageId`）；`content` 不一致时
 * 不复用，避免把不同内容错配到同一条历史记录上。
 */
export function findReusableUserRow(
  ctx: AppContext,
  query: ReplayQuery,
): HistoryMessage | null {
  const { userId, agentName, threadId, clientId, content } = query;
  const hit = ctx.history.findByClientMessageId(userId, agentName, threadId, clientId);
  if (hit === null || hit.assistant !== undefined || hit.user.content !== content) return null;
  return hit.user;
}
