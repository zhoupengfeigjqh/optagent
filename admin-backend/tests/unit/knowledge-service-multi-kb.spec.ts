import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import { KnowledgeService } from '../../src/domain/knowledge/service.js';
import type { KnowledgeStore } from '../../src/domain/knowledge/store.js';

const DEFAULT_THRESHOLDS = { summary_threshold: 0.5, text_threshold: 0.5 };

function buildService(known: string[]): KnowledgeService {
  const store = {
    findKb: (name: string) => (known.includes(name) ? { name } : null),
    requireKb: (name: string) => {
      if (!known.includes(name)) throw new ApiError(ERROR_CODES.ADM_KB_NOT_FOUND, `知识库不存在：${name}`);
      return { name };
    },
    listFiles: () => [],
    listKnowledge: () => [],
  } as unknown as KnowledgeStore;
  return new KnowledgeService({
    store,
    vectorServiceUrl: 'http://vector.test',
    vectorServiceTimeoutMs: 100,
    kbIngestTimeoutMs: 100,
    parseServiceUrl: null,
    parseServiceTimeoutMs: 100,
    llm: { apiUrl: null, apiKey: null, model: '', timeoutMs: 1 },
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('KnowledgeService.searchMultiKb', () => {
  it('缺失库跳过并写 note；只把存在库作为 kb_names 发往外部检索服务，阈值映射为 thresholds', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        hits: [{ kb_name: 'A', file_id: 'f1', file_name: 'a.txt', chunk_index: 1, text: '命中', score: 0.9 }],
        total_chunks: 2,
        note: '向量检索',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await buildService(['A', 'B']).searchMultiKb(['A', 'C', 'B'], {
      query: 'q',
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.2,
      text_threshold: 0.8,
    });

    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sent.kb_names).toEqual(['A', 'B']);
    expect(sent.kb_name).toBe('');
    expect(sent.thresholds).toEqual({ summary: 0.2, text: 0.8 });
    expect(result.hits).toHaveLength(1);
    expect(result.total_chunks).toBe(2);
    expect(result.note).toContain('向量检索');
    expect(result.note).toContain('以下知识库已失效：C');
  });

  it('全部缺失时返回空命中与明确说明，不发外部请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await buildService([]).searchMultiKb(['X', 'Y'], {
      query: 'q',
      mode: 'vector',
      top_k: 5,
      ...DEFAULT_THRESHOLDS,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.hits).toEqual([]);
    expect(result.total_chunks).toBe(0);
    expect(result.note).toBe('所选知识库均已失效');
  });

  it('外部检索失败直接抛 503，不再降级本地', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(500, { detail: 'boom' })));
    await expect(
      buildService(['A']).searchMultiKb(['A'], {
        query: 'q',
        mode: 'vector',
        top_k: 5,
        ...DEFAULT_THRESHOLDS,
      }),
    ).rejects.toMatchObject({ code: 'ADM_KB_VECTOR_SERVICE_UNAVAILABLE', statusCode: 503 });
  });

  it('阈值缺失或越界 → 400 VALIDATION_FAILED，且不发外部请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = buildService(['A']);
    const badInputs = [
      { summary_threshold: undefined, text_threshold: 0.5 },
      { summary_threshold: 0.5, text_threshold: undefined },
      { summary_threshold: -0.1, text_threshold: 0.5 },
      { summary_threshold: 0.5, text_threshold: 1.1 },
      { summary_threshold: '0.5', text_threshold: 0.5 },
    ];
    for (const thresholds of badInputs) {
      await expect(
        service.searchMultiKb(['A'], { query: 'q', mode: 'vector', top_k: 5, ...thresholds }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('KnowledgeService.search（单库命中测试）', () => {
  it('校验 query/mode/top_k/阈值并透传 kb_name 与阈值', async () => {
    const service = buildService(['A']);
    await expect(service.search('A', { query: '  ' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.search('A', { query: 'q', mode: 'bogus' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.search('A', { query: 'q', top_k: 'abc' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.search('A', { query: 'q', top_k: 31 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.search('A', { query: 'q', top_k: 1.5 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    const fetchMock = vi.fn(async () => jsonResponse(200, { hits: [], total_chunks: 3, note: 'n' }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await service.search('A', {
      query: '苹果',
      mode: 'keyword',
      top_k: 30,
      summary_threshold: 0.25,
      text_threshold: 0.75,
    });
    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sent).toMatchObject({ kb_name: 'A', query: '苹果', mode: 'keyword', top_k: 30 });
    expect(sent.thresholds).toEqual({ summary: 0.25, text: 0.75 });
    expect(result).toMatchObject({ mode: 'keyword', query: '苹果', total_chunks: 3, hits: [], note: 'n' });
    expect(result).not.toHaveProperty('engine');
    expect(result).not.toHaveProperty('degraded');
  });

  it('单库搜索缺少阈值 → VALIDATION_FAILED', async () => {
    const service = buildService(['A']);
    await expect(service.search('A', { query: 'q' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.search('A', { query: 'q', summary_threshold: 0.5, text_threshold: 2 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('外部未返回 total_chunks 时回退本地就绪文件切片数', async () => {
    const store = {
      findKb: (name: string) => (name === 'A' ? { name } : null),
      requireKb: () => ({ name: 'A' }),
      listFiles: () => [
        { status: 'ready', chunk_count: 2 },
        { status: 'failed', chunk_count: 9 },
      ],
    } as unknown as KnowledgeStore;
    const service = new KnowledgeService({
      store,
      vectorServiceUrl: 'http://vector.test',
      vectorServiceTimeoutMs: 100,
      kbIngestTimeoutMs: 100,
      parseServiceUrl: null,
      parseServiceTimeoutMs: 100,
      llm: { apiUrl: null, apiKey: null, model: '', timeoutMs: 1 },
    });
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { hits: [{ text: 't', score: 0.5 }] })));
    const result = await service.search('A', { query: 'q', ...DEFAULT_THRESHOLDS });
    expect(result.total_chunks).toBe(2);
    expect(result.hits).toHaveLength(1);
  });

  it('外部失败抛 503；知识库不存在抛 404', async () => {
    const service = buildService(['A']);
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(503, { detail: 'down' })));
    await expect(service.search('A', { query: 'q', ...DEFAULT_THRESHOLDS })).rejects.toMatchObject({
      code: 'ADM_KB_VECTOR_SERVICE_UNAVAILABLE',
    });
    await expect(
      service.search('missing', { query: 'q', ...DEFAULT_THRESHOLDS }),
    ).rejects.toMatchObject({ code: 'ADM_KB_NOT_FOUND' });
  });
});
