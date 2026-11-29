import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LlmRetryOptions } from '../../src/config.js';
import { createPlanLlm } from '../../src/infra/plan-llm.js';
import { PiAiLlmProvider } from '../../src/infra/llm/pi-ai-provider.js';
import { ONTOLOGY_YAML, SECURITIES } from './support/plan-ontology.js';
import { call, cleanupFixtures, countingTool, runPlanned, say } from './support/plan-harness.js';

const NO_RETRY: LlmRetryOptions = { maxRetries: 0, maxRetryDelayMs: 1_000 };

const PLAN_ONE = JSON.stringify([
  { seqId: 1, taskName: '查询库存', content: '查询库存', coreAction: 'QueryInventory', type: 'query' },
]);

const PLAN_TWO = JSON.stringify([
  { seqId: 1, taskName: '查询库存', content: '查询库存', coreAction: 'QueryInventory', type: 'query' },
  {
    seqId: 2,
    taskName: '创建采购单',
    content: '创建采购单',
    coreAction: 'CreatePurchaseRecord',
    type: 'command',
  },
]);

/** OpenAI 兼容流：正文片 + 结束标记（规划端口只消费 content_delta） */
function sseJson(text: string): Response {
  const chunk = (payload: Record<string, unknown>): string =>
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, ...payload })}\n\n`;
  const body =
    chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] }) +
    chunk({ choices: [{ index: 0, delta: { content: text } }] }) +
    chunk({
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }) +
    'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const ASSISTANT_REPLY = '查到 3 种缺料，采购单 PO-1 已创建完成。';

afterEach(() => {
  cleanupFixtures();
  vi.unstubAllGlobals();
});

describe('两轮对话：消息 → 规划 → 执行 → 收尾', () => {
  it('第二轮带 assistant 历史仍能规划并执行（回归：曾经秒失败并耗尽重试）', async () => {
    const query = countingTool('erp__QueryInventory', '查询库存', { count: 3 });
    const stock = countingTool('erp__checkStock', '校验库存', { pass: true });
    const create = countingTool('erp__CreatePurchaseRecord', '创建采购单', { id: 'PO-1' });

    // —— 第一轮：脚本化规划，跑完两步 + 滚动收尾 ——
    const first = await runPlanned({
      ontologyYaml: ONTOLOGY_YAML,
      securities: SECURITIES,
      tools: [query.tool, stock.tool, create.tool],
      planOutputs: [PLAN_TWO, '[]'],
      loopTurn: (hop) => {
        if (hop === 0) return call('erp__QueryInventory', 'c1');
        if (hop === 1) return say('查到 3 种缺料');
        if (hop === 2) return call('erp__checkStock', 'c2');
        if (hop === 3) return call('erp__CreatePurchaseRecord', 'c3');
        return say(ASSISTANT_REPLY);
      },
    });

    expect(first.finish).toBe('completed');
    expect(first.state.totalSteps).toBe(2);
    expect(first.suspends).toEqual([]);

    // —— 第二轮：同一会话再发一条，历史里有 assistant 正文 ——
    const bodies: Array<Record<string, unknown>> = [];
    const script: string[] = [PLAN_ONE, '[]'];
    vi.stubGlobal('fetch', (_url: unknown, init: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Promise.resolve(sseJson(script.shift() ?? '[]'));
    });

    const provider = new PiAiLlmProvider({ model: 'deepseek-v4-flash', apiKey: 'k' }, NO_RETRY);
    const second = await runPlanned({
      ontologyYaml: ONTOLOGY_YAML,
      securities: SECURITIES,
      tools: [query.tool, stock.tool, create.tool],
      planOutputs: [],
      planLlm: createPlanLlm(provider),
      history: [
        { role: 'user', content: '帮我补齐缺料采购' },
        { role: 'assistant', content: ASSISTANT_REPLY },
      ],
      loopTurn: (hop) => (hop === 0 ? call('erp__QueryInventory', 'd1') : say('第二轮已完成')),
    });

    // 规划请求真的带上了 assistant 历史（这正是曾经触发 SDK TypeError 的输入）
    const sent = (bodies[0]?.messages ?? []) as Array<{ role: string; content: unknown }>;
    expect(
      sent.some((message) => message.role === 'assistant' && message.content === ASSISTANT_REPLY),
    ).toBe(true);

    // 第二轮：规划成功 → 执行 → 滚动 [] 收尾；全程没有调用失败
    expect(second.finish).toBe('completed');
    expect(second.state.totalSteps).toBe(1);
    expect(second.events.some((event) => event.type === 'error')).toBe(false);
    expect(second.logs.some((item) => item.event === 'plan.call.failed')).toBe(false);
    expect(second.logs.some((item) => item.event === 'plan.abandoned')).toBe(false);
    expect(second.logs.filter((item) => item.event === 'plan.parsed')).toHaveLength(2);
    expect(second.planCalls).toBe(2);
  }, 20_000);

  it('第二轮规划调用失败时，日志必须给出原因（不再只剩「重试耗尽」）', async () => {
    const query = countingTool('erp__QueryInventory', '查询库存');
    let attempts = 0;
    const failing = async (): Promise<string> => {
      attempts += 1;
      throw new TypeError('assistantMsg.content.flatMap is not a function');
    };

    const run = await runPlanned({
      ontologyYaml: ONTOLOGY_YAML,
      securities: SECURITIES,
      tools: [query.tool],
      planOutputs: [],
      planLlm: failing as never,
      history: [
        { role: 'user', content: '上一轮问题' },
        { role: 'assistant', content: '上一轮回答' },
      ],
      loopTurn: () => say('回退到既有流程'),
    });

    expect(attempts).toBe(3);
    expect(run.finish).toBe('unavailable');
    const failed = run.logs.filter((item) => item.event === 'plan.call.failed');
    expect(failed).toHaveLength(3);
    expect(failed[0]).toMatchObject({ retry: 0, reason: 'assistantMsg.content.flatMap is not a function' });
    expect(run.logs).toContainEqual(
      expect.objectContaining({
        event: 'plan.abandoned',
        reason: 'retry_exhausted',
        last_error: 'assistantMsg.content.flatMap is not a function',
      }),
    );
  });
});
