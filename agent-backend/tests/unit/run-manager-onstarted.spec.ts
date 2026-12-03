import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryStore } from '../../src/domain/history.js';
import { ThreadStore } from '../../src/domain/thread-store.js';
import { RunManager, ThreadRunActiveError, type RunAgentLike } from '../../src/domain/run-manager.js';
import { UsageDb } from '../../src/infra/usage-db.js';
import type { HistoryMessage, LlmEvent } from '../../src/types.js';

let root: string;
let usage: UsageDb;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-manager-onstarted-'));
  usage = new UsageDb(path.join(root, 'usage.db'));
});

afterEach(() => {
  usage.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function* doneScript(): AsyncIterable<LlmEvent> {
  yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
}

function fakeAgent(): RunAgentLike {
  return {
    key: { userId: 'admin', agentName: 'demo' },
    activeThreads: 0,
    run: () => doneScript(),
  };
}

describe('034：RunManager.startRun → onRunStarted（first_turn_at 的唯一汇聚点）', () => {
  it('开跑即回调，参数与 run 归属一致', async () => {
    const calls: Array<[string, string, string]> = [];
    const manager = new RunManager({
      history: new HistoryStore(root),
      usage,
      onRunStarted: (userId, agentName, threadId) => {
        calls.push([userId, agentName, threadId]);
        return true;
      },
    });

    await manager.startRun({
      userId: 'admin',
      threadId: 'th_1',
      agent: fakeAgent(),
      userMessage: '你好',
      thinking: false,
    }).settled;

    expect(calls).toEqual([['admin', 'demo', 'th_1']]);
  });

  it('回调抛异常不阻断本轮（照常收尾为 done）', async () => {
    const manager = new RunManager({
      history: new HistoryStore(root),
      usage,
      onRunStarted: () => {
        throw new Error('meta 写盘失败');
      },
    });

    const run = manager.startRun({
      userId: 'admin',
      threadId: 'th_2',
      agent: fakeAgent(),
      userMessage: '你好',
      thinking: false,
    });
    await run.settled;

    expect(run.state).toBe('done');
    expect(manager.hasActive('th_2')).toBe(false);
  });

  it('被拒的开跑（同会话已有活跃 run）不触发回调', async () => {
    let calls = 0;
    const manager = new RunManager({
      history: new HistoryStore(root),
      usage,
      onRunStarted: () => {
        calls += 1;
        return true;
      },
    });
    const opts = {
      userId: 'admin',
      threadId: 'th_3',
      agent: fakeAgent(),
      userMessage: '你好',
      thinking: false,
    };

    const first = manager.startRun(opts);
    expect(() => manager.startRun(opts)).toThrowError(ThreadRunActiveError);
    await first.settled;

    expect(calls).toBe(1);
  });
});

/** 记录「谁先写盘」的 history 桩：只关心顺序，不落真实文件 */
function recordingHistory(failFirstAppend = false) {
  const calls: string[] = [];
  let appends = 0;
  const store = {
    readAll: () => [],
    append: (_u: string, _a: string, _t: string, message: HistoryMessage) => {
      appends += 1;
      calls.push(message.role);
      if (failFirstAppend && appends === 1) return Promise.reject(new Error('EACCES'));
      return Promise.resolve();
    },
  } as unknown as HistoryStore;
  return { calls, store };
}

describe('034：写入先行（startRun 顺序与复用）', () => {
  it('顺序固定为：onRunStarted（first_turn_at）→ user 行入队 → 收尾 assistant', async () => {
    const { calls, store } = recordingHistory();
    const order: string[] = [];
    const manager = new RunManager({
      history: store,
      usage,
      onRunStarted: () => {
        order.push('first_turn');
        return true;
      },
    });

    const run = manager.startRun({
      userId: 'admin',
      threadId: 'th_w1',
      agent: fakeAgent(),
      userMessage: '你好',
      thinking: false,
    });
    order.push(...calls.map((role) => `append:${role}`));
    await run.settled;

    expect(order).toEqual(['first_turn', 'append:user']);
    expect(calls).toEqual(['user', 'assistant']);
  });

  it('reuseUserMessage：不新增 user 行，只写 assistant，且 userRecord 沿用传入行', async () => {
    const { calls, store } = recordingHistory();
    const reuse: HistoryMessage = {
      id: 'm-existing',
      role: 'user',
      content: '上一轮原话',
      ts: '2026-01-01T00:00:00.000Z',
      client_message_id: 'c_0001',
    };
    const manager = new RunManager({ history: store, usage });

    const run = manager.startRun({
      userId: 'admin',
      threadId: 'th_w2',
      agent: fakeAgent(),
      userMessage: '上一轮原话',
      thinking: false,
      reuseUserMessage: reuse,
    });
    await run.settled;

    expect(calls).toEqual(['assistant']);
    expect(run.userRecord).toBe(reuse);
  });

  it('015 定时任务路径（直接 startRun）：同样写 first_turn_at，会话因此进入可见集', async () => {
    const history = new HistoryStore(root);
    const threads = new ThreadStore(root, history);
    const meta = threads.create('admin', 'demo');
    const manager = new RunManager({
      history,
      usage,
      onRunStarted: (userId, agentName, threadId) =>
        threads.markTurnStarted(userId, agentName, threadId),
    });

    const run = manager.startRun({
      userId: 'admin',
      threadId: meta.threadId,
      agent: fakeAgent(),
      userMessage: '定时任务触发的一轮',
      thinking: false,
      turnId: 't_sched',
    });
    await run.settled;

    expect(threads.get('admin', 'demo', meta.threadId).firstTurnAt).toBeDefined();
    expect(threads.list('admin', 'demo').map((m) => m.threadId)).toEqual([meta.threadId]);
  });

  it('user 行落盘失败：记 chat.user_message.persist_failed，本轮照常收尾并补写', async () => {
    const { calls, store } = recordingHistory(true);
    const warn = vi.fn();
    const error = vi.fn();
    const manager = new RunManager({
      history: store,
      usage,
      logger: { warn, error, info: vi.fn() } as never,
    });

    const run = manager.startRun({
      userId: 'admin',
      threadId: 'th_w3',
      agent: fakeAgent(),
      userMessage: '你好',
      thinking: false,
      turnId: 't_1',
    });
    await run.settled;

    expect(error).not.toHaveBeenCalled();
    expect(run.state).toBe('done');
    const persistWarn = warn.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>).event === 'chat.user_message.persist_failed',
    );
    expect(persistWarn).toBeDefined();
    expect(persistWarn![0]).toMatchObject({
      user_id: 'admin',
      agent_name: 'demo',
      thread_id: 'th_w3',
      turn_id: 't_1',
    });
    // 补写仍保持 user 在 assistant 之前
    expect(calls).toEqual(['user', 'user', 'assistant']);
  });
});
