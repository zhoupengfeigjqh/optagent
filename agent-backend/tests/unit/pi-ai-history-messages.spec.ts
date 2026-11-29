import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmRetryOptions } from '../../src/config.js';
import { PiAiLlmProvider, toContextMessages } from '../../src/infra/llm/pi-ai-provider.js';
import type { LlmEvent } from '../../src/types.js';

const NO_RETRY: LlmRetryOptions = { maxRetries: 0, maxRetryDelayMs: 1_000 };

const MODEL_REF = { api: 'openai-completions', provider: 'deepseek', id: 'deepseek-v4-flash' };

function okStream(text: string): Response {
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('toContextMessages', () => {
  it('assistant 正文转成内容块数组（SDK 的 transformMessages 只接受数组）', () => {
    const messages = toContextMessages(
      [
        { role: 'user', content: '查询铝框库存' },
        { role: 'assistant', content: '已查询完成' },
      ],
      MODEL_REF,
    );

    expect(messages[0]).toMatchObject({ role: 'user', content: '查询铝框库存' });
    const assistant = messages[1] as { role: string; content: unknown };
    expect(assistant.role).toBe('assistant');
    expect(Array.isArray(assistant.content)).toBe(true);
    expect(assistant.content).toEqual([{ type: 'text', text: '已查询完成' }]);
  });

  it('空正文的 assistant 轮次直接丢弃（没有内容块可表达）', () => {
    const messages = toContextMessages(
      [
        { role: 'assistant', content: '   ' },
        { role: 'user', content: '第二问' },
      ],
      MODEL_REF,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: 'user', content: '第二问' });
  });

  it('历史里正文缺失（老档案）按空串处理，不抛异常', () => {
    const messages = toContextMessages(
      [{ role: 'user', content: undefined as never }],
      MODEL_REF,
    );

    expect(messages[0]).toMatchObject({ role: 'user', content: '' });
  });
});

describe('PiAiLlmProvider —— 带 assistant 历史的请求（第二轮起的规划/改写）', () => {
  it('历史里有 assistant 也能正常发出，不再秒失败', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', (_url: unknown, init: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Promise.resolve(okStream('好'));
    });

    const provider = new PiAiLlmProvider({ model: 'deepseek-v4-flash', apiKey: 'k' }, NO_RETRY);
    const events: LlmEvent[] = [];
    for await (const event of provider.streamChat({
      systemPrompt: '你是规划器',
      messages: [
        { role: 'user', content: '查询铝框库存' },
        { role: 'assistant', content: '当前这一步已完成' },
        { role: 'user', content: '查询碳板库存' },
      ],
      tools: [],
      thinking: false,
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.some((event) => event.type === 'content_delta')).toBe(true);
    expect(bodies).toHaveLength(1);
    const sent = bodies[0]!.messages as Array<{ role: string; content: unknown }>;
    expect(sent.filter((message) => message.role !== 'system')).toEqual([
      { role: 'user', content: '查询铝框库存' },
      { role: 'assistant', content: '当前这一步已完成', reasoning_content: '' },
      { role: 'user', content: '查询碳板库存' },
    ]);
  }, 15_000);

  it('工具清单与思考流按契约下发：thinking_delta 与 content_delta 都要转发', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', (_url: unknown, init: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const chunk = (payload: Record<string, unknown>): string =>
        `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, ...payload })}\n\n`;
      const body =
        chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] }) +
        chunk({ choices: [{ index: 0, delta: { reasoning_content: '先看库存' } }] }) +
        chunk({ choices: [{ index: 0, delta: { content: '好' } }] }) +
        chunk({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }) +
        'data: [DONE]\n\n';
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      );
    });

    const provider = new PiAiLlmProvider({ model: 'deepseek-v4-flash', apiKey: 'k' }, NO_RETRY);
    const events: LlmEvent[] = [];
    for await (const event of provider.streamChat({
      systemPrompt: '你是助手',
      messages: [{ role: 'user', content: '你好' }],
      tools: [{ name: 'QueryInventory', description: '查询库存', parameters: { type: 'object' } }],
      thinking: true,
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    expect(events.some((event) => event.type === 'thinking_delta')).toBe(true);
    expect(events.some((event) => event.type === 'content_delta')).toBe(true);
    expect(JSON.stringify(bodies[0]!.tools)).toContain('QueryInventory');
  }, 15_000);

  it('建流同步抛错（鉴权/参数）折成 error 事件，不向调用方抛异常', async () => {
    const provider = new PiAiLlmProvider({ model: 'deepseek-v4-flash', apiKey: 'k' }, NO_RETRY);
    Object.defineProperty(provider, 'provider', {
      value: {
        streamSimple() {
          throw new Error('No API key for provider: deepseek');
        },
      },
    });

    const events: LlmEvent[] = [];
    for await (const event of provider.streamChat({
      systemPrompt: 'S',
      messages: [{ role: 'user', content: '你好' }],
      tools: [],
      thinking: false,
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error' });
    expect(JSON.stringify(events[0])).toContain('No API key for provider');
  });

  it('SDK 直接吐 error 事件（无 errorMessage）也折成 error 事件', async () => {
    const provider = new PiAiLlmProvider({ model: 'deepseek-v4-flash', apiKey: 'k' }, NO_RETRY);
    Object.defineProperty(provider, 'provider', {
      value: {
        streamSimple: () =>
          (async function* () {
            yield { type: 'error', reason: 'error', error: {} };
          })(),
      },
    });

    const events: LlmEvent[] = [];
    for await (const event of provider.streamChat({
      systemPrompt: 'S',
      messages: [{ role: 'user', content: '你好' }],
      tools: [],
      thinking: false,
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error' });
  });

  it('provider 抛非 Error（字符串）也能转成 error 事件', async () => {
    const provider = new PiAiLlmProvider({ model: 'deepseek-v4-flash', apiKey: 'k' }, NO_RETRY);
    Object.defineProperty(provider, 'provider', {
      value: {
        streamSimple() {
          throw 'boom';
        },
      },
    });

    const events: LlmEvent[] = [];
    for await (const event of provider.streamChat({
      systemPrompt: 'S',
      messages: [{ role: 'user', content: '你好' }],
      tools: [],
      thinking: false,
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    expect(events[0]).toMatchObject({ type: 'error' });
    expect(JSON.stringify(events[0])).toContain('boom');
  });
});
