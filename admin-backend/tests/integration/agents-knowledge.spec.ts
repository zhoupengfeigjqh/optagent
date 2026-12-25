/**
 * 集成测试：数字人设计态知识库挂载（T008，US1）
 *
 * 覆盖 catalog 全量候选（>8 不截断、含统计字段）、保存/回显/更新、默认值、
 * 非法参数 400（>20、非法 top_k/mode、重复/空项）、未知知识库 400 ADM_AGENT_INVALID_REF。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';
import { soulDesign } from '../helpers/soul.js';

let fx: TestFixture;

const SOUL_MISSION = '第一行：你是一名助手。\n第二行：含标点，！？\n\n第四行结束。';
const baseBody = {
  name: 'demo',
  soul: soulDesign(SOUL_MISSION, { intro: '第一行：你是一名助手。' }),
  mcp_services: [],
  skills: [],
  scenario: { scenario: '生产', data_prep_dirs: ['生产计划', '算法规则'] },
};

function createKb(name: string): void {
  fx.ctx.knowledge.store.createKb({ name });
}

beforeEach(async () => {
  fx = await createFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

describe('GET /api/admin/agents/catalog —— 全量知识库候选', () => {
  it('超过 8 个知识库全部返回且不截断，含统计字段', async () => {
    for (let i = 1; i <= 9; i += 1) createKb(`知识库${i}`);
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/catalog' });
    expect(res.statusCode).toBe(200);
    const bases = res.json().knowledge_bases as Array<{ name: string; file_count: number }>;
    expect(bases).toHaveLength(9);
    expect(bases.map((item) => item.name)).toContain('知识库9');
    expect(bases[0]).toHaveProperty('file_count');
    expect(bases[0]).toHaveProperty('chunk_count');
  });
});

describe('POST /api/admin/agents —— 保存与回显', () => {
  it('挂载知识库并配置检索方式与阈值后 201，原样回显', async () => {
    createKb('产品手册 A');
    createKb('规章制度');
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: {
        ...baseBody,
        knowledge_bases: ['产品手册 A', '规章制度'],
        knowledge_search: { mode: 'hybrid', top_k: 8, summary_threshold: 0.6, text_threshold: 0.4 },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().knowledge_bases).toEqual(['产品手册 A', '规章制度']);
    expect(res.json().knowledge_search).toEqual({
      mode: 'hybrid',
      top_k: 8,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    });
  });

  it('不提交新字段：回显默认值 [] 与 vector/5/0.5/0.5', async () => {
    const res = await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: baseBody });
    expect(res.statusCode).toBe(201);
    expect(res.json().knowledge_bases).toEqual([]);
    expect(res.json().knowledge_search).toEqual({
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    });
  });

  it('GET 回显与保存一致；PUT 更新带出（revision 乐观锁）', async () => {
    createKb('手册');
    const created = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: {
        ...baseBody,
        knowledge_bases: ['手册'],
        knowledge_search: { mode: 'keyword', top_k: 3, summary_threshold: 0.2, text_threshold: 0.8 },
      },
    });
    expect(created.statusCode).toBe(201);

    const got = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/demo' });
    expect(got.json().knowledge_bases).toEqual(['手册']);
    expect(got.json().knowledge_search).toEqual({
      mode: 'keyword',
      top_k: 3,
      summary_threshold: 0.2,
      text_threshold: 0.8,
    });

    const updated = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: {
        ...baseBody,
        revision: created.json().revision,
        knowledge_bases: [],
        knowledge_search: { mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().knowledge_bases).toEqual([]);
    expect(updated.json().knowledge_search).toEqual({
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    });
  });
});

describe('POST /api/admin/agents —— 非法参数拒绝', () => {
  it('未知知识库 → 400 ADM_AGENT_INVALID_REF', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...baseBody, knowledge_bases: ['不存在的库'] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('ADM_AGENT_INVALID_REF');
  });

  it('挂载超过 20 个 → 400 VALIDATION_FAILED', async () => {
    const names = Array.from({ length: 21 }, (_, i) => `库${i}`);
    names.forEach(createKb);
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...baseBody, knowledge_bases: names },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('重复/空项、非法 mode、top_k/阈值越界 → 400 VALIDATION_FAILED', async () => {
    createKb('手册');
    const cases: Array<Record<string, unknown>> = [
      { knowledge_bases: ['手册', '手册'] },
      { knowledge_bases: ['手册', '  '] },
      { knowledge_search: { mode: 'bm25', top_k: 5 } },
      { knowledge_search: { mode: 'vector', top_k: 0 } },
      { knowledge_search: { mode: 'vector', top_k: 31 } },
      { knowledge_search: { mode: 'vector', top_k: 1.5 } },
      { knowledge_search: { mode: 'vector', top_k: 5, summary_threshold: -0.1, text_threshold: 0.5 } },
      { knowledge_search: { mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 1.5 } },
      { knowledge_search: { mode: 'vector', top_k: 5, summary_threshold: '0.5', text_threshold: 0.5 } },
    ];
    for (const overrides of cases) {
      const res = await fx.app.inject({
        method: 'POST',
        url: '/api/admin/agents',
        payload: { ...baseBody, ...overrides },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('含中文与内部空格的合法名称通过', async () => {
    createKb('生产 作业 指导书');
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...baseBody, knowledge_bases: ['生产 作业 指导书'] },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().knowledge_bases).toEqual(['生产 作业 指导书']);
  });
});
