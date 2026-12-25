/**
 * 集成测试：内部知识检索端点 POST /internal/knowledge/search（T024，契约 §2.4）
 *
 * 覆盖服务 JWT 鉴权（401）、请求体校验（400）、正常多库并集检索（200）、
 * 缺失库跳过、外部检索服务失败（503）、检索内部异常（500），以及结构化日志字段断言（不含 query/正文）。
 */
import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';
import {
  INTERNAL_SERVICE_AUDIENCE,
  INTERNAL_SERVICE_ISSUER,
  INTERNAL_SERVICE_SUBJECT,
} from '../../src/domain/auth/internal-service-auth.js';
import type { KbSearchResult } from '../../src/domain/knowledge/types.js';

const SECRET = 'test-secret-0123456789';

async function sign(secret: string, expSeconds = 60): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ jti: 'jti-test' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(INTERNAL_SERVICE_ISSUER)
    .setAudience(INTERNAL_SERVICE_AUDIENCE)
    .setSubject(INTERNAL_SERVICE_SUBJECT)
    .setIssuedAt(now)
    .setExpirationTime(now + expSeconds)
    .sign(new TextEncoder().encode(secret));
}

function seedKb(fx: TestFixture, name: string, text: string): void {
  const store = fx.ctx.knowledge.store;
  store.createKb({ name });
  const file = store.addFile(name, { originalName: `${name}.txt`, buffer: Buffer.from(text) });
  store.patchFile(name, file.id, { status: 'ready', chunk_count: 1 });
}

/** 打桩外部检索服务（knowledge-service /search）成功响应 */
function stubSearchSuccess(calls?: Array<Record<string, unknown>>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      if (calls) calls.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          hits: [
            {
              kb_name: '甲库',
              file_id: 'f1',
              file_name: '甲库.txt',
              chunk_index: 1,
              text: '苹果种植技术要点',
              summary: '',
              keywords: ['苹果'],
              questions: [],
              score: 0.87,
            },
          ],
          total_chunks: 2,
          note: '向量检索',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }),
  );
}

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    query: '苹果',
    kb_names: ['甲库'],
    mode: 'keyword',
    top_k: 5,
    summary_threshold: 0.7,
    text_threshold: 0.3,
    ...overrides,
  };
}

function post(fx: TestFixture, payload: unknown, token?: string, headers: Record<string, string> = {}) {
  return fx.app.inject({
    method: 'POST',
    url: '/internal/knowledge/search',
    headers: {
      'content-type': 'application/json',
      ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    payload,
  });
}

describe('POST /internal/knowledge/search —— 鉴权', () => {
  let fx: TestFixture;
  beforeEach(async () => {
    fx = await createFixture();
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  it('无凭据 → 401 ADM_UNAUTHENTICATED', async () => {
    const res = await post(fx, body());
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('ADM_UNAUTHENTICATED');
  });

  it('错误签名 → 401 ADM_UNAUTHENTICATED', async () => {
    const res = await post(fx, body(), await sign('wrong-secret-0123456'));
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('ADM_UNAUTHENTICATED');
  });

  it('过期 token → 401 ADM_UNAUTHENTICATED', async () => {
    const res = await post(fx, body(), await sign(SECRET, -10));
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('ADM_UNAUTHENTICATED');
  });
});

describe('POST /internal/knowledge/search —— 请求体校验', () => {
  let fx: TestFixture;
  let token: string;
  beforeEach(async () => {
    fx = await createFixture();
    token = await sign(SECRET);
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  const invalidCases: Array<[string, Record<string, unknown>]> = [
    ['query 空', { query: '   ' }],
    ['query 超 1000', { query: 'x'.repeat(1001) }],
    ['kb_names 空', { kb_names: [] }],
    ['kb_names 重复', { kb_names: ['甲库', '甲库'] }],
    ['kb_names 超 20', { kb_names: Array.from({ length: 21 }, (_, i) => `库${i}`) }],
    ['kb_names 空项', { kb_names: ['甲库', '  '] }],
    ['kb_names 元素超 64', { kb_names: ['x'.repeat(65)] }],
    ['mode 非法', { mode: 'bm25' }],
    ['top_k = 0', { top_k: 0 }],
    ['top_k = 31', { top_k: 31 }],
    ['top_k 小数', { top_k: 1.5 }],
    ['summary_threshold 缺失', { summary_threshold: undefined }],
    ['text_threshold 缺失', { text_threshold: undefined }],
    ['summary_threshold 越界', { summary_threshold: -0.1 }],
    ['text_threshold 越界', { text_threshold: 1.1 }],
    ['阈值非数字', { summary_threshold: '0.5' }],
  ];

  for (const [label, overrides] of invalidCases) {
    it(`${label} → 400 VALIDATION_FAILED`, async () => {
      const res = await post(fx, body(overrides), token);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    });
  }
});

describe('POST /internal/knowledge/search —— 正常检索、失败与日志', () => {
  let fx: TestFixture;
  let token: string;
  beforeEach(async () => {
    fx = await createFixture();
    token = await sign(SECRET);
    seedKb(fx, '甲库', '苹果种植技术要点');
    seedKb(fx, '乙库', '苹果软件产品说明');
  });
  afterEach(async () => {
    await fx.cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('合法请求 200：只把存在的并集库发往外部服务，命中含 kb_name', async () => {
    const calls: Array<Record<string, unknown>> = [];
    stubSearchSuccess(calls);
    const res = await post(fx, body({ kb_names: ['甲库', '乙库'], query: '苹果', top_k: 1 }), token);
    expect(res.statusCode).toBe(200);
    const result = res.json() as KbSearchResult;
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toHaveProperty('kb_name', '甲库');
    expect(result.total_chunks).toBe(2);
    expect(result.note).toBe('向量检索');
    expect(result).not.toHaveProperty('engine');
    expect(result).not.toHaveProperty('degraded');
    expect(calls[0]).toMatchObject({
      kb_name: '',
      kb_names: ['甲库', '乙库'],
      query: '苹果',
      mode: 'keyword',
      top_k: 1,
      thresholds: { summary: 0.7, text: 0.3 },
    });
  });

  it('合法请求 200：top_k 上界 30 被接受且结果按 top_k 截断', async () => {
    stubSearchSuccess();
    const res = await post(fx, body({ top_k: 30 }), token);
    expect(res.statusCode).toBe(200);
    expect((res.json() as KbSearchResult).hits.length).toBeLessThanOrEqual(30);
  });

  it('缺失库跳过并写 note；全部缺失 → 200 空命中且不请求外部服务', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ hits: [], total_chunks: 1, note: '' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const partial = await post(fx, body({ kb_names: ['甲库', '不存在库'] }), token);
    expect(partial.statusCode).toBe(200);
    expect((partial.json() as KbSearchResult).note).toContain('以下知识库已失效：不存在库');

    fetchMock.mockClear();
    const allMissing = await post(fx, body({ kb_names: ['不存在库'] }), token);
    expect(allMissing.statusCode).toBe(200);
    expect((allMissing.json() as KbSearchResult).hits).toEqual([]);
    expect((allMissing.json() as KbSearchResult).note).toBe('所选知识库均已失效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('外部检索服务失败 → 503 ADM_KB_VECTOR_SERVICE_UNAVAILABLE（不降级本地）', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ detail: 'boom' }), { status: 500 })),
    );

    const res = await post(fx, body(), token);
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('ADM_KB_VECTOR_SERVICE_UNAVAILABLE');
    expect(res.json().error.message).toContain('外部检索服务不可用');
  });

  it('检索内部异常 → 500 INTERNAL_ERROR（统一错误信封）', async () => {
    vi.spyOn(fx.ctx.knowledge, 'searchMultiKb').mockRejectedValueOnce(new Error('意外异常'));
    const res = await post(fx, body(), token);
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe('INTERNAL_ERROR');
  });

  it('结构化日志含契约字段且不含 query/正文，透传 X-Request-Id', async () => {
    stubSearchSuccess();
    const info = vi.spyOn(fx.ctx.loggers.logger, 'info');
    const res = await post(fx, body({ query: '苹果' }), token, { 'x-request-id': 'req-abc-123' });
    expect(res.statusCode).toBe(200);
    const logged = info.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .find((entry) => entry?.event === 'knowledge.agent_search');
    expect(logged).toBeDefined();
    expect(logged).toMatchObject({
      event: 'knowledge.agent_search',
      x_request_id: 'req-abc-123',
      kb_count: 1,
      mode: 'keyword',
      top_k: 5,
      summary_threshold: 0.7,
      text_threshold: 0.3,
      hit_count: 1,
      status: 'ok',
    });
    expect(logged).not.toHaveProperty('engine');
    expect(logged).not.toHaveProperty('degraded');
    expect(logged).toHaveProperty('req_id');
    expect(logged).toHaveProperty('duration_ms');
    expect(JSON.stringify(logged)).not.toContain('苹果');
  });
});
