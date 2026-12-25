import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';
import { soulDesign } from '../helpers/soul.js';

const TOOL_FIXTURE = [
  {
    name: 'read_file',
    label: '读取文件',
    description_template: '如 "{示例路径}"',
    parameters: { type: 'object' },
    writable: false,
  },
  {
    name: 'write_file',
    label: '写入临时文件',
    description_template: '以 "{会话标识}_" 开头',
    parameters: { type: 'object' },
    writable: true,
  },
];

// 注：内置工具已改为默认全量具备（2026-12-16），各集成测试中的 `enabled_tools`
// 若仍作为请求字段出现会被忽略；断言与依赖该清单的场景已改为 MCP/SKILL/本体口径。

let fx: TestFixture;

const SOUL_MISSION = '第一行：你是一名助手。\n第二行：含标点，！？\n\n第四行结束。';

const validBody = {
  name: 'demo',
  soul: soulDesign(SOUL_MISSION, { intro: '第一行：你是一名助手。' }),
  mcp_services: ['ocr'],
  skills: [],
  scenario: { scenario: '生产', data_prep_dirs: ['生产计划', '算法规则'] },
};

function installOntology(scenario = '生产调度', ontologyDir = '原材料采购和库存'): void {
  fx.ctx.ontologies.install({
    scenario,
    ontology_dir: ontologyDir,
    content: `metadata:
  created_at: '2026-07-15 16:05:02'
  deployed_version: v1.0
  scenario_name: ${scenario}
  scenario_id: 1
  ontology_name: ${ontologyDir}
  ontology_id: 1
concepts: []
`,
    securities: 'securities: []\n',
  });
}

beforeEach(async () => {
  // MCP 服务改为平台内人工新建：`validBody` 里引用的 `ocr` 必须先存在
  fx = await createFixture({ mcpServices: { ocr: {} } });
  fx.runtime.tools = TOOL_FIXTURE;
});

afterEach(async () => {
  await fx.cleanup();
});

describe('POST /api/admin/agents', () => {
  it('新建成功：返回完整设计态与 revision', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: validBody,
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.name).toBe('demo');
    expect(body).not.toHaveProperty('enabled_tools');
    expect(body.mcp_services).toEqual(['ocr']);
    expect(body.abnormal).toBe(false);
    expect(typeof body.revision).toBe('number');
  });

  it('新建即生成对外编码，与注册服务同源同值（2026-11-27）', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: validBody,
    });
    expect(res.statusCode).toBe(201);
    const code = res.json().code as string;
    expect(code).toMatch(/^DH-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);

    const services = await fx.ctx.agentServices.list();
    expect(services.find((item) => item.platform_agent_name === 'demo')?.code).toBe(code);
  });

  it('客户端提交 code 一律忽略：编码由平台生成，不可写', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, code: 'DH-FAKE1' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().code).not.toBe('DH-FAKE1');
  });

  it('本体引用随设计态保存并原样回显（FR-058，2026-10-17）', async () => {
    installOntology();

    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, ontologies: ['生产调度/原材料采购和库存'] },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().ontologies).toEqual(['生产调度/原材料采购和库存']);
  });

  it('本体引用不在库内 → 400 ADM_AGENT_INVALID_REF', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, ontologies: ['不存在/本体'] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('ADM_AGENT_INVALID_REF');
  });

  it('名称冲突 → 409 ADM_AGENT_NAME_TAKEN', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: validBody,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ADM_AGENT_NAME_TAKEN');
  });

  it('非法名称（含 "/"）→ ADM_AGENT_NAME_TAKEN', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, name: 'a/b' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ADM_AGENT_NAME_TAKEN');
  });

  it('结构化 SOUL 的必填项为空 → 400 VALIDATION_FAILED（004）', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, soul: soulDesign('   ') },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('039：soul.intent_focus_mode 缺省保存为 non_llm 且响应恒含该键', async () => {
    const soul = { ...soulDesign('你是助手') } as Record<string, unknown>;
    delete soul.intent_focus_mode;
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, soul },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().soul.intent_focus_mode).toBe('non_llm');
  });

  it('039：soul.intent_focus_mode 非法值 → 400 VALIDATION_FAILED', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: {
        ...validBody,
        soul: { ...soulDesign('你是助手'), intent_focus_mode: 'LLM' },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('039：soul.intent_focus_mode=llm 保存并原样回显', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: {
        ...validBody,
        soul: soulDesign('你是助手', { intent_focus: true, intent_focus_mode: 'llm' }),
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().soul.intent_focus_mode).toBe('llm');
  });

  it('任务规划与下一步提示同开 → 400 VALIDATION_FAILED（互斥，2026-11-30）', async () => {
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: {
        ...validBody,
        soul: soulDesign(SOUL_MISSION, {
          intent_focus: true,
          task_planning: true,
          next_action_hints: true,
        }),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(res.json().error.message).toContain('互斥');
  });

  it('引用清单外的 MCP / SKILL → 400 ADM_AGENT_INVALID_REF', async () => {
    const cases = [
      { ...validBody, name: 'b', mcp_services: ['ghost'] },
      { ...validBody, name: 'c', skills: ['ghost'] },
    ];
    for (const payload of cases) {
      const res = await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('ADM_AGENT_INVALID_REF');
      expect(res.json().error.message).toContain('ghost');
    }
  });

  it('保存不再依赖运行环境：运行环境不可达时仍可保存（内置工具默认全量具备）', async () => {
    fx.runtime.unreachable = true;
    const res = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, name: 'offline-ok' },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe('GET /api/admin/agents/{name}', () => {
  it('原样回显：SOUL 的换行与标点、条目顺序均保持（FR-017）', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/demo' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.soul.mission).toBe(SOUL_MISSION);
    expect(body.scenario.data_prep_dirs).toEqual(['生产计划', '算法规则']);
  });

  it('不存在 → 404 ADM_AGENT_NOT_FOUND', async () => {
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('ADM_AGENT_NOT_FOUND');
  });
});

describe('GET /api/admin/agents', () => {
  it('卡片列表含名称、用途描述（取自角色简介）与异常态', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents?page=1' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.page_size).toBe(8);
    expect(body.items[0]).toMatchObject({
      name: 'demo',
      description: '第一行：你是一名助手。',
      abnormal: false,
    });
    expect(body.items[0].code).toMatch(/^DH-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);
  });

  it('非法 page → 400 VALIDATION_FAILED', async () => {
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents?page=0' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('异常卡片可辨识且不影响其余卡片（FR-006、FR-013）', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, name: 'demo2', mcp_services: [] },
    });
    // 删除被引用的 MCP 服务 → 仅引用它的数字人变异常
    await fx.app.inject({ method: 'DELETE', url: '/api/admin/mcp/services/ocr' });
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents?page=1' });
    const items = res.json().items as Array<{
      name: string;
      abnormal: boolean;
      abnormal_reason: string | null;
    }>;
    const demo = items.find((i) => i.name === 'demo')!;
    expect(demo.abnormal).toBe(true);
    expect(demo.abnormal_reason).toContain('ocr');
    expect(items.find((i) => i.name === 'demo2')!.abnormal).toBe(false);
  });
});

describe('PUT /api/admin/agents/{name}', () => {
  it('保存后原样回显，revision 递增', async () => {
    const created = (
      await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody })
    ).json();
    const nextMission = '改后的 SOUL\n含换行、标点：！？';
    const res = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: { ...validBody, soul: soulDesign(nextMission), revision: created.revision },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().soul.mission).toBe(nextMission);
    expect(res.json().revision).toBeGreaterThan(created.revision);
  });

  it('保存与改名都保留既有编码（编码创建后不可改，2026-11-27）', async () => {
    const created = (
      await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody })
    ).json();
    expect(created.code).toBeTruthy();

    const saved = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: { ...validBody, soul: soulDesign('新内容'), revision: created.revision },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().code).toBe(created.code);

    const renamed = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: { ...validBody, name: 'demo3', revision: saved.json().revision },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().name).toBe('demo3');
    expect(renamed.json().code).toBe(created.code);
  });

  it('缺 revision → 400 VALIDATION_FAILED', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    const res = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: validBody,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('版本冲突 → 409 ADM_CONFIG_REVISION_CONFLICT 且内容不变', async () => {
    const created = (
      await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody })
    ).json();
    const res = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: { ...validBody, soul: soulDesign('新内容'), revision: created.revision - 1 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ADM_CONFIG_REVISION_CONFLICT');
    const after = (await fx.app.inject({ method: 'GET', url: '/api/admin/agents/demo' })).json();
    expect(after.soul).toEqual(validBody.soul);
  });

  it('改名冲突 → ADM_AGENT_NAME_TAKEN', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    await fx.app.inject({
      method: 'POST',
      url: '/api/admin/agents',
      payload: { ...validBody, name: 'demo2' },
    });
    const current = (await fx.app.inject({ method: 'GET', url: '/api/admin/agents/demo' })).json();
    const res = await fx.app.inject({
      method: 'PUT',
      url: '/api/admin/agents/demo',
      payload: { ...validBody, name: 'demo2', revision: current.revision },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ADM_AGENT_NAME_TAKEN');
  });
});

describe('DELETE /api/admin/agents/{name}', () => {
  it('未被关联时删除成功（204）', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    const res = await fx.app.inject({ method: 'DELETE', url: '/api/admin/agents/demo' });
    expect(res.statusCode).toBe(204);
    expect((await fx.app.inject({ method: 'GET', url: '/api/admin/agents/demo' })).statusCode).toBe(404);
  });

  it('被用户关联时阻止删除 → 409 ADM_AGENT_IN_USE 并指明用户（FR-021）', async () => {
    await fx.app.inject({ method: 'POST', url: '/api/admin/agents', payload: validBody });
    await fx.ctx.users.create('admin', ['demo']);

    const res = await fx.app.inject({ method: 'DELETE', url: '/api/admin/agents/demo' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ADM_AGENT_IN_USE');
    expect(res.json().error.message).toContain('admin');
  });

  it('不存在 → 404 ADM_AGENT_NOT_FOUND', async () => {
    const res = await fx.app.inject({ method: 'DELETE', url: '/api/admin/agents/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('ADM_AGENT_NOT_FOUND');
  });
});

describe('GET /api/admin/agents/catalog（§5.6，2026-10-17）', () => {
  it('一次返回全量候选：9 个 MCP 服务全部下发（卡片列表一页仍只有 8 条）', async () => {
    for (let index = 2; index <= 9; index += 1) {
      fx.ctx.mcpConfigs.create({
        name: `svc-${index}`,
        transport: 'http',
        url: `http://127.0.0.1:1/svc-${index}/mcp`,
        allowed_tools: ['ocr_image'],
      });
    }

    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/catalog' });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.builtin_tools.map((tool: { name: string }) => tool.name)).toEqual([
      'read_file',
      'write_file',
    ]);
    expect(body.builtin_tools_error).toBeNull();
    expect(body.mcp_services).toHaveLength(9);
    expect(body.skills).toEqual([]);
    expect(body.ontologies).toEqual([]);

    const paged = await fx.app.inject({
      method: 'GET',
      url: '/api/admin/mcp/services?page=1',
    });
    expect(paged.json().items).toHaveLength(8);
    expect(paged.json().total).toBe(9);
  });

  it('本体候选随目录下发：身份 + metadata，不含两个文件的正文', async () => {
    installOntology();
    installOntology('生产调度', '工艺路线');

    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/catalog' });
    expect(res.statusCode).toBe(200);
    const items = res.json().ontologies as Array<Record<string, unknown>>;

    expect(items).toHaveLength(2);

    const metaOf = (item: Record<string, unknown>) => item.metadata as Record<string, unknown>;
    expect(
      items.map((item) => `${metaOf(item).scenario_name as string}/${metaOf(item).ontology_name as string}`),
    ).toEqual(expect.arrayContaining(['生产调度/原材料采购和库存', '生产调度/工艺路线']));

    const picked = items.find((item) => metaOf(item).ontology_name === '原材料采购和库存');
    expect(metaOf(picked!).scenario_name).toBe('生产调度');
    expect(picked).not.toHaveProperty('content');
    expect(picked).not.toHaveProperty('securities_content');
  });

  it('内置工具不可达 → 只清空工具并带回原因，MCP 候选照常返回', async () => {
    fx.runtime.unreachable = true;

    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/agents/catalog' });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.builtin_tools).toEqual([]);
    expect(body.builtin_tools_error).toContain('运行环境不可达');
    expect(body.mcp_services.map((service: { name: string }) => service.name)).toEqual(['ocr']);
  });
});
