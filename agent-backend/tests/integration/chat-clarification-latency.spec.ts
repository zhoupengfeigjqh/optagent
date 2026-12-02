/**
 * 计时验证：`POST /api/threads/:id/clarification`（宪章原则五：新增端点 MUST 做计时验证）。
 *
 * 测量口径：同一线程连续提交 ≥ 30 次，取 P95，覆盖三条分支
 * —— 提交成功 / 重复提交（幂等）/ 非法选择（400）。
 * 阈值 P95 ≤ 500ms。
 *
 * 本测试同时是**可复现的测量脚本**：跑一次即输出实测 P95，
 * 结论与口径登记在 `specs/031-intent-focus-layered/tasks.md` 的「实施状态」段。
 */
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
const ROUNDS = 10;
const P95_LIMIT_MS = 500;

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

function writeAgent(name: string): void {
  const dir = agentDir(root, USER, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SOUL.md'), '你是助手。\n', 'utf8');
  writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
  writeFileSync(path.join(dir, 'MCP.json'), JSON.stringify({ servers: [] }), 'utf8');
}

/** 起一个挂着澄清的 run（挂起由闸门发起，与生产路径一致） */
async function startClarifyRun(): Promise<{ clarificationId: string; run: { settled: Promise<void> } }> {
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
        }): Promise<{ kind: string }>;
      };
      await gate.requestClarification({
        options: OPTIONS,
        minSelect: 1,
        allowSkip: true,
        title: '请问你想聚焦哪方面信息（可多选）',
      });
      // 短暂保持本轮活跃：幂等提交要落在同一个 run 里
      await new Promise((resolve) => setTimeout(resolve, 60));
      yield { type: 'content_delta', delta: '本轮继续' };
      yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const run = ctx().runManager.startRun({
    userId: USER,
    threadId,
    agent,
    userMessage: '帮我创建一笔采购单',
    thinking: false,
  });
  // 挂起是脚本执行后才建立的，等它出现再计时
  await vi.waitFor(() => expect(ctx().runManager.pendingClarificationOf(threadId)).not.toBeNull());
  return {
    clarificationId: ctx().runManager.pendingClarificationOf(threadId)!.clarification_id,
    run,
  };
}

async function post(payload: Record<string, unknown>) {
  const startedAt = performance.now();
  const res = await app.inject({
    method: 'POST',
    url: `/api/threads/${threadId}/clarification`,
    payload,
  });
  return { res, ms: performance.now() - startedAt };
}

function p95(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[index]!;
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'optagent-clarification-latency-'));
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

describe('POST /api/threads/:id/clarification —— 计时验证', () => {
  it(`连续 ${ROUNDS * 3} 次提交覆盖三条分支，P95 ≤ ${P95_LIMIT_MS}ms`, async () => {
    const ok: number[] = [];
    const idempotent: number[] = [];
    const invalid: number[] = [];

    for (let round = 0; round < ROUNDS; round += 1) {
      // 同一挂起上依次走三条分支（挂起仍活跃时才有"重复提交"可言）
      const current = await startClarifyRun();

      // ① 非法选择（400）
      const bad = await post({
        clarification_id: current.clarificationId,
        action: 'submit',
        selected: [],
      });
      expect(bad.res.statusCode).toBe(400);
      invalid.push(bad.ms);

      // ② 提交成功
      const submit = await post({
        clarification_id: current.clarificationId,
        action: 'submit',
        selected: ['b:ont-1::B1'],
      });
      expect(submit.res.statusCode).toBe(202);
      ok.push(submit.ms);

      // ③ 重复提交（幂等）
      const again = await post({
        clarification_id: current.clarificationId,
        action: 'submit',
        selected: ['b:ont-1::B1'],
      });
      expect(again.res.statusCode).toBe(202);
      idempotent.push(again.ms);

      await current.run.settled;
    }

    const all = [...ok, ...idempotent, ...invalid];
    const measured = p95(all);
    console.log(
      `[澄清端点计时] 样本 ${all.length} 次（成功 ${ok.length} / 幂等 ${idempotent.length} / 非法 ${invalid.length}），` +
        `P95 ${measured.toFixed(2)}ms（成功 ${p95(ok).toFixed(2)}ms / 幂等 ${p95(idempotent).toFixed(2)}ms / 非法 ${p95(invalid).toFixed(2)}ms）`,
    );

    expect(all.length).toBeGreaterThanOrEqual(30);
    expect(measured).toBeLessThanOrEqual(P95_LIMIT_MS);
  }, 30_000);
});