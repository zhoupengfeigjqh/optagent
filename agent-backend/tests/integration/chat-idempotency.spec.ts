import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/config.js';
import type { AppContext } from '../../src/context.js';
import { agentDir } from '../../src/domain/dirs.js';
import type { ChatAgent } from '../../src/infra/agent-factory.js';
import { buildServer } from '../../src/server.js';
import type { LlmEvent } from '../../src/types.js';

const USER = 'admin';
const AGENT = 'demo';

/** 记录模型被调用了几次：幂等命中的判据就是「不增加」 */
let modelRuns = 0;

function fakeAgent(): ChatAgent {
  const agent = {
    key: { userId: USER, agentName: AGENT },
    activeThreads: 0,
    lastActiveAt: Date.now(),
    config: {
      agentName: AGENT,
      systemPrompt: '你是助手。',
      enabledTools: [],
      mcpServers: [],
      skills: [],
    },
    configFingerprint: 'test-fingerprint',
    unavailableMcp: () => [],
    mcpStatusOf: () => 'connected',
    probeMcp: async () => [],
    mcpReady: async () => true,
    dispose: () => undefined,
    async *run(): AsyncIterable<LlmEvent> {
      modelRuns += 1;
      yield { type: 'content_delta', delta: `回答${modelRuns}` };
      yield { type: 'done', usage: { inputTokens: 2, outputTokens: 3 } };
    },
  };
  return agent as unknown as ChatAgent;
}

describe('033 幂等：同一 client_message_id 只落一次库', () => {
  let app: FastifyInstance;
  let root: string;
  let port: number;

  function ctx(): AppContext {
    return (app as unknown as { ctx: AppContext }).ctx;
  }

  function newThread(): string {
    return ctx().threadStore.create(USER, AGENT).threadId;
  }

  async function send(body: Record<string, unknown>): Promise<{ status: number; text: string }> {
    const res = await fetch(`http://127.0.0.1:${port}/api/threads/${body.threadId as string}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ content: body.content, client_message_id: body.client_message_id }),
    });
    return { status: res.status, text: await res.text() };
  }

  /** 等本轮从 active 里摘掉：续传与幂等都只在「非进行中」才成立 */
  async function waitIdle(threadId: string): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      if (!ctx().runManager.hasActive(threadId)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('本轮 1s 内未收尾');
  }

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-chat-idem-'));
    fs.mkdirSync(path.join(root, 'users', USER), { recursive: true });
    const configPath = path.join(root, 'config.yaml');
    fs.writeFileSync(configPath, 'models:\n  - model: test-model\n    api_key: test-key\n', 'utf8');
    const config = loadConfig({
      env: { PUBLIC_BASE_URL: 'http://backend:3000', OPT_AGENT_ROOT: root },
      configPath,
    });

    const dir = agentDir(root, USER, AGENT);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SOUL.md'), '你是助手。\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
    fs.writeFileSync(path.join(dir, 'MCP.json'), JSON.stringify({ servers: [] }), 'utf8');

    app = await buildServer({ config });
    ctx().getOrCreateAgent = async () => fakeAgent();
    await app.inject({ method: 'POST', url: `/api/agents/${encodeURIComponent(AGENT)}/select` });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    port = typeof address === 'object' && address !== null ? address.port : 0;
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('同 id 同内容：第二次不调模型，历史仍只有一对消息，且回放原始 message_id', async () => {
    const threadId = newThread();
    const clientId = 'c_same_content_01';
    const before = modelRuns;

    const first = await send({ threadId, content: '你好', client_message_id: clientId });
    expect(first.status).toBe(200);
    expect(first.text).toContain('event: done');
    await waitIdle(threadId);
    expect(modelRuns).toBe(before + 1);

    const second = await send({ threadId, content: '你好', client_message_id: clientId });
    expect(second.status).toBe(200);
    expect(second.text).toContain('event: content');
    expect(second.text).toContain('event: done');
    expect(modelRuns).toBe(before + 1);

    const messages = ctx().history.readAll(USER, AGENT, threadId);
    expect(messages).toHaveLength(2);
    const assistantId = messages[1]?.id;
    expect(assistantId).toBeDefined();
    expect(second.text).toContain(String(assistantId));
  });

  it('同 id 不同内容：按新请求执行并新增一对消息', async () => {
    const threadId = newThread();
    const clientId = 'c_other_content_01';
    const before = modelRuns;

    await send({ threadId, content: '第一个问题', client_message_id: clientId });
    await waitIdle(threadId);

    const changed = await send({ threadId, content: '换了内容', client_message_id: clientId });
    expect(changed.status).toBe(200);
    await waitIdle(threadId);

    expect(modelRuns).toBe(before + 2);
    const messages = ctx().history.readAll(USER, AGENT, threadId);
    expect(messages).toHaveLength(4);
    expect(messages[0]?.content).toBe('第一个问题');
    expect(messages[2]?.content).toBe('换了内容');
    expect(messages[3]?.content).toBe(`回答${before + 2}`);
  });

  it('只有 user 没有 assistant（上次中断）：复用该 user 行，只新增 assistant', async () => {
    const threadId = newThread();
    const clientId = 'c_interrupted_001';
    const before = modelRuns;

    await ctx().history.append(USER, AGENT, threadId, {
      role: 'user',
      content: '中断的问题',
      client_message_id: clientId,
    });

    const res = await send({ threadId, content: '中断的问题', client_message_id: clientId });
    expect(res.status).toBe(200);
    await waitIdle(threadId);

    expect(modelRuns).toBe(before + 1);
    const messages = ctx().history.readAll(USER, AGENT, threadId);
    // 034：同一 client_message_id 的未完成轮次重试 → 只有一条 user 行 + 一条 assistant
    expect(messages).toHaveLength(2);
    expect(messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(messages[0]?.content).toBe('中断的问题');
    expect(messages[1]?.role).toBe('assistant');
  });

  it('非法 client_message_id：400 VALIDATION_FAILED', async () => {
    const threadId = newThread();

    const res = await send({ threadId, content: '你好', client_message_id: 'bad id!' });
    expect(res.status).toBe(400);
    expect(res.text).toContain('VALIDATION_FAILED');
    expect(ctx().history.readAll(USER, AGENT, threadId)).toHaveLength(0);
  });
});
