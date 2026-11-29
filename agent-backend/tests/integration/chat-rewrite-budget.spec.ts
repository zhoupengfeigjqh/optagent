import { afterEach, describe, expect, it } from 'vitest';

import { IntentFocusStore } from '../../src/domain/intent-focus/store.js';
import { MIN_REWRITE_BUDGET_MS } from '../../src/domain/intent-focus/rewrite.js';
import { AGENT, USER, ctxOf, send, setupRewriteEnv, type RewriteEnv } from './support/rewrite-env.js';

const FIRST = '帮我创建一笔原材料采购单';
/** 含改写关键词（词表默认 `上述`）：第二轮命中，但预算已被前序判定批次吃光 */
const FOLLOW_UP = '请根据上述结果分析';

let current: RewriteEnv | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

describe('027 阶段预算：前序批次吃光预算后放弃改写', () => {
  it('剩余 < 300ms → budget_exhausted、零改写调用、回答照常收尾', async () => {
    // 整轮预算压到下限 300ms：技能 + 能力两批判定跑完，剩余必然 < 300ms，
    // 于是"命中关键词"也只能落 budget_exhausted —— 不再依赖人为延迟，避免抖动
    current = await setupRewriteEnv({
      rewrite: true,
      intentFocusLines: ['  timeout_ms: 300'],
    });
    const env = current;
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, FIRST);

    const started = Date.now();
    const res = await send(env.app, thread.threadId, FOLLOW_UP);
    const elapsed = Date.now() - started;

    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('本轮回答');
    expect(env.llmLog.rewritePrompts).toHaveLength(0);

    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records[1]).toMatchObject({
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '',
      rewrite_ms: null,
      rewrite_reason: 'budget_exhausted',
    });

    // 兜底：整轮不得因为"多一次改写"被拖到远超阶段预算
    expect(elapsed).toBeLessThan(5_000);
    // 与实现里的下限同源，避免"改了常量、测试还绿"
    expect(MIN_REWRITE_BUDGET_MS).toBe(300);
  });
});
