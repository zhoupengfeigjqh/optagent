import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';
import type { AppContext } from '../../src/context.js';
import { agentDir, threadDir } from '../../src/domain/dirs.js';
import type { RunAgentLike } from '../../src/domain/run-manager.js';
import { buildServer } from '../../src/server';
import type { LlmEvent } from '../../src/types.js';

const root = mkdtempSync(path.join(tmpdir(), 'optagent-threads-034-'));
const USER = 'admin';
const AGENT = 'agent-a';

let app: FastifyInstance;

function ctx(): AppContext {
  return (app as unknown as { ctx: AppContext }).ctx;
}

function writeAgent(name: string): void {
  const dir = agentDir(root, USER, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SOUL.md'), '你是助手。\n', 'utf8');
  writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
  writeFileSync(path.join(dir, 'MCP.json'), JSON.stringify({ servers: [] }), 'utf8');
}

const select = (name: string) =>
  app.inject({ method: 'POST', url: `/api/agents/${encodeURIComponent(name)}/select` });

const createThread = () =>
  app.inject({ method: 'POST', url: '/api/threads', payload: { agent_name: AGENT } });

const listThreads = () => app.inject({ method: 'GET', url: '/api/threads' });

const threadDetail = (threadId: string) =>
  app.inject({ method: 'GET', url: `/api/threads/${threadId}` });

async function createThreadId(): Promise<string> {
  const res = await createThread();
  expect(res.statusCode).toBe(201);
  return (res.json() as { thread_id: string }).thread_id;
}

function tick(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeAll(async () => {
  mkdirSync(path.join(root, 'users', USER), { recursive: true });
  const configPath = path.join(root, 'config.yaml');
  writeFileSync(configPath, 'models:\n  - model: test-model\n    api_key: test-key\n', 'utf8');
  const config = loadConfig({
    env: { PUBLIC_BASE_URL: 'http://backend:3000', OPT_AGENT_ROOT: root },
    configPath,
  });
  app = await buildServer({ config });
  writeAgent(AGENT);
  expect((await select(AGENT)).statusCode).toBe(200);
});

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

/** 一轮：先吐半句，停在闸门上，直到测试放行；用于稳定观察「进行中」状态 */
function gatedAgent(gate: Promise<void>): RunAgentLike {
  async function* script(): AsyncIterable<LlmEvent> {
    yield { type: 'content_delta', delta: '查到了' };
    await gate;
    yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
  }
  return { key: { userId: USER, agentName: AGENT }, activeThreads: 0, run: () => script() };
}

describe('034 会话列表：进行中可见 + running（FR-001/FR-002/FR-006）', () => {
  it('轮次进行中：列表含该会话且 running=true，详情已含本轮 user 行', async () => {
    const threadId = await createThreadId();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const run = ctx().runManager.startRun({
      userId: USER,
      threadId,
      agent: gatedAgent(gate),
      userMessage: '帮我查一下库存',
      thinking: false,
      clientMessageId: 'c_threads_0001',
    });
    await tick();

    const list = (await listThreads()).json() as Array<{ thread_id: string; running: boolean }>;
    const row = list.find((item) => item.thread_id === threadId);
    expect(row).toBeDefined();
    expect(row!.running).toBe(true);

    const detail = (await threadDetail(threadId)).json() as {
      total: number;
      running: boolean;
      messages: Array<{ role: string }>;
    };
    expect(detail.running).toBe(true);
    expect(detail.total).toBeGreaterThanOrEqual(1);
    expect(detail.messages.at(-1)?.role).toBe('user');

    release();
    await run.settled;

    const settledDetail = (await threadDetail(threadId)).json() as { total: number; running: boolean };
    expect(settledDetail.running).toBe(false);
    expect(settledDetail.total).toBe(2);

    const settledList = (await listThreads()).json() as Array<{
      thread_id: string;
      running: boolean;
    }>;
    expect(settledList.find((item) => item.thread_id === threadId)?.running).toBe(false);
  });

  it('从未开跑的会话不返回列表（仍可详情 200、目录保留）', async () => {
    const threadId = await createThreadId();

    const list = (await listThreads()).json() as Array<{ thread_id: string }>;
    expect(list.some((item) => item.thread_id === threadId)).toBe(false);

    expect((await threadDetail(threadId)).statusCode).toBe(200);
    expect(existsSync(threadDir(root, USER, AGENT, threadId))).toBe(true);
  });
});

describe('034 停止：已落盘的 user 行保留（FR-010 / US4）', () => {
  it('停止后历史只有 user 行，running 收敛为 false', async () => {
    const threadId = await createThreadId();
    const agent: RunAgentLike = {
      key: { userId: USER, agentName: AGENT },
      activeThreads: 0,
      run: (req) => script(req.signal),
    };
    async function* script(signal: AbortSignal): AsyncIterable<LlmEvent> {
      yield { type: 'content_delta', delta: '半句' };
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (signal.aborted) {
        yield { type: 'error', code: 'ABORTED', message: '已停止' };
        return;
      }
      yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
    }

    const run = ctx().runManager.startRun({
      userId: USER,
      threadId,
      agent,
      userMessage: '这条会被停止',
      thinking: false,
      clientMessageId: 'c_threads_0002',
    });
    await tick(10);
    run.stop();
    await run.settled;

    expect(ctx().history.readAll(USER, AGENT, threadId).map((m) => m.role)).toEqual(['user']);
    const detail = (await threadDetail(threadId)).json() as { total: number; running: boolean };
    expect(detail.running).toBe(false);
    expect(detail.total).toBe(1);
  });
});

describe('034 删除进行中的会话（R5 / T059）', () => {
  it('DELETE 204：本轮被 stop 并在收尾后删除，收尾不重建目录', async () => {
    const threadId = await createThreadId();
    const agent: RunAgentLike = {
      key: { userId: USER, agentName: AGENT },
      activeThreads: 0,
      run: (req) => script(req.signal),
    };
    async function* script(signal: AbortSignal): AsyncIterable<LlmEvent> {
      yield { type: 'content_delta', delta: '半句' };
      await new Promise((resolve) => setTimeout(resolve, 80));
      if (signal.aborted) {
        yield { type: 'error', code: 'ABORTED', message: '已停止' };
        return;
      }
      yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
    }

    const run = ctx().runManager.startRun({
      userId: USER,
      threadId,
      agent,
      userMessage: '正在跑但马上被删',
      thinking: false,
      clientMessageId: 'c_threads_0003',
    });
    await tick(10);

    const res = await app.inject({ method: 'DELETE', url: `/api/threads/${threadId}` });
    expect(res.statusCode).toBe(204);

    await run.settled;
    await tick(50);

    // 收尾落盘发生在删除之前（awaitIdle），所以目录不会被写回来
    expect(existsSync(threadDir(root, USER, AGENT, threadId))).toBe(false);
    const list = (await listThreads()).json() as Array<{ thread_id: string }>;
    expect(list.some((item) => item.thread_id === threadId)).toBe(false);
  });
});

describe('034 崩溃窗口：有 first_turn_at 但无消息（FR-005 / US3）', () => {
  it('列表不返回该会话，但详情 200 且 total=0，目录未被删除', async () => {
    const threadId = await createThreadId();
    expect(ctx().threadStore.markTurnStarted(USER, AGENT, threadId)).toBe(true);

    const list = (await listThreads()).json() as Array<{ thread_id: string }>;
    expect(list.some((item) => item.thread_id === threadId)).toBe(false);

    const detail = (await threadDetail(threadId)).json() as { total: number; running: boolean };
    expect(detail.total).toBe(0);
    expect(detail.running).toBe(false);
    expect(existsSync(threadDir(root, USER, AGENT, threadId))).toBe(true);
  });
});

describe('034 存量兼容：无 first_turn_at 的旧会话（US6 / FR-003）', () => {
  it('旧 meta（updated_at 已推进）仍出现在列表，旧历史可读', async () => {
    const threadId = await createThreadId();
    // 模拟改造前的收尾：只有 updated_at 被推进，没有 first_turn_at
    ctx().threadStore.touch(USER, AGENT, threadId);
    await ctx().history.append(USER, AGENT, threadId, { role: 'user', content: '旧问题' });
    await ctx().history.append(USER, AGENT, threadId, { role: 'assistant', content: '旧回答' });

    const list = (await listThreads()).json() as Array<{ thread_id: string }>;
    expect(list.some((item) => item.thread_id === threadId)).toBe(true);

    const detail = (await threadDetail(threadId)).json() as {
      total: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(detail.total).toBe(2);
    expect(detail.messages.map((m) => m.content)).toEqual(['旧问题', '旧回答']);
  });
});

describe('034 v1.4 取消未完成轮次（FR-031 / FR-033）', () => {
  const cancelTurn = (threadId: string) =>
    app.inject({ method: 'POST', url: `/api/threads/${threadId}/cancel-turn` });

  it('尾为 user → 追加一条 CANCELLED_BY_USER 的 assistant 行，历史随即收口', async () => {
    const threadId = await createThreadId();
    await ctx().history.append(USER, AGENT, threadId, { role: 'user', content: '没人回答的问题' });

    const res = await cancelTurn(threadId);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { cancelled: boolean; message_id: string | null };
    expect(body.cancelled).toBe(true);
    expect(body.message_id).toBeTruthy();

    const rows = ctx().history.readAll(USER, AGENT, threadId);
    expect(rows.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(rows.at(-1)?.status).toBe('failed');
    expect(rows.at(-1)?.error?.code).toBe('CANCELLED_BY_USER');

    const detail = (await threadDetail(threadId)).json() as {
      messages: Array<{ role: string; status?: string; error?: { code: string } }>;
    };
    expect(detail.messages.at(-1)?.role).toBe('assistant');
    expect(detail.messages.at(-1)?.error?.code).toBe('CANCELLED_BY_USER');
  });

  it('幂等：连续两次取消只写一行，第二次返回 cancelled=false', async () => {
    const threadId = await createThreadId();
    await ctx().history.append(USER, AGENT, threadId, { role: 'user', content: '只问一次' });

    expect((await cancelTurn(threadId)).statusCode).toBe(200);
    const again = await cancelTurn(threadId);
    expect(again.statusCode).toBe(200);
    expect((again.json() as { cancelled: boolean }).cancelled).toBe(false);

    expect(ctx().history.readAll(USER, AGENT, threadId)).toHaveLength(2);
  });

  it('从未开始过的会话：无记录可取消，cancelled=false 且历史仍为空', async () => {
    const threadId = await createThreadId();

    const res = await cancelTurn(threadId);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { cancelled: boolean }).cancelled).toBe(false);
    expect(ctx().history.readAll(USER, AGENT, threadId)).toHaveLength(0);
  });

  it('轮次仍在跑 → 409 THREAD_RUN_ACTIVE 且不写任何记录', async () => {
    const threadId = await createThreadId();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = ctx().runManager.startRun({
      userId: USER,
      threadId,
      agent: gatedAgent(gate),
      userMessage: '这条正在跑',
      thinking: false,
      clientMessageId: 'c_threads_cancel_0001',
    });
    await tick();

    const res = await cancelTurn(threadId);
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('THREAD_RUN_ACTIVE');
    expect(ctx().history.readAll(USER, AGENT, threadId).map((m) => m.role)).toEqual(['user']);

    release();
    await run.settled;
  });
});
