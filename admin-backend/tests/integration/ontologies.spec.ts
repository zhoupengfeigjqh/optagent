import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixture, snapshotTree, type TestFixture } from '../helpers/fixture.js';

const SCENARIO = '生产调度';
const ONTOLOGY = '原材料采购和库存';

const YAML = `metadata:
  created_at: '2026-07-15 16:05:02'
  deployed_version: v1.0
  scenario_name: ${SCENARIO}
  scenario_id: 1
  ontology_name: ${ONTOLOGY}
  ontology_id: 1
concepts: []
`;

/** 行为安全管控（2026-10-17 起为必需文件）：内容无关，够用来占位即可 */
const SECURITIES = 'securities: []\n';

/**
 * 生成与市场路径**完全一致**的 ontology.yaml。
 *
 * `metadata` 的两个名字就是本体身份（索引不再单独存目录名），入库时强校验，
 * 故以 ASCII 目录名做删除用例时正文也必须跟着改名。
 */
function yamlFor(scenario: string, ontologyDir: string): string {
  return YAML.replace(`scenario_name: ${SCENARIO}`, `scenario_name: ${scenario}`).replace(
    `ontology_name: ${ONTOLOGY}`,
    `ontology_name: ${ontologyDir}`,
  );
}

let fx: TestFixture;
let marketDir: string | null = null;

async function setup(withMarket = true): Promise<void> {
  if (withMarket) {
    marketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onto-market-'));
    writeMarket(ONTOLOGY, YAML);
    fx = await createFixture({ env: { ONTO_MARKET_DIR: marketDir } });
  } else {
    fx = await createFixture();
  }
}

function writeMarket(ontologyDir: string, content: string, scenario = SCENARIO): void {
  const dir = path.join(marketDir!, scenario, ontologyDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ontology.yaml'), content);
  // 两个文件都是本体快照的组成部分：缺 securities.yaml 的条目不可导入
  fs.writeFileSync(path.join(dir, 'securities.yaml'), SECURITIES);
}

/** 按 optonto 新布局写市场：meta.json 指向 versions/<版本>，正文与管控文件在版本目录内 */
function writeVersionedMarket(ontologyDir: string, version: string, content: string, scenario = SCENARIO): void {
  const base = path.join(marketDir!, scenario, ontologyDir);
  const dir = path.join(base, 'versions', version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(base, 'meta.json'), JSON.stringify({ active_version: version }));
  fs.writeFileSync(path.join(dir, 'ontology.yaml'), content);
  fs.writeFileSync(path.join(dir, 'securities.yaml'), SECURITIES);
}

function savedFile(): string {
  return path.join(fx.platformDataDir, 'onto_market', SCENARIO, ONTOLOGY, 'ontology.yaml');
}

function importOntology(scenario = SCENARIO, ontologyDir = ONTOLOGY) {
  return fx.app.inject({
    method: 'POST',
    url: '/api/admin/ontologies/onto-market/import',
    payload: { scenario, ontology_dir: ontologyDir },
  });
}

function updateOntology(scenario = SCENARIO, ontologyDir = ONTOLOGY) {
  return fx.app.inject({
    method: 'POST',
    url: '/api/admin/ontologies/onto-market/update',
    payload: { scenario, ontology_dir: ontologyDir },
  });
}

afterEach(async () => {
  await fx.cleanup();
  if (marketDir !== null) {
    fs.rmSync(marketDir, { recursive: true, force: true });
    marketDir = null;
  }
});

describe('GET /api/admin/ontologies（§10.1）', () => {
  it('空库 → total=0；导入后卡片字段齐备且**不下发正文**', async () => {
    await setup();
    const empty = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies' });
    expect(empty.json()).toMatchObject({ total: 0, page: 1, page_size: 8 });
    expect(empty.json().items).toEqual([]);

    await importOntology();
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies' });
    expect(res.statusCode).toBe(200);
    const item = res.json().items[0];
    expect(item).not.toHaveProperty('scenario');
    expect(item).not.toHaveProperty('ontology_dir');
    expect(item).not.toHaveProperty('name');
    expect(item).not.toHaveProperty('source');
    expect(item.metadata).toMatchObject({
      created_at: '2026-07-15 16:05:02',
      deployed_version: 'v1.0',
      scenario_name: SCENARIO,
      scenario_id: 1,
      ontology_name: ONTOLOGY,
      ontology_id: 1,
    });
    expect(item).not.toHaveProperty('content');
  });
});

describe('GET /api/admin/ontologies/{scenario_name}/{ontology_name}（§10.2）', () => {
  it('返回 ontology.yaml 全文、大小与指纹', async () => {
    await setup();
    await importOntology();

    const res = await fx.app.inject({
      method: 'GET',
      url: `/api/admin/ontologies/${encodeURIComponent(SCENARIO)}/${encodeURIComponent(ONTOLOGY)}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().content).toBe(YAML);
    expect(res.json().size).toBe(Buffer.byteLength(YAML, 'utf8'));
    expect(res.json().ontology_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('本体不存在 → 404 ADM_ONTOLOGY_NOT_FOUND（路径只给一段则无此路由）', async () => {
    await setup();
    const ghost = await fx.app.inject({
      method: 'GET',
      url: `/api/admin/ontologies/${encodeURIComponent(SCENARIO)}/ghost`,
    });
    expect(ghost.statusCode).toBe(404);
    expect(ghost.json().error.code).toBe('ADM_ONTOLOGY_NOT_FOUND');

    const oneSegment = await fx.app.inject({
      method: 'GET',
      url: `/api/admin/ontologies/${encodeURIComponent(ONTOLOGY)}`,
    });
    expect(oneSegment.statusCode).toBe(404);
  });
});

describe('DELETE /api/admin/ontologies/{scenario_name}/{ontology_name}（§10.3）', () => {
  /** ASCII 名（场景 + 本体名）——删除的落地断言用它们，避开 Windows 宿主的非 ASCII 路径限制 */
  const ASCII = { scenario: 'demo-scenario', ontology_dir: 'demo-ontology' };

  it('删除 204：磁盘目录清除、记录消失、再读 404、再删 404', async () => {
    await setup();
    writeMarket(ASCII.ontology_dir, yamlFor(ASCII.scenario, ASCII.ontology_dir), ASCII.scenario);
    await fx.app.inject({
      method: 'POST',
      url: '/api/admin/ontologies/onto-market/import',
      payload: ASCII,
    });
    const dir = path.join(fx.platformDataDir, 'onto_market', ASCII.scenario, ASCII.ontology_dir);
    expect(fs.existsSync(dir)).toBe(true);

    const res = await fx.app.inject({
      method: 'DELETE',
      url: `/api/admin/ontologies/${ASCII.scenario}/${ASCII.ontology_dir}`,
    });
    expect(res.statusCode).toBe(204);
    expect(fs.existsSync(dir)).toBe(false);

    const detail = await fx.app.inject({
      method: 'GET',
      url: `/api/admin/ontologies/${ASCII.scenario}/${ASCII.ontology_dir}`,
    });
    expect(detail.statusCode).toBe(404);

    const again = await fx.app.inject({
      method: 'DELETE',
      url: `/api/admin/ontologies/${ASCII.scenario}/${ASCII.ontology_dir}`,
    });
    expect(again.statusCode).toBe(404);

    const oneSegment = await fx.app.inject({
      method: 'DELETE',
      url: `/api/admin/ontologies/${ASCII.ontology_dir}`,
    });
    expect(oneSegment.statusCode).toBe(404);
  });

  it('中文名本体删除：204，记录与磁盘目录都消失', async () => {
    await setup();
    await importOntology();
    expect(fs.existsSync(savedFile())).toBe(true);

    const res = await fx.app.inject({
      method: 'DELETE',
      url: `/api/admin/ontologies/${encodeURIComponent(SCENARIO)}/${encodeURIComponent(ONTOLOGY)}`,
    });
    expect(res.statusCode).toBe(204);

    const detail = await fx.app.inject({
      method: 'GET',
      url: `/api/admin/ontologies/${encodeURIComponent(SCENARIO)}/${encodeURIComponent(ONTOLOGY)}`,
    });
    expect(detail.statusCode).toBe(404);
    expect(fs.existsSync(savedFile())).toBe(false);
  });
});

describe('GET /api/admin/ontologies/onto-market（§10.4）', () => {
  it('未配置 ONTO_MARKET_DIR → configured=false（不报错）', async () => {
    await setup(false);
    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies/onto-market' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ configured: false, items: [] });
    expect(res.json().reason).toContain('ONTO_MARKET_DIR');
  });

  it('状态流转：new → 导入后 unchanged → 市场文件改动后 changed', async () => {
    await setup();
    const before = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies/onto-market' });
    expect(before.json().items[0]).toMatchObject({ scenario: SCENARIO, status: 'new' });

    await importOntology();
    const after = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies/onto-market' });
    expect(after.json().items[0].status).toBe('unchanged');

    writeMarket(ONTOLOGY, YAML.replace('v1.0', 'v1.1'));
    const changed = await fx.app.inject({
      method: 'GET',
      url: '/api/admin/ontologies/onto-market',
    });
    expect(changed.json().items[0].status).toBe('changed');
  });

  it('缺 ontology.yaml 的二级目录 → invalid（单条失效不影响整体）', async () => {
    await setup();
    fs.mkdirSync(path.join(marketDir!, SCENARIO, '无正文'), { recursive: true });

    const res = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies/onto-market' });
    const broken = res.json().items.find((item: { ontology_dir: string }) => item.ontology_dir === '无正文');
    expect(broken.status).toBe('invalid');
    expect(broken.invalid_reason).toContain('ontology.yaml');
  });
});

describe('POST /api/admin/ontologies/onto-market/import（§10.5）', () => {
  it('导入 201：落盘 onto_market/{场景}/{本体}/ontology.yaml，内容与市场一致', async () => {
    await setup();
    const res = await importOntology();

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ overwritten: false });
    expect(res.json().metadata.scenario_name).toBe(SCENARIO);
    expect(res.json().metadata.ontology_name).toBe(ONTOLOGY);
    expect(res.json()).not.toHaveProperty('scenario');
    expect(res.json()).not.toHaveProperty('ontology_dir');
    expect(fs.readFileSync(savedFile(), 'utf8')).toBe(YAML);
  });

  it('重复导入 → 409 ADM_ONTOLOGY_EXISTS；缺参数 → 400', async () => {
    await setup();
    await importOntology();

    const again = await importOntology();
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('ADM_ONTOLOGY_EXISTS');

    const missing = await fx.app.inject({
      method: 'POST',
      url: '/api/admin/ontologies/onto-market/import',
      payload: { scenario: SCENARIO },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('导入**不触碰**本体市场：整棵市场树逐字节不变（对市场只读）', async () => {
    await setup();
    const beforeMarket = snapshotTree(marketDir!);

    await importOntology();
    await updateOntology();

    expect(snapshotTree(marketDir!)).toEqual(beforeMarket);
  });
});

describe('POST /api/admin/ontologies/onto-market/update（§10.6）', () => {
  it('更新 200：overwritten=true、installed_at 保留、正文换为市场新版本', async () => {
    await setup();
    const imported = (await importOntology()).json();

    writeMarket(ONTOLOGY, YAML.replace('v1.0', 'v2.0'));
    const res = await updateOntology();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ overwritten: true, installed_at: imported.installed_at });
    expect(fs.readFileSync(savedFile(), 'utf8')).toContain('v2.0');
  });

  it('库内不存在 → 400 VALIDATION_FAILED（提示先导入）', async () => {
    await setup();
    const res = await updateOntology();

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });
});

describe('只读保证（FR-059）', () => {
  it('平台不提供任何编辑本体的端点：PUT/PATCH → 404；库内文件内容不因读取而变', async () => {
    await setup();
    await importOntology();
    const before = fs.readFileSync(savedFile(), 'utf8');

    for (const method of ['PUT', 'PATCH'] as const) {
      const res = await fx.app.inject({
        method,
        url: `/api/admin/ontologies/${encodeURIComponent(ONTOLOGY)}`,
        query: { scenario_name: SCENARIO },
        payload: { content: 'metadata: {}' },
      });
      expect(res.statusCode).toBe(404);
    }
    expect(fs.readFileSync(savedFile(), 'utf8')).toBe(before);
  });
});

describe('optonto 版本化市场布局（§10.4–10.5）', () => {
  it('active_version 指向 versions/<版本>：市场列表可识别，导入读版本正文并落平台扁平结构', async () => {
    await setup();
    const versionedYaml = YAML.replace('deployed_version: v1.0', 'deployed_version: v1.1');
    writeVersionedMarket(ONTOLOGY, 'v1.1', versionedYaml);

    const listing = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies/onto-market' });
    expect(listing.statusCode).toBe(200);
    expect(listing.json().items[0]).toMatchObject({ scenario: SCENARIO, ontology_dir: ONTOLOGY, status: 'new' });

    const imported = await importOntology();
    expect(imported.statusCode).toBe(201);
    expect(fs.readFileSync(savedFile(), 'utf8')).toBe(versionedYaml);
  });

  it('生效版本为 null → 该条 invalid，导入被拒且不落盘', async () => {
    await setup();
    fs.writeFileSync(
      path.join(marketDir!, SCENARIO, ONTOLOGY, 'meta.json'),
      JSON.stringify({ active_version: null }),
    );

    const listing = await fx.app.inject({ method: 'GET', url: '/api/admin/ontologies/onto-market' });
    expect(listing.json().items[0].status).toBe('invalid');
    expect(listing.json().items[0].invalid_reason).toContain('生效版本');

    const imported = await importOntology();
    expect(imported.statusCode).toBe(400);
    expect(imported.json().error.code).toBe('VALIDATION_FAILED');
    expect(fs.existsSync(savedFile())).toBe(false);
  });
});

/* 安全管控（securities.yaml）的用例已迁至同目录 `ontologies-securities.spec.ts` */
