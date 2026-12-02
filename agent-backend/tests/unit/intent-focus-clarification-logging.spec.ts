import { describe, expect, it } from 'vitest';

import { FocusOutcomeWriter } from '../../src/domain/intent-focus/run-outcomes.js';
import type { FocusRecordWriter } from '../../src/domain/intent-focus/run-record.js';

interface LogEntry {
  obj: Record<string, unknown>;
  msg: string;
  level: 'info' | 'warn';
}

function harness() {
  const logs: LogEntry[] = [];
  const logger = {
    info: (obj: Record<string, unknown>, msg: string) => {
      logs.push({ obj, msg, level: 'info' });
    },
    warn: (obj: Record<string, unknown>, msg: string) => {
      logs.push({ obj, msg, level: 'warn' });
    },
  };
  const recorder = { write: async () => {} } as unknown as FocusRecordWriter;
  const writer = new FocusOutcomeWriter({ recorder, logger });
  const target = { userId: 'u1', agentName: '生产计划助手', threadId: 't1', messageId: 'm-1' };
  return { logs, writer, target };
}

describe('澄清结构化日志（031）', () => {
  it('选择结局：发起 + 选择两条事件，字段齐备', () => {
    const { logs, writer, target } = harness();

    writer.clarificationRound(target, {
      triggered: true,
      outcome: { kind: 'submit', selected: ['b:ont-1::B1'] },
      candidate_count: 3,
      wait_ms: 1_200,
    });

    expect(logs.map((entry) => entry.obj.event)).toEqual([
      'intent_focus.clarification.requested',
      'intent_focus.clarification.selected',
    ]);
    for (const entry of logs) {
      expect(entry.obj.req_id).toBe('m-1');
      expect(entry.obj.thread_id).toBe('t1');
      expect(entry.obj.agent_name).toBe('生产计划助手');
      expect(entry.obj.outcome).toBe('selected');
      expect(entry.obj.candidate_count).toBe(3);
      expect(entry.obj.wait_ms).toBe(1_200);
    }
  });

  it('跳过 / 超时 / 中断：事件名与结局对应', () => {
    const cases = [
      {
        outcome: { kind: 'reject', reason: 'user' } as const,
        event: 'intent_focus.clarification.skipped',
        label: 'skipped',
      },
      {
        outcome: { kind: 'expired' } as const,
        event: 'intent_focus.clarification.expired',
        label: 'expired',
      },
      {
        outcome: { kind: 'reject', reason: 'aborted' } as const,
        event: 'intent_focus.clarification.aborted',
        label: 'aborted',
      },
    ];

    for (const item of cases) {
      const { logs, writer, target } = harness();
      writer.clarificationRound(target, {
        triggered: true,
        outcome: item.outcome,
        candidate_count: 2,
        wait_ms: 500,
      });

      expect(logs[1]?.obj.event).toBe(item.event);
      expect(logs[1]?.obj.outcome).toBe(item.label);
    }
  });

  it('失败（异常降级）：走 warn 且带 alert，不静默', () => {
    const { logs, writer, target } = harness();

    writer.clarificationRound(target, {
      triggered: true,
      outcome: null,
      candidate_count: 1,
      wait_ms: 100,
    });

    const failure = logs.find(
      (entry) => entry.obj.event === 'intent_focus.clarification.failed',
    );
    expect(failure).toBeDefined();
    expect(failure?.level).toBe('warn');
    expect(failure?.obj.alert).toBe(true);
    expect(failure?.obj.outcome).toBe('failed');
  });

  it('未触发澄清 → 不写日志', () => {
    const { logs, writer, target } = harness();

    writer.clarificationRound(target, {
      triggered: false,
      outcome: null,
      candidate_count: 0,
      wait_ms: 0,
    });

    expect(logs).toHaveLength(0);
  });
});