import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HistoryStore } from '../../src/domain/history.js';
import { RunImpl } from '../../src/domain/run-impl.js';
import {
  RunManager,
  type AgentRunRequest,
  type Run,
  type RunAgentLike,
  type SsePayload,
  type StartRunOptions,
} from '../../src/domain/run-manager.js';
import { UsageDb } from '../../src/infra/usage-db.js';
import type { LlmEvent } from '../../src/types.js';

const AGENT = 'demo';

let root: string;
let history: HistoryStore;
let usage: UsageDb;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-manager-clarification-'));
  history = new HistoryStore(root);
  usage = new UsageDb(path.join(root, 'usage.db'));
});

afterEach(() => {
  usage.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function manager() {
  return new RunManager({ history, usage });
}

function startOpts(agent: RunAgentLike): StartRunOptions {
  return { userId: 'admin', threadId: 'th_1', agent, userMessage: '查一下', thinking: false };
}

function agentOf(script: () => AsyncIterable<LlmEvent>): RunAgentLike {
  return {
    key: { userId: 'admin', agentName: 'demo' },
    activeThreads: 0,
    run: (_req: AgentRunRequest) => script(),
  };
}

const OPTIONS = [
  { id: 'b:ont-1::B1', label: '创建采购单' },
  { id: 'f:ont-1::F1', label: '校验采购单位一致性' },
];

async function* clarifyScript(
  runRef: { current: Run | undefined },
  timeoutSeconds = 300,
  holdMs = 0,
): AsyncIterable<LlmEvent> {
  await vi.waitFor(() => expect(runRef.current).toBeDefined());
  const gate = (runRef.current as unknown as RunImpl).gate;
  const outcome = await gate.requestClarification({
    options: OPTIONS,
    minSelect: 1,
    allowSkip: true,
    title: '请问你想聚焦哪方面信息（可多选）',
    timeoutSeconds,
  });
  // 超时用例靠它把本轮留在运行态，才能观察到"挂起已超时"而不是"轮次已结束"
  if (holdMs > 0) await new Promise((resolve) => setTimeout(resolve, holdMs));
  if (outcome.kind === 'submit') {
    yield { type: 'content_delta', delta: `聚焦 ${outcome.selected.join(',')}` };
  } else {
    yield { type: 'content_delta', delta: '未澄清' };
  }
  yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
}

async function startClarifyRun(timeoutSeconds = 300, holdMs = 0) {
  const m = manager();
  const runRef: { current: Run | undefined } = { current: undefined };
  const run = m.startRun(
    startOpts(agentOf(() => clarifyScript(runRef, timeoutSeconds, holdMs))),
  );
  runRef.current = run;
  const events: SsePayload[] = [];
  run.subscribe((event) => events.push(event));
  await vi.waitFor(() =>
    expect(events.some((event) => event.type === 'intent_clarification_request')).toBe(true),
  );
  const event = events.find((e) => e.type === 'intent_clarification_request');
  if (!event || event.type !== 'intent_clarification_request') throw new Error('unreachable');
  return { m, run, event };
}

describe('run-manager × 澄清门', () => {
  it('提交合法选择 → 落定成功，本轮按选择继续', async () => {
    const { m, run, event } = await startClarifyRun();

    expect(m.pendingClarificationOf('th_1')?.clarification_id).toBe(event.data.clarification_id);
    expect(m.resolveClarification('th_1', event.data.clarification_id, 'submit', ['b:ont-1::B1'])).toEqual(
      { ok: true, result: 'settled' },
    );

    await run.settled;
    const assistant = history
      .readRecent('admin', AGENT, 'th_1', 10)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(assistant?.content).toContain('b:ont-1::B1');
    expect(m.pendingClarificationOf('th_1')).toBeNull();
  });

  it('幂等：重复提交返回 already-resolved', async () => {
    const { m, run, event } = await startClarifyRun();
    const id = event.data.clarification_id;

    expect(m.resolveClarification('th_1', id, 'submit', ['b:ont-1::B1'])).toEqual({
      ok: true,
      result: 'settled',
    });
    expect(m.resolveClarification('th_1', id, 'submit', ['f:ont-1::F1'])).toEqual({
      ok: true,
      result: 'already-resolved',
    });

    await run.settled;
    const assistant = history
      .readRecent('admin', AGENT, 'th_1', 10)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(assistant?.content).toContain('b:ont-1::B1');
    expect(assistant?.content).not.toContain('f:ont-1::F1');
  });

  it('跳过 → 按无用户选择落定', async () => {
    const { m, run, event } = await startClarifyRun();

    expect(
      m.resolveClarification('th_1', event.data.clarification_id, 'reject'),
    ).toEqual({ ok: true, result: 'settled' });

    await run.settled;
    const assistant = history
      .readRecent('admin', AGENT, 'th_1', 10)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(assistant?.content).toContain('未澄清');
  });

  it('非法选择（未知 id）→ 校验错误，挂起保持可重提', async () => {
    const { m, run, event } = await startClarifyRun();

    expect(
      m.resolveClarification('th_1', event.data.clarification_id, 'submit', ['b:ont-1::NOPE']),
    ).toMatchObject({ ok: false, code: 'CLARIFICATION_INVALID' });
    expect(m.pendingClarificationOf('th_1')).not.toBeNull();

    expect(
      m.resolveClarification('th_1', event.data.clarification_id, 'submit', ['b:ont-1::B1']),
    ).toEqual({ ok: true, result: 'settled' });
    await run.settled;
  });

  it('空选择 → 校验错误，挂起保持', async () => {
    const { m, run, event } = await startClarifyRun();

    expect(m.resolveClarification('th_1', event.data.clarification_id, 'submit', [])).toMatchObject({
      ok: false,
      code: 'CLARIFICATION_INVALID',
    });
    expect(m.pendingClarificationOf('th_1')).not.toBeNull();

    m.resolveClarification('th_1', event.data.clarification_id, 'reject');
    await run.settled;
  });

  it('挂起不存在 → 未找到', () => {
    const m = manager();
    expect(m.resolveClarification('th_1', 'c_nope', 'submit', [])).toMatchObject({
      ok: false,
      code: 'CLARIFICATION_NOT_FOUND',
    });
  });

  it('无进行中 run → 未找到', () => {
    const m = manager();
    expect(m.resolveClarification('th_nope', 'c_x', 'reject')).toMatchObject({
      ok: false,
      code: 'CLARIFICATION_NOT_FOUND',
    });
  });

  it('挂起已超时 → 已超时', async () => {
    const { m, run, event } = await startClarifyRun(1, 3_000);
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    expect(
      m.resolveClarification('th_1', event.data.clarification_id, 'submit', ['b:ont-1::B1']),
    ).toMatchObject({ ok: false, code: 'CLARIFICATION_EXPIRED' });

    m.stop('th_1');
    await run.settled;
  });
});