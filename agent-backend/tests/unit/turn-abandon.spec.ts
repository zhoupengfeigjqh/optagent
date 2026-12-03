import { describe, expect, it } from 'vitest';
import {
  CANCELLED_BY_USER,
  CANCELLED_TURN_TEXT,
  buildCancelledTurn,
} from '../../src/domain/turn-abandon.js';
import type { HistoryMessage } from '../../src/types.js';

const USER_ROW: HistoryMessage = { role: 'user', content: '帮我查一下库存' };
const ASSISTANT_ROW: HistoryMessage = { role: 'assistant', content: '查到了' };

describe('034 v1.4 —— 取消收口记录（buildCancelledTurn）', () => {
  it('尾是 user → 产出一条 assistant 收口记录', () => {
    const record = buildCancelledTurn({ last: USER_ROW, agentName: 'agent-a', now: 1_700_000_000_000 });

    expect(record).not.toBeNull();
    expect(record!.role).toBe('assistant');
    expect(record!.content).toBe(CANCELLED_TURN_TEXT);
    expect(record!.status).toBe('failed');
    expect(record!.error?.code).toBe(CANCELLED_BY_USER);
    expect(record!.agent_name).toBe('agent-a');
    expect(record!.id).toBeTruthy();
    expect(record!.ts).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it('尾已是 assistant → 不产出（已收口，不允许重复写）', () => {
    expect(buildCancelledTurn({ last: ASSISTANT_ROW, agentName: 'agent-a', now: 1 })).toBeNull();
  });

  it('空历史 → 不产出（没有可取消的轮次）', () => {
    expect(buildCancelledTurn({ last: undefined, agentName: 'agent-a', now: 1 })).toBeNull();
  });

  it('每次调用生成不同的 id（同一毫秒也不复用）', () => {
    const first = buildCancelledTurn({ last: USER_ROW, agentName: 'agent-a', now: 5 });
    const second = buildCancelledTurn({ last: USER_ROW, agentName: 'agent-a', now: 5 });
    expect(first!.id).not.toBe(second!.id);
  });
});
