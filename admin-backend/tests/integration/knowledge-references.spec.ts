/**
 * 集成测试：知识库引用查询与失效提示（T033，US3）
 *
 * 覆盖 references?target_type=knowledge 返回受影响「用户 × 数字人」对、
 * 非法 target_type 行为不变、KB 丢失后列表与设计页 abnormal_reason 含知识库失效原因。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';
import { soulDesign } from '../helpers/soul.js';

let fx: TestFixture;

const SOUL_MISSION = '第一行：你是一名助手。\n第二行：含标点，！？\n\n第四行结束。';
function body(name: string, knowledge_bases: string[] = []) {
  return {
    name,
    soul: soulDesign(SOUL_MISSION, { intro: '第一行：你是一名助手。' }),
    mcp_services: [],
    skills: [],
    scenario: { scenario: '生产', data_prep_dirs: ['生产计划'] },
    knowledge_bases,
  };
}

async function createAgent(name: string, kbs: string[] = []): Promise<void> {
  const res = await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: body(name, kbs) });
  expect(res.statusCode, res.body).toBe(201);
}

beforeEach(async () => {
  fx = await createFixture();
  fx.ctx.knowledge.store.createKb({ name: '甲库' });
  fx.ctx.knowledge.store.createKb({ name: '乙库' });
});

afterEach(async () => {
  await fx.cleanup();
});

describe('GET /api/admin/references?target_type=knowledge', () => {
  it('返回引用该库的全部「用户 × 数字人」对', async () => {
    await createAgent('助手甲', ['甲库']);
    await createAgent('助手乙', ['甲库', '乙库']);
    await fx.ctx.users.create('用户一', ['助手甲', '助手乙']);
    await fx.ctx.users.create('用户二', ['助手乙']);

    const res = await fx.app.inject({
      method: 'GET',
      url: '/api/admin/references?target_type=knowledge&target_name=' + encodeURIComponent('甲库'),
    });
    expect(res.statusCode).toBe(200);
    const affected = res.json().affected as Array<{ user_id: string; agent_name: string }>;
    expect(affected).toHaveLength(3);
    expect(affected).toEqual(
      expect.arrayContaining([
        { user_id: '用户一', agent_name: '助手甲' },
        { user_id: '用户一', agent_name: '助手乙' },
        { user_id: '用户二', agent_name: '助手乙' },
      ]),
    );
  });

  it('无引用返回空 affected；非法 target_type → 400 VALIDATION_FAILED', async () => {
    const empty = await fx.app.inject({
      method: 'GET',
      url: '/api/admin/references?target_type=knowledge&target_name=' + encodeURIComponent('乙库'),
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().affected).toEqual([]);

    const bad = await fx.app.inject({
      method: 'GET',
      url: '/api/admin/references?target_type=unknown&target_name=x',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION_FAILED');
  });
});

describe('知识库失效后的列表与设计页提示', () => {
  it('底层删除 KB 后，列表与设计页 abnormal_reason 含「知识库「X」已失效」', async () => {
    await createAgent('助手甲', ['甲库']);
    // 绕过删除保护模拟“库已丢失”的存量脏数据
    fx.ctx.knowledge.store.removeKb('甲库');

    const list = await fx.app.inject({ method: 'GET', url: '/api/admin/agents' });
    expect(list.statusCode).toBe(200);
    const item = (list.json().items as Array<{ name: string; abnormal: boolean; abnormal_reason: string | null }>).find(
      (row) => row.name === '助手甲',
    );
    expect(item?.abnormal).toBe(true);
    expect(item?.abnormal_reason).toContain('知识库「甲库」已失效');

    const view = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/' + encodeURIComponent('助手甲') });
    expect(view.statusCode).toBe(200);
    expect(view.json().abnormal_reason).toContain('知识库「甲库」已失效');
  });
});
