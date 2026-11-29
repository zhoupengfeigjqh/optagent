import { afterEach, describe, expect, it } from 'vitest';

import { IntentFocusStore } from '../../src/domain/intent-focus/store.js';
import { AGENT, USER, ctxOf, send, setupRewriteEnv, type RewriteEnv } from './support/rewrite-env.js';

const FIRST = '帮我创建一笔原材料采购单';
/** 含改写关键词（词表默认 `上述`） */
const FOLLOW_UP = '请根据上述结果分析';
const REWRITTEN = '分析上批原材料采购单的到货延迟';

let current: RewriteEnv | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

async function setup(options: Parameters<typeof setupRewriteEnv>[0]): Promise<RewriteEnv> {
  current = await setupRewriteEnv({ rewrite: true, ...options });
  return current;
}

function records(env: RewriteEnv, threadId: string) {
  return new IntentFocusStore(env.root).readAll(USER, AGENT, threadId);
}

describe('027 降级：首轮（无上下文）', () => {
  it('新建会话第一轮：不判也不改写，回答照常', async () => {
    const env = await setup({});
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    const res = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('本轮回答');
    expect(env.llmLog.rewritePrompts).toHaveLength(0);
    expect(records(env, thread.threadId)[0]).toMatchObject({
      input: FOLLOW_UP,
      need_rewrite: null,
      rewrite_keyword: null,
      rewrite_query: '',
      rewrite_reason: 'first_turn',
    });
  });
});

describe('027 降级：改写调用失败', () => {
  it('改写抛错 → llm_failed，聚焦素材退回原话', async () => {
    const env = await setup({ llm: { rewriteFails: true } });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, FIRST);
    const res = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('本轮回答');
    expect(res.payload).not.toContain(REWRITTEN);
    expect(env.llmLog.rewritePrompts).toHaveLength(1);
    // 改写失败 → 本轮所有判定都用原文
    expect(env.laya.states.at(-1)).toBe(FOLLOW_UP);
    expect(records(env, thread.threadId)[1]).toMatchObject({
      input: FOLLOW_UP,
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '',
      rewrite_reason: 'llm_failed',
    });
  });

  it('改写超时（受 rewrite_timeout_ms 约束）→ llm_failed，且耗时确实被截断', async () => {
    const env = await setup({
      llm: { rewriteHangs: true },
      intentFocusLines: ['  rewrite_timeout_ms: 400'],
    });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, FIRST);
    const res = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('本轮回答');
    const record = records(env, thread.threadId)[1];
    expect(record).toMatchObject({ rewrite_reason: 'llm_failed', rewrite_query: '' });
    // 400ms 超时 + 少量调度开销；给足余量但必须远小于整轮 10s
    expect(record!.rewrite_ms).toBeGreaterThanOrEqual(390);
    expect(record!.rewrite_ms).toBeLessThan(3_000);
  });

  it('改写只回思考、不回正文 → empty_output', async () => {
    const env = await setup({ llm: { rewriteEmpty: true } });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, FIRST);
    const res = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('本轮回答');
    expect(records(env, thread.threadId)[1]).toMatchObject({
      need_rewrite: true,
      rewrite_query: '',
      rewrite_reason: 'empty_output',
    });
  });
});
