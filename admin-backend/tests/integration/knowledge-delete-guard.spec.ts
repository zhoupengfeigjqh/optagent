/**
 * 集成测试：知识库删除引用保护（T033，US3）
 *
 * 被引用时 409 ADM_KB_IN_USE 且 message/details 均列出全部受影响数字人（多数字人升序）、
 * 知识库数据保留；无引用删除成功；不存在的库删除返回既有错误码。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';
import { soulDesign } from '../helpers/soul.js';

let fx: TestFixture;

const SOUL_MISSION = '第一行：你是一名助手。\n第二行：含标点，！？\n\n第四行结束。';

async function createAgent(name: string, kbs: string[]): Promise<void> {
  const res = await fx.app.inject({
    method: 'POST',
    url: '/api/admin/agents',
    payload: {
      name,
      soul: soulDesign(SOUL_MISSION, { intro: '第一行：你是一名助手。' }),
      mcp_services: [],
      skills: [],
      scenario: { scenario: '生产', data_prep_dirs: ['生产计划'] },
      knowledge_bases: kbs,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
}

beforeEach(async () => {
  fx = await createFixture();
  fx.ctx.knowledge.store.createKb({ name: '共享库' });
});

afterEach(async () => {
  await fx.cleanup();
});

describe('DELETE /api/admin/knowledge/:name —— 引用保护', () => {
  it('被引用 → 409 ADM_KB_IN_USE，details.agents 与 message 列出全部数字人（升序），库保留', async () => {
    await createAgent('助手乙', ['共享库']);
    await createAgent('助手甲', ['共享库']);

    const res = await fx.app.inject({
      method: 'DELETE',
      url: '/api/admin/knowledge/' + encodeURIComponent('共享库'),
    });
    expect(res.statusCode).toBe(409);
    const error = res.json().error;
    expect(error.code).toBe('ADM_KB_IN_USE');
    expect(error.details.agents).toEqual(['助手甲', '助手乙']);
    expect(error.message).toContain('助手甲');
    expect(error.message).toContain('助手乙');
    expect(fx.ctx.knowledge.store.findKb('共享库')).not.toBeNull();
  });

  it('无引用 → 204 删除成功', async () => {
    fx.ctx.knowledge.store.createKb({ name: '其他库' });
    await createAgent('无关助手', ['其他库']);

    const res = await fx.app.inject({
      method: 'DELETE',
      url: '/api/admin/knowledge/' + encodeURIComponent('共享库'),
    });
    expect(res.statusCode).toBe(204);
    expect(fx.ctx.knowledge.store.findKb('共享库')).toBeNull();
  });

  it('不存在的库 → 既有错误码，不误报 ADM_KB_IN_USE', async () => {
    const res = await fx.app.inject({
      method: 'DELETE',
      url: '/api/admin/knowledge/' + encodeURIComponent('不存在库'),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('ADM_KB_NOT_FOUND');
  });
});
