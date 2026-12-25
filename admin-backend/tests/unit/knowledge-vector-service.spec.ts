import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { externalSearch } from '../../src/domain/knowledge/vector-service.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const request = {
  kb_name: 'A',
  query: 'q',
  mode: 'vector' as const,
  top_k: 5,
  thresholds: { summary: 0.15, text: 0.1 },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('externalSearch —— 多库请求与命中归属', () => {
  it('发送 kb_names，命中保留 kb_name，缺失时回退请求 kb_name', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        hits: [
          { kb_name: 'B', text: '来自 B', score: 0.9 },
          { text: '外部服务无 kb_name', score: 0.8 },
        ],
        total_chunks: 4,
        note: 'ok',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await externalSearch(
      { kb_name: '', kb_names: ['A', 'B'], query: 'q', mode: 'vector', top_k: 5, thresholds: { summary: 0.15, text: 0.1 } },
      { url: 'http://vector', timeoutMs: 100 },
    );

    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sent.kb_names).toEqual(['A', 'B']);
    expect(result.hits.map((hit) => hit.kb_name)).toEqual(['B', '']);
    expect(result.total_chunks).toBe(4);
    expect(result.note).toBe('ok');
  });

  it('缺失 total_chunks/note 时回退 null / 空串，非法命中被丢弃', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, { hits: [{ text: '' }, { text: '有效', score: 0.5 }] })),
    );
    const result = await externalSearch(request, { url: 'http://vector', timeoutMs: 100 });
    expect(result.total_chunks).toBeNull();
    expect(result.note).toBe('');
    expect(result.hits).toHaveLength(1);
  });

  it('非 2xx 抛 503 ADM_KB_VECTOR_SERVICE_UNAVAILABLE（不再降级）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(500, { detail: 'boom' })));
    await expect(externalSearch(request, { url: 'http://vector', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'ADM_KB_VECTOR_SERVICE_UNAVAILABLE',
      statusCode: 503,
    });
  });

  it('网络错误抛 503 ADM_KB_VECTOR_SERVICE_UNAVAILABLE', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    await expect(externalSearch(request, { url: 'http://vector', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'ADM_KB_VECTOR_SERVICE_UNAVAILABLE',
    });
  });

  it('超时中止抛 503 ADM_KB_VECTOR_SERVICE_UNAVAILABLE', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
    );
    const error = await externalSearch(request, { url: 'http://vector', timeoutMs: 10 }).catch((err) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('ADM_KB_VECTOR_SERVICE_UNAVAILABLE');
  });

  it('响应非法 JSON 抛 503 ADM_KB_VECTOR_SERVICE_UNAVAILABLE', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not-json', { status: 200 })));
    await expect(externalSearch(request, { url: 'http://vector', timeoutMs: 100 })).rejects.toMatchObject({
      code: 'ADM_KB_VECTOR_SERVICE_UNAVAILABLE',
    });
  });
});
