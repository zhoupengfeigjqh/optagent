import type { Logger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  labelChunk,
  localLabels,
  parseLabelJson,
  type LabelerOptions,
} from '../../src/domain/knowledge/labels.js';

const logger = { warn: vi.fn(), info: vi.fn() } as unknown as Logger;
const options = (overrides: Partial<LabelerOptions> = {}): LabelerOptions => ({
  apiUrl: 'http://llm.test/chat/completions',
  apiKey: 'sk-test',
  model: 'test-model',
  timeoutMs: 100,
  logger,
  ...overrides,
});

function stubResponse(body: unknown, status = 200): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('knowledge/labels —— JSON 解析与本地兜底', () => {
  it('本地标签产出关键词/摘要/问题', () => {
    const labels = localLabels('货叉伸出超时故障排查手册');
    expect(labels.keywords.length).toBeGreaterThan(0);
    expect(labels.summary).toBeTruthy();
    expect(labels.questions.length).toBeGreaterThan(0);
  });

  it('解析严格 JSON、代码围栏与字段过滤', () => {
    expect(parseLabelJson('```json\n{"keywords":["a","a"," "],"summary":" 摘要 ","questions":["q?"]}\n```')).toEqual({
      keywords: ['a'],
      summary: '摘要',
      questions: ['q?'],
    });
  });

  it('非法 JSON / 非对象 / 空字段返回 null', () => {
    expect(parseLabelJson('not json')).toBeNull();
    expect(parseLabelJson('[]')).toBeNull();
    expect(parseLabelJson('null')).toBeNull();
    expect(parseLabelJson('{"keywords":[],"summary":"","questions":[]}')).toBeNull();
    expect(parseLabelJson('{"keywords":12}')).toBeNull();
  });

  it('摘要超长截断到 50 字，数组按上限截断', () => {
    const result = parseLabelJson(JSON.stringify({
      keywords: Array.from({ length: 10 }, (_, i) => `k${i}`),
      summary: '长'.repeat(100),
      questions: Array.from({ length: 10 }, (_, i) => `q${i}`),
    }));
    expect(result?.keywords).toHaveLength(5);
    expect(result?.questions).toHaveLength(5);
    expect(result?.summary).toHaveLength(50);
  });
});

describe('knowledge/labels —— LLM 优先与降级', () => {
  it('未配置 apiUrl：直接本地，不发请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const outcome = await labelChunk('故障排查', options({ apiUrl: null }));
    expect(outcome.by).toBe('local');
    expect(fetchMock).not.toHaveBeenCalled();

    const empty = await labelChunk('故障排查', options({ apiUrl: '' }));
    expect(empty.by).toBe('local');
  });

  it('LLM 成功：带 Authorization 请求，返回 LLM 字段', async () => {
    stubResponse({ choices: [{ message: { content: '{"keywords":["术语"],"summary":"LLM摘要","questions":["问题？"]}' } }] });
    const outcome = await labelChunk('故障排查', options());
    expect(outcome.by).toBe('llm');
    expect(outcome.labels).toEqual({ keywords: ['术语'], summary: 'LLM摘要', questions: ['问题？'] });
    const init = vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(JSON.parse(String(init.body)).messages).toHaveLength(2);
  });

  it('LLM 成功但部分字段为空：回填空缺字段', async () => {
    stubResponse({ choices: [{ message: { content: '{"keywords":[],"summary":"LLM摘要","questions":[]}' } }] });
    const outcome = await labelChunk('货叉伸出超时故障排查', options());
    expect(outcome.by).toBe('llm');
    expect(outcome.labels.keywords.length).toBeGreaterThan(0);
    expect(outcome.labels.summary).toBeTruthy();
    expect(outcome.labels.questions.length).toBeGreaterThan(0);
  });

  it('无 apiKey 时不带 Authorization；配置空 key 同样省略', async () => {
    stubResponse({ choices: [{ message: { content: '{"summary":"摘要"}' } }] });
    await labelChunk('故障', options({ apiKey: null }));
    expect(((vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('非 2xx / 内容不可解析 / 网络错误：均回落本地并带 warning', async () => {
    stubResponse({}, 500);
    const http = await labelChunk('故障', options());
    expect(http.by).toBe('local');
    expect(http.warning).toContain('无法解析');
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'knowledge.label.llm_http_error' }), expect.any(String));

    stubResponse({ choices: [{ message: { content: 'bad json' } }] });
    const bad = await labelChunk('故障', options());
    expect(bad.by).toBe('local');
    expect(bad.warning).toContain('无法解析');

    stubResponse({ choices: [{ message: { content: 123 } }] });
    expect((await labelChunk('故障', options())).by).toBe('local');

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('网络断开'); }));
    const net = await labelChunk('故障', options());
    expect(net.by).toBe('local');
    expect(net.warning).toContain('网络断开');
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'knowledge.label.llm_failed' }), expect.any(String));
  });
});
