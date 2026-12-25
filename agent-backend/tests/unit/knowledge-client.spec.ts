import { afterEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeClient, KnowledgeSearchError } from '../../src/infra/knowledge-client.js';

const SECRET = 'test-secret-0123456789';
const THRESHOLDS = { summary_threshold: 0.6, text_threshold: 0.4 };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('KnowledgeClient.search', () => {
  it('无 AUTH_SECRET 直接失败，不发请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const client = new KnowledgeClient({ adminBackendUrl: 'http://x', authSecret: undefined });
    await expect(
      client.search({ query: 'q', kb_names: ['a'], mode: 'vector', top_k: 5, ...THRESHOLDS }),
    ).rejects.toMatchObject({ code: 'KNOWLEDGE_SEARCH_FAILED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('200 解析为成功结果，请求体带阈值', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        note: '',
        total_chunks: 2,
        elapsed_ms: 10,
        hits: [{ kb_name: 'a', file_id: 'f', file_name: 'x.txt', chunk_index: 1, text: 't', score: 0.9 }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const client = new KnowledgeClient({ adminBackendUrl: 'http://x', authSecret: SECRET });
    const result = await client.search({ query: 'q', kb_names: ['a'], mode: 'vector', top_k: 5, ...THRESHOLDS });
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]!.kb_name).toBe('a');
    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sent).toEqual({
      query: 'q',
      kb_names: ['a'],
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    });
  });

  it('401 读取统一错误信封 code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(401, { error: { code: 'ADM_UNAUTHENTICATED', message: '未登录' } })),
    );
    const client = new KnowledgeClient({ adminBackendUrl: 'http://x', authSecret: SECRET });
    await expect(
      client.search({ query: 'q', kb_names: ['a'], mode: 'vector', top_k: 5, ...THRESHOLDS }),
    ).rejects.toMatchObject({ code: 'ADM_UNAUTHENTICATED' });
  });

  it('网络错误归类为 KNOWLEDGE_SEARCH_FAILED', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    const client = new KnowledgeClient({ adminBackendUrl: 'http://x', authSecret: SECRET });
    await expect(
      client.search({ query: 'q', kb_names: ['a'], mode: 'vector', top_k: 5, ...THRESHOLDS }),
    ).rejects.toBeInstanceOf(KnowledgeSearchError);
  });
});
