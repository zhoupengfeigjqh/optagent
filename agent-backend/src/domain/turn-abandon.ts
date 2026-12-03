import type { HistoryMessage } from '../types.js';
import { genMessageId } from './message-format.js';

/** 用户主动放弃未完成轮次时的错误码（前端据此做中性渲染，不按失败告警） */
export const CANCELLED_BY_USER = 'CANCELLED_BY_USER';

/** 收口记录的正文：中性、不复述原因（原因由 `error.code` 承载） */
export const CANCELLED_TURN_TEXT = '本轮已取消，未生成回复。';

export interface CancelledTurnInput {
  /** 服务端权威历史的最后一条 */
  last: HistoryMessage | undefined;
  agentName: string;
  now: number;
}

/**
 * 034 v1.4「取消即收口」：为无人收尾的一轮补一条 assistant 记录。
 *
 * 只在「尾是 user」时产出：尾已经是 assistant 说明这轮已收口（或压根没开跑），
 * 再写一条会叠出连续两条回答，也会让「取消」变成可重复写入。
 *
 * 存在意义不是给用户看错误，而是让派生判据（末条为 user）自然失效——
 * 否则那条提问会永久留在上下文里，被后续每一轮重新读进去。
 */
export function buildCancelledTurn(input: CancelledTurnInput): HistoryMessage | null {
  const { last, agentName, now } = input;
  if (last === undefined || last.role !== 'user') return null;
  return {
    id: genMessageId(now),
    role: 'assistant',
    content: CANCELLED_TURN_TEXT,
    ts: new Date(now).toISOString(),
    status: 'failed',
    agent_name: agentName,
    error: { code: CANCELLED_BY_USER, message: '本轮已由用户取消' },
  };
}
