/**
 * 知识库管理 REST 回归测试（存量 POC 覆盖补齐）
 *
 * 覆盖建库/列表/详情/更新、文件上传与规则覆盖、切片任务与状态、命中测试、服务状态。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';

let fx: TestFixture;
const KB = '运维手册';

const url = (suffix = ''): string => `/api/admin/knowledge/${encodeURIComponent(KB)}${suffix}`;

async function upload(name: string, fileName: string, content: string) {
  const boundary = '----optagent-test';
  const body = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${fileName}"`,
    'Content-Type: text/plain',
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return fx.app.inject({
    method: 'POST',
    url: `/api/admin/knowledge/${encodeURIComponent(name)}/files`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: body,
  });
}

beforeEach(async () => {
  fx = await createFixture();
});

afterEach(async () => {
  await fx.cleanup();
  vi.unstubAllGlobals();
});

describe('知识库 CRUD 与列表', () => {
  it('GET 列表分页、service-status 可用', async () => {
    const empty = await fx.app.inject({ method: 'GET', url: '/api/admin/knowledge?page=1' });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().items).toEqual([]);

    for (let i = 0; i < 10; i += 1) {
      await fx.app.inject({ method: 'POST', url: '/api/admin/knowledge', payload: { name: `库${i}` } });
    }
    const page1 = await fx.app.inject({ method: 'GET', url: '/api/admin/knowledge?page=1' });
    expect(page1.json().items.length).toBeLessThanOrEqual(8);
    expect(page1.json().total).toBe(10);

    const status = await fx.app.inject({ method: 'GET', url: '/api/admin/knowledge/service-status' });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toHaveProperty('vector_service_url');
  });

  it('POST 建库校验名称，PUT 校验 description 并更新，GET 详情含统计', async () => {
    const bad = await fx.app.inject({ method: 'POST', url: '/api/admin/knowledge', payload: { name: '  ' } });
    expect(bad.statusCode).toBe(400);

    const created = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/knowledge',
      payload: { name: KB, description: '说明', chunk_rule: { mode: 'paragraph', min_tokens: 0 } },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: KB, description: '说明' });

    const detail = await fx.app.inject({ method: 'GET', url: url() });
    expect(detail.json()).toMatchObject({ name: KB, file_count: 0, chunk_count: 0, tasks: [] });

    const badPatch = await fx.app.inject({ method: 'PUT', url: url(), payload: { description: 123 } });
    expect(badPatch.statusCode).toBe(400);
    const patched = await fx.app.inject({ method: 'PUT', url: url(), payload: { description: '新说明' } });
    expect(patched.json().description).toBe('新说明');

    const missing = await fx.app.inject({ method: 'GET', url: '/api/admin/knowledge/不存在' });
    expect(missing.statusCode).toBe(404);
  });
});

describe('文件、规则覆盖与任务', () => {
  beforeEach(async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/knowledge', payload: { name: KB } });
  });

  it('上传文件：缺少 file 字段 400；成功后列表/详情可读', async () => {
    const boundary = '----optagent-test';
    const noFile = await fx.app.inject({
      method: 'POST',
      url: url('/files'),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: [
        `--${boundary}`,
        'Content-Disposition: form-data; name="note"',
        '',
        'y',
        `--${boundary}--`,
        '',
      ].join('\r\n'),
    });
    expect(noFile.statusCode).toBe(400);

    const uploaded = await upload(KB, '手册.txt', '第一章：货叉伸出超时的排查步骤。第二章：管理员密码重置。');
    expect(uploaded.statusCode).toBe(201);
    const fileId = uploaded.json().id as string;

    const files = await fx.app.inject({ method: 'GET', url: url('/files') });
    expect(files.json()).toMatchObject({ total: 1 });

    const detail = await fx.app.inject({ method: 'GET', url: url(`/files/${fileId}`) });
    expect(detail.json()).toMatchObject({ rule_source: 'kb', chunks: [] });

    const missing = await fx.app.inject({ method: 'GET', url: url('/files/not-exist') });
    expect(missing.statusCode).toBe(404);
  });

  it('文件规则覆盖：缺少字段/类型非法 400，合法规则切换 rule_source', async () => {
    const uploaded = await upload(KB, '规则.txt', '内容足够长的文本用于切片测试。');
    const fileId = uploaded.json().id as string;

    const missingField = await fx.app.inject({ method: 'PUT', url: url(`/files/${fileId}`), payload: {} });
    expect(missingField.statusCode).toBe(400);
    const badRule = await fx.app.inject({ method: 'PUT', url: url(`/files/${fileId}`), payload: { rule_override: 'x' } });
    expect(badRule.statusCode).toBe(400);
    const badShape = await fx.app.inject({
      method: 'PUT',
      url: url(`/files/${fileId}`),
      payload: { rule_override: { mode: 'bogus' } },
    });
    expect(badShape.statusCode).toBe(400);

    const overridden = await fx.app.inject({
      method: 'PUT',
      url: url(`/files/${fileId}`),
      payload: { rule_override: { mode: 'paragraph', max_tokens: 200, overlap: 0, separator: '\n\n', min_tokens: 0 } },
    });
    expect(overridden.statusCode).toBe(200);
    const detail = await fx.app.inject({ method: 'GET', url: url(`/files/${fileId}`) });
    expect(detail.json().rule_source).toBe('file');

    const reset = await fx.app.inject({ method: 'PUT', url: url(`/files/${fileId}`), payload: { rule_override: null } });
    expect(reset.statusCode).toBe(200);
  });

  it('切片任务：触发返回 202，重复触发复用活动任务，任务列表可查', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ inserted: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const uploaded = await upload(KB, '切片.txt', '第一段内容。第二段内容。第三段内容。');
    const fileId = uploaded.json().id as string;

    const sliced = await fx.app.inject({ method: 'POST', url: url(`/files/${fileId}/slice`) });
    expect(sliced.statusCode).toBe(202);
    expect(sliced.json()).toMatchObject({ file_id: fileId });

    const again = await fx.app.inject({ method: 'POST', url: url(`/files/${fileId}/slice`) });
    expect(again.statusCode).toBe(202);

    const tasks = await fx.app.inject({ method: 'GET', url: url('/tasks') });
    expect(tasks.json().total).toBeGreaterThan(0);

    const removed = await fx.app.inject({ method: 'DELETE', url: url(`/files/${fileId}`) });
    expect(removed.statusCode).toBe(204);
  });

  it('命中测试：参数校验与三种模式均走外部检索并返回统一结果', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ hits: [], total_chunks: 0, note: '未命中相关切片' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const uploaded = await upload(KB, '命中.txt', '货叉伸出超时故障排查手册。管理员密码重置流程。');
    const fileId = uploaded.json().id as string;
    fx.ctx.knowledge.store.patchFile(KB, fileId, { status: 'ready' });

    const empty = await fx.app.inject({ method: 'POST', url: url('/search'), payload: { query: ' ' } });
    expect(empty.statusCode).toBe(400);
    const badMode = await fx.app.inject({ method: 'POST', url: url('/search'), payload: { query: '货叉', mode: 'bogus' } });
    expect(badMode.statusCode).toBe(400);
    const badTopK = await fx.app.inject({ method: 'POST', url: url('/search'), payload: { query: '货叉', top_k: 'abc' } });
    expect(badTopK.statusCode).toBe(400);

    const thresholds = { summary_threshold: 0.6, text_threshold: 0.4 };
    for (const mode of ['keyword', 'vector', 'hybrid']) {
      const res = await fx.app.inject({
        method: 'POST',
        url: url('/search'),
        payload: { query: '货叉', mode, top_k: 30, ...thresholds },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ mode, query: '货叉', hits: [], note: '未命中相关切片' });
      expect(res.json().elapsed_ms).toBeGreaterThanOrEqual(0);
    }
    const lastSent = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(lastSent).toMatchObject({
      kb_name: KB,
      query: '货叉',
      mode: 'hybrid',
      top_k: 30,
      thresholds: { summary: 0.6, text: 0.4 },
    });
    const missingThresholds = await fx.app.inject({
      method: 'POST',
      url: url('/search'),
      payload: { query: '货叉', mode: 'vector', top_k: 5 },
    });
    expect(missingThresholds.statusCode).toBe(400);
    expect(missingThresholds.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('命中测试：外部检索服务失败 → 503 ADM_KB_VECTOR_SERVICE_UNAVAILABLE', async () => {
    await upload(KB, '失败.txt', '内容');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })));
    const res = await fx.app.inject({
      method: 'POST',
      url: url('/search'),
      payload: {
        query: '货叉',
        mode: 'vector',
        top_k: 5,
        summary_threshold: 0.5,
        text_threshold: 0.5,
      },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('ADM_KB_VECTOR_SERVICE_UNAVAILABLE');
  });
});
