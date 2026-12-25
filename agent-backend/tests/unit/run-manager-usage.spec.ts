import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryStore } from '../../src/domain/history.js';
import type { IntentFocusPort } from '../../src/domain/intent-focus/runner.js';
import {
  RunManager,
  type AgentRunRequest,
  type RunAgentLike,
  type SsePayload,
  type StartRunOptions,
} from '../../src/domain/run-manager.js';
import type { LlmEvent, UsageInfo } from '../../src/types.js';
import { UsageDb } from '../../src/infra/usage-db.js';

const USER = 'admin';
const AGENT = 'demo';
const THREAD = 'th1';

let root: string;
let history: HistoryStore;
let usage: UsageDb;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-manager-usage-'));
  history = new HistoryStore(root);
  usage = new UsageDb(path.join(root, 'usage.db'));
});

afterEach(() => {
  usage.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function focusPort(usages: UsageInfo[]): IntentFocusPort {
  return {
    judge: async (input) => {
      for (const entry of usages) input.onUsage?.(entry);
      return { prompt: '聚焦提示', toolTips: [], planEligible: true };
    },
  };
}

function usageAgent(
  captured: AgentRunRequest[],
  options: { planUsages?: UsageInfo[]; events: LlmEvent[] },
): RunAgentLike {
  return {
    key: { userId: USER, agentName: AGENT },
    activeThreads: 0,
    run: (req) => {
      captured.push(req);
      return (async function* () {
        for (const entry of options.planUsages ?? []) req.onUsage?.(entry);
        for (const event of options.events) yield event;
      })();
    },
  };
}

function runTurn(
  manager: RunManager,
  agent: RunAgentLike,
): { settled: Promise<void>; events: SsePayload[] } {
  const opts: StartRunOptions = {
    userId: USER,
    threadId: THREAD,
    agent,
    userMessage: '查一下昨天的采购单',
    thinking: false,
  };
  const run = manager.startRun(opts);
  const events: SsePayload[] = [];
  run.subscribe((e) => events.push(e));
  return { settled: run.settled, events };
}

describe('RunManager —— 一轮 token 合计入账', () => {
  it('主对话 + 意图聚焦 + 规划合计：usage_records / SSE / 历史消息同源', async () => {
    const manager = new RunManager({
      history,
      usage,
      intentFocus: focusPort([
        { inputTokens: 100, outputTokens: 20 },
        { inputTokens: 30, outputTokens: 5 },
      ]),
    });
    const captured: AgentRunRequest[] = [];
    const agent = usageAgent(captured, {
      planUsages: [
        { inputTokens: 50, outputTokens: 10 },
        { inputTokens: 70, outputTokens: 15 },
      ],
      events: [
        { type: 'content_delta', delta: '完成' },
        { type: 'done', usage: { inputTokens: 200, outputTokens: 40 } },
      ],
    });

    const { settled, events } = runTurn(manager, agent);
    await settled;

    const expected = { inputTokens: 450, outputTokens: 90 };
    expect(usage.summary({ userId: USER }).total).toEqual({ ...expected, count: 1 });

    const done = events.find((e) => e.type === 'done');
    expect(done).toMatchObject({
      type: 'done',
      data: { usage: { input_tokens: 450, output_tokens: 90 } },
    });

    const assistant = history
      .readAll(USER, AGENT, THREAD)
      .find((message) => message.role === 'assistant');
    expect(assistant?.usage).toEqual({ input_tokens: 450, output_tokens: 90 });

    // 规划装配侧通过 AgentRunRequest.onUsage 回传用量（agent-factory 据此接 createPlanLlm）
    expect(captured[0]?.onUsage).toBeTypeOf('function');
  });

  it('错误轮：主对话错误事件 usage 与已发生的辅助调用用量一起入账', async () => {
    const manager = new RunManager({
      history,
      usage,
      intentFocus: focusPort([{ inputTokens: 7, outputTokens: 2 }]),
    });
    const agent = usageAgent([], {
      planUsages: [{ inputTokens: 5, outputTokens: 1 }],
      events: [
        { type: 'content_delta', delta: '半截' },
        {
          type: 'error',
          code: 'LLM_ERROR',
          message: '上游模型不可用',
          usage: { inputTokens: 10, outputTokens: 1 },
        },
      ],
    });

    const { settled, events } = runTurn(manager, agent);
    await settled;

    expect(usage.summary({ userId: USER }).total).toEqual({
      inputTokens: 22,
      outputTokens: 4,
      count: 1,
    });
    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toMatchObject({
      type: 'error',
      data: { usage: { input_tokens: 22, output_tokens: 4 } },
    });
  });

  it('上下文组装失败：并行聚焦已消耗的 token 仍入账且不写 assistant 行', async () => {
    const manager = new RunManager({
      history,
      usage,
      intentFocus: focusPort([{ inputTokens: 100, outputTokens: 20 }]),
    });
    const appendSpy = vi.spyOn(history, 'append');
    vi.spyOn(history, 'readAll').mockImplementation(() => {
      throw new Error('磁盘读取失败');
    });
    const agent = usageAgent([], { events: [] });

    const { settled, events } = runTurn(manager, agent);
    await settled;

    expect(usage.summary({ userId: USER }).total).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      count: 1,
    });
    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toMatchObject({
      type: 'error',
      data: {
        error: { code: 'PROMPT_BUILD_FAILED' },
        usage: { input_tokens: 100, output_tokens: 20 },
      },
    });
    // 只有开跑时写入的 user 行，不存在 assistant 行
    expect(appendSpy.mock.calls.map((call) => (call[3] as { role: string }).role)).toEqual(['user']);
  });
});
