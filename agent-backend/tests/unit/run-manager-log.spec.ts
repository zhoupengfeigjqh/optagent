import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryStore } from '../../src/domain/history.js';
import {
  RunManager,
  type RunAgentLike,
  type SsePayload,
  type StartRunOptions,
} from '../../src/domain/run-manager.js';
import { UsageDb } from '../../src/infra/usage-db.js';
import type { LlmEvent } from '../../src/types.js';

type LogLine = Record<string, unknown>;

let root: string;
let lines: LogLine[];
let history: HistoryStore;
let usage: UsageDb;

function memoryLogger() {
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      for (const line of String(chunk).split('\n')) {
        if (line.trim() !== '') lines.push(JSON.parse(line) as LogLine);
      }
      cb();
    },
  });
  return pino({ level: 'info' }, stream);
}

function fakeAgent(script: () => AsyncIterable<LlmEvent>): RunAgentLike {
  return {
    key: { userId: 'admin', agentName: 'demo' },
    activeThreads: 0,
    run: () => script(),
  };
}

async function* doneScript(): AsyncIterable<LlmEvent> {
  yield { type: 'content_delta', delta: '你好，我是答案正文' };
  yield { type: 'done', usage: { inputTokens: 11, outputTokens: 22 } };
}

async function* errorScript(): AsyncIterable<LlmEvent> {
  yield { type: 'content_delta', delta: '半截回答' };
  yield { type: 'error', code: 'LLM_ERROR', message: '上游模型不可用' };
}

async function* crashScript(): AsyncIterable<LlmEvent> {
  yield { type: 'content_delta', delta: 'x' };
  throw new Error('实例内部崩溃');
}

async function* silentScript(): AsyncIterable<LlmEvent> {
  yield { type: 'content_delta', delta: '半截回答' };
}

/** 032：一个字都没出就失败（TTFT 无从计算） */
async function* errorOnlyScript(): AsyncIterable<LlmEvent> {
  yield { type: 'error', code: 'LLM_ERROR', message: '上游模型不可用' };
}

function startRun(
  manager: RunManager,
  agent: RunAgentLike,
  extra: Partial<StartRunOptions> = {},
): Promise<void> {
  const opts: StartRunOptions = {
    userId: 'admin',
    threadId: 'th_1',
    agent,
    userMessage: '你好',
    thinking: false,
    ...extra,
  };
  return manager.startRun(opts).settled;
}

const runEnd = (): LogLine[] => lines.filter((l) => l.event === 'run.end');

/** 032：带能力清单预热的 agent（装配加速入口） */
function agentWithPrefetch(
  script: () => AsyncIterable<LlmEvent>,
  prefetch: () => void,
): RunAgentLike {
  return {
    key: { userId: 'admin', agentName: 'demo' },
    activeThreads: 0,
    prefetchTools: prefetch,
    run: () => script(),
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-manager-log-'));
  lines = [];
  history = new HistoryStore(root);
  usage = new UsageDb(path.join(root, 'usage.db'));
});

afterEach(() => {
  usage.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('run.end —— 每轮一条收尾日志', () => {
  it('成功一轮：ok=true、带耗时与 run 身份，scope=run；不落回答正文', async () => {
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, fakeAgent(doneScript));

    expect(runEnd()).toHaveLength(1);
    const row = runEnd()[0]!;
    expect(row).toMatchObject({
      event: 'run.end',
      scope: 'run',
      ok: true,
      user_id: 'admin',
      thread_id: 'th_1',
      agent_name: 'demo',
    });
    expect(typeof row.duration_ms).toBe('number');
    // 032：出了字就必须有首字延迟，且落在总耗时之内
    expect(typeof row.ttft_ms).toBe('number');
    expect(row.ttft_ms as number).toBeGreaterThanOrEqual(0);
    expect(row.ttft_ms as number).toBeLessThanOrEqual(row.duration_ms as number);
    expect(row.error_code).toBeUndefined();
    // 日志只记结果与耗时，MUST NOT 记回答内容
    expect(JSON.stringify(row)).not.toContain('答案正文');
  });

  it('失败一轮：ok=false、带 error_code（可与界面提示对齐）', async () => {
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, fakeAgent(errorScript));

    expect(runEnd()).toHaveLength(1);
    expect(runEnd()[0]).toMatchObject({ ok: false, error_code: 'LLM_ERROR' });
  });

  it('032：能力清单预热在每轮各触发一次，且不改变本轮结果', async () => {
    const prefetch = vi.fn();
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, agentWithPrefetch(doneScript, prefetch));

    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(runEnd()[0]).toMatchObject({ ok: true });
    expect(history.readAll('admin', 'demo', 'th_1')).toHaveLength(2);
  });

  it('032：预热实现同步抛错也不影响本轮（预热是加速，不是功能前置条件）', async () => {
    const prefetch = vi.fn(() => {
      throw new Error('预热炸了');
    });
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, agentWithPrefetch(doneScript, prefetch));

    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(runEnd()[0]).toMatchObject({ ok: true });
    expect(history.readAll('admin', 'demo', 'th_1')[1]?.content).toBe('你好，我是答案正文');
  });

  it('032：一个字都没出就失败 → 不给 ttft_ms（避免把「未出字」读成「秒出」）', async () => {
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, fakeAgent(errorOnlyScript));

    expect(runEnd()).toHaveLength(1);
    expect(runEnd()[0]).toMatchObject({ ok: false, error_code: 'LLM_ERROR' });
    expect(runEnd()[0]!.ttft_ms).toBeUndefined();
    expect(runEnd()[0]!.t_first_ms).toBeUndefined();
    expect(runEnd()[0]!.t_tail_ms).toBeUndefined();
  });

  it('实例崩溃：除 agent.crashed 外，仍有 run.end 收尾（ok=false / INTERNAL_ERROR）', async () => {
    const crashed: unknown[] = [];
    const manager = new RunManager({
      history,
      usage,
      logger: memoryLogger(),
      onCrash: (_key, err) => crashed.push(err),
    });

    await startRun(manager, fakeAgent(crashScript));

    expect(crashed).toHaveLength(1);
    expect(lines.some((l) => l.event === 'agent.crashed')).toBe(true);
    expect(runEnd()).toHaveLength(1);
    expect(runEnd()[0]).toMatchObject({ ok: false, error_code: 'INTERNAL_ERROR' });
  });

  it('提示词组装失败：记 PROMPT_BUILD_FAILED、不触发 onCrash，且活跃占位已释放', async () => {
    const crashed: unknown[] = [];
    const manager = new RunManager({
      history,
      usage,
      logger: memoryLogger(),
      onCrash: (_key, err) => crashed.push(err),
    });
    const readAll = vi.spyOn(history, 'readAll').mockRejectedValueOnce(new Error('EIO: i/o error'));
    const agent = fakeAgent(doneScript);

    const first = manager.startRun({
      userId: 'admin',
      threadId: 'th_1',
      agent,
      userMessage: '你好',
      thinking: false,
    });
    const events: SsePayload[] = [];
    first.subscribe((e) => events.push(e));
    await first.settled;

    expect(readAll).toHaveBeenCalled();
    expect(events.some((e) => e.type === 'done')).toBe(false);
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      data: { error: { code: 'PROMPT_BUILD_FAILED' } },
    });
    expect(runEnd()[0]).toMatchObject({ ok: false, error_code: 'PROMPT_BUILD_FAILED' });
    // 读盘失败 ≠ 崩溃：实例不得被销毁
    expect(crashed).toHaveLength(0);

    await startRun(manager, agent);
    expect(runEnd()).toHaveLength(2);
    expect(runEnd()[1]).toMatchObject({ ok: true });
  });

  it('流无终结事件：按失败轮落盘（用户消息与失败留痕都在），run.end 记 LLM_ERROR', async () => {
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, fakeAgent(silentScript));

    const rows = await history.readAll('admin', 'demo', 'th_1');
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant']);
    expect(rows[1]).toMatchObject({
      status: 'failed',
      content: '半截回答',
      error: { code: 'LLM_ERROR' },
    });
    expect(runEnd()).toHaveLength(1);
    expect(runEnd()[0]).toMatchObject({ ok: false, error_code: 'LLM_ERROR' });
  });
});

describe('计时口径 —— 三段互斥可加和，按 turn_id 关联', () => {
  it('带请求进入时刻：t_prepare + duration = total，t_first + t_tail = duration', async () => {
    const manager = new RunManager({ history, usage, logger: memoryLogger() });
    const requestStartedAt = Date.now() - 50;

    await startRun(manager, fakeAgent(doneScript), { turnId: 't_test_1', requestStartedAt });

    const row = runEnd()[0]!;
    expect(row.turn_id).toBe('t_test_1');
    const prepare = row.t_prepare_ms as number;
    const duration = row.duration_ms as number;
    const total = row.total_ms as number;
    const first = row.t_first_ms as number;
    const tail = row.t_tail_ms as number;
    // 开跑晚于请求进入，且准备段不被算进 duration
    expect(prepare).toBeGreaterThanOrEqual(45);
    expect(total).toBe(prepare + duration);
    expect(first + tail).toBe(duration);
    // 旧键保留，值与新键一致
    expect(row.ttft_ms).toBe(first);
  });

  it('无请求进入时刻（如定时任务）：不带 turn_id，t_prepare=0、total=duration', async () => {
    const manager = new RunManager({ history, usage, logger: memoryLogger() });

    await startRun(manager, fakeAgent(doneScript));

    const row = runEnd()[0]!;
    expect(row.turn_id).toBeUndefined();
    expect(row.t_prepare_ms).toBe(0);
    expect(row.total_ms).toBe(row.duration_ms);
  });
});
