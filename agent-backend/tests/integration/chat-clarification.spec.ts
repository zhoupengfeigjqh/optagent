import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../src/config.js';
import type { AppContext } from '../../src/context.js';
import { agentDir } from '../../src/domain/dirs.js';
import type { AgentRunRequest } from '../../src/domain/run-manager.js';
import { buildServer } from '../../src/server.js';
import type { LlmEvent } from '../../src/types.js';

const USER = 'admin';
const AGENT = 'demo';

const OPTIONS = [
  { id: 'b:ont-1::B1', label: '创建采购单' },
  { id: 'f:ont-1::F1', label: '校验采购单位一致性' },
];

let root: string;
let app: FastifyInstance;
let threadId: string;

function ctx(): AppContext {
  return (app as unknown as { ctx: AppContext }).ctx;
}

function errorCode(res: { json(): unknown }): string {
  return (res.json() as { error: { code: string } }).error.code;
}

function writeAgent(name: string): void {
  const dir = agentDir(root, USER, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SOUL.md'), '你是助手。\n', 'utf8');
  writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
  writeFileSync(path.join(dir, 'MCP.json'), JSON.stringify({ servers: [] }), 'utf8');
}

/**
 * 起一个会发起澄清挂起的 run。
 *
 * 挂起由闸门发起（闸门就是传给 agent 的 interactionSink），
 * 因此端点看到的挂起与生产路径完全一致。
 */
function startClarifyRun(timeoutSeconds = 300, holdMs = 0) {
  const agent = {
    key: { userId: USER, agentName: AGENT },
    activeThreads: 0,
    async *run(req: AgentRunRequest): AsyncIterable<LlmEvent> {
      const gate = req.interactionSink as unknown as {
        requestClarification(input: {
          options: typeof OPTIONS;
          minSelect: number;
          allowSkip: boolean;
          title: string;
          timeoutSeconds?: number;
        }): Promise<{ kind: string; selected?: string[] }>;
      };
      await gate.requestClarification({
        options: OPTIONS,
        minSelect: 1,
        allowSkip: true,
        title: '请问你想聚焦哪方面信息（可多选）',
        timeoutSeconds,
      });
      if (holdMs > 0) await new Promise((resolve) => setTimeout(resolve, holdMs));
      yield { type: 'content_delta', delta: '本轮继续' };
      yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  return ctx().runManager.startRun({
    userId: USER,
    threadId,
    agent,
    userMessage: '帮我创建一笔采购单',
    thinking: false,
  });
}

async function clarificationIdOf(): Promise<string> {
  await vi.waitFor(() => expect(ctx().runManager.pendingClarificationOf(threadId)).not.toBeNull());
  return ctx().runManager.pendingClarificationOf(threadId)!.clarification_id;
}

function post(payload: unknown) {
  return app.inject({
    method: 'POST',
    url: `/api/threads/${threadId}/clarification`,
    payload: payload as Record<string, unknown>,
  });
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'optagent-clarification-'));
  mkdirSync(path.join(root, 'users', USER), { recursive: true });
  const configPath = path.join(root, 'config.yaml');
  writeFileSync(configPath, 'models:\n  - model: test-model\n    api_key: test-key\n', 'utf8');
  const config = loadConfig({
    env: { PUBLIC_BASE_URL: 'http://backend:3000', OPT_AGENT_ROOT: root },
    configPath,
  });
  app = await buildServer({ config });
  writeAgent(AGENT);
  await app.inject({
    method: 'POST',
    url: `/api/agents/${encodeURIComponent(AGENT)}/select`,
  });
  threadId = ctx().threadStore.create(USER, AGENT).threadId;
});

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

describe('POST /api/threads/:id/clarification', () => {
  it('提交合法选择 → 202 settled', async () => {
    const run = startClarifyRun();
    const id = await clarificationIdOf();

    const res = await post({ clarification_id: id, action: 'submit', selected: ['b:ont-1::B1'] });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true, result: 'settled' });
    await run.settled;
  });

  it('重复提交 → 202 already-resolved（幂等）', async () => {
    const run = startClarifyRun();
    const id = await clarificationIdOf();

    await post({ clarification_id: id, action: 'submit', selected: ['b:ont-1::B1'] });
    const again = await post({ clarification_id: id, action: 'submit', selected: ['f:ont-1::F1'] });

    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ accepted: true, result: 'already-resolved' });
    await run.settled;
  });

  it('空选择 → 400 CLARIFICATION_INVALID，挂起保持', async () => {
    const run = startClarifyRun();
    const id = await clarificationIdOf();

    const res = await post({ clarification_id: id, action: 'submit', selected: [] });

    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('CLARIFICATION_INVALID');
    expect(ctx().runManager.pendingClarificationOf(threadId)).not.toBeNull();

    await post({ clarification_id: id, action: 'reject' });
    await run.settled;
  });

  it('含未知候选 id → 400 CLARIFICATION_INVALID', async () => {
    const run = startClarifyRun();
    const id = await clarificationIdOf();

    const res = await post({ clarification_id: id, action: 'submit', selected: ['b:ont-1::NOPE'] });

    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('CLARIFICATION_INVALID');

    await post({ clarification_id: id, action: 'reject' });
    await run.settled;
  });

  it('跳过 → 202，本轮继续', async () => {
    const run = startClarifyRun();
    const id = await clarificationIdOf();

    const res = await post({ clarification_id: id, action: 'reject' });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true, result: 'settled' });
    await run.settled;
  });

  it('挂起已超时 → 409 CLARIFICATION_EXPIRED', async () => {
    const run = startClarifyRun(1, 3_000);
    const id = await clarificationIdOf();
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const res = await post({ clarification_id: id, action: 'submit', selected: ['b:ont-1::B1'] });

    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('CLARIFICATION_EXPIRED');

    ctx().runManager.stop(threadId);
    await run.settled;
  });

  it('澄清 id 不存在 → 404 CLARIFICATION_NOT_FOUND', async () => {
    const res = await post({ clarification_id: 'c_nope', action: 'reject' });

    expect(res.statusCode).toBe(404);
    expect(errorCode(res)).toBe('CLARIFICATION_NOT_FOUND');
  });

  it('请求体含未知字段 → 400 VALIDATION_FAILED', async () => {
    const res = await post({
      clarification_id: 'c_x',
      action: 'reject',
      extra: true,
    });

    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('VALIDATION_FAILED');
  });
});