import { describe, expect, it } from 'vitest';
import { buildFocusLayers, domainKeyOf, mergeClarified } from '../../src/domain/intent-focus/layers.js';
import type { FocusLayersInput } from '../../src/domain/intent-focus/layers.js';
import { buildOntologyIndexView } from '../../src/domain/intent-focus/ontology-index.js';
import type { ClarificationCandidateInput } from '../../src/domain/intent-focus/clarification.js';
import type {
  CapabilityDecision,
  ConceptQueryDecision,
  FunctionDecision,
  OntologyDefinition,
  SkillDecision,
} from '../../src/domain/intent-focus/types.js';

const ONTOLOGY: OntologyDefinition = {
  filePath: 'ontology.yaml',
  ontologyId: 'ont-1',
  ontologyName: '原材料采购和库存',
  scenarioId: '2',
  scenarioName: '生产调度',
  behaviors: [
    {
      name: 'CreatePurchaseRecord',
      title: '创建原材料采购单',
      description: '',
      opType: 'command',
      concept: 'PurchaseRecord',
    },
    {
      name: 'QueryPurchaseRecords',
      title: '查询原材料采购单信息',
      description: '',
      opType: 'query',
      concept: 'PurchaseRecord',
    },
    { name: 'LegacyBehavior', title: '旧行为', description: '', opType: null, concept: null },
  ],
  functions: [
    { name: 'SumQty', title: '统计数量', description: '', relatedConcepts: ['PurchaseRecord'] },
  ],
  concepts: [
    { name: 'RawMaterial', title: '原材料' },
    { name: 'PurchaseRecord', title: '原材料采购记录' },
  ],
  relations: [],
};

function skill(
  name: string,
  options: {
    isOntology?: boolean;
    ontologyId?: string | null;
    ontologyName?: string | null;
    score: number | null;
  } = { score: null },
): SkillDecision {
  const isOntology = options.isOntology ?? true;
  const ontologyId =
    options.ontologyId === undefined ? (isOntology ? 'ont-1' : null) : options.ontologyId;
  return {
    header: {
      name,
      description: `${name} 的说明`,
      dirName: name,
      metadata: {
        ontologyId,
        ontologyName: options.ontologyName ?? null,
        scenarioId: null,
        scenarioName: null,
      },
    },
    isOntology,
    ontologyId,
    score: options.score,
    selected: true,
    reason: null,
  };
}

function behavior(
  name: string,
  title: string,
  concept: string | null = null,
  score = 0.8,
): CapabilityDecision {
  return {
    name,
    title,
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    concept,
    score,
    index: 0,
  };
}

function fnDecision(
  name: string,
  title: string,
  relatedConcepts: string[] = [],
  score = 0.85,
): FunctionDecision {
  return {
    name,
    title,
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    score,
    relatedConcepts,
    index: 0,
  };
}

function queryDecision(name: string, title: string, concept: string): ConceptQueryDecision {
  return {
    name,
    title,
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    concept,
    index: 0,
  };
}

function input(overrides: Partial<FocusLayersInput> = {}): FocusLayersInput {
  return {
    skills: [],
    behaviors: [],
    functions: [],
    conceptQueries: [],
    ontologies: [ONTOLOGY],
    ...overrides,
  };
}
describe('buildFocusLayers · 领域归集', () => {
  it('本体技能带 ontologyId 与本体名（本体定义优先于技能头部）', () => {
    const layers = buildFocusLayers(
      input({ skills: [skill('raw-material-inventory', { score: 0.9 })] }),
    );
    expect(layers.domains).toHaveLength(1);
    expect(layers.domains[0]).toMatchObject({
      skillName: 'raw-material-inventory',
      isOntology: true,
      ontologyId: 'ont-1',
      ontologyName: '原材料采购和库存',
      score: 0.9,
    });
  });

  it('非本体技能：ontologyId 恒为 null，ontologyName 也取不到', () => {
    const layers = buildFocusLayers(
      input({ skills: [skill('通用写作', { isOntology: false, score: 0.8 })] }),
    );
    expect(layers.domains[0]).toMatchObject({
      skillName: '通用写作',
      isOntology: false,
      ontologyId: null,
      ontologyName: null,
    });
  });

  it('按分数降序排列', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('a', { score: 0.5 }), skill('b', { score: 0.9 }), skill('c', { score: 0.7 })],
      }),
    );
    expect(layers.domains.map((domain) => domain.skillName)).toEqual(['b', 'c', 'a']);
  });

  it('分数为 null 的领域排在末尾', () => {
    const layers = buildFocusLayers(
      input({ skills: [skill('no-score', { score: null }), skill('with-score', { score: 0.2 })] }),
    );
    expect(layers.domains.map((domain) => domain.skillName)).toEqual(['with-score', 'no-score']);
  });

  it('同分保持判分原序', () => {
    const layers = buildFocusLayers(
      input({
        skills: [
          skill('first', { score: 0.7 }),
          skill('second', { score: 0.7 }),
          skill('third', { score: 0.7 }),
        ],
      }),
    );
    expect(layers.domains.map((domain) => domain.skillName)).toEqual(['first', 'second', 'third']);
  });

  it('domainKey：本体技能取本体标识，非本体技能取技能名', () => {
    const layers = buildFocusLayers(
      input({
        skills: [
          skill('ont-skill', { ontologyId: 'ont-1', score: 0.9 }),
          skill('plain-skill', { isOntology: false, score: 0.8 }),
        ],
      }),
    );
    expect(domainKeyOf(layers.domains[0]!)).toBe('ont-1');
    expect(domainKeyOf(layers.domains[1]!)).toBe('plain-skill');
  });

  it('领域顺序即展示序：order 是排序前的原序', () => {
    const layers = buildFocusLayers(
      input({ skills: [skill('a', { score: 0.5 }), skill('b', { score: 0.9 })] }),
    );
    expect(layers.domains.map((domain) => [domain.skillName, domain.order])).toEqual([
      ['b', 1],
      ['a', 0],
    ]);
  });
});
describe('buildFocusLayers · 对象层', () => {
  it('两个行为各带一个对象时对象集合为 2', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [
          behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord'),
          behavior('QueryRawMaterials', '查询原材料基本信息', 'RawMaterial'),
        ],
      }),
    );
    expect(layers.objects.map((object) => object.name)).toEqual(['PurchaseRecord', 'RawMaterial']);
  });

  it('同一概念被两个行为命中时对象只出现一次，行为各自保留', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [
          behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord'),
          behavior('QueryPurchaseRecords', '查询原材料采购单信息', 'PurchaseRecord'),
        ],
      }),
    );
    expect(layers.objects).toHaveLength(1);
    expect(layers.capabilities.filter((entry) => entry.kind === 'behavior')).toHaveLength(2);
  });

  it('行为无关联概念时不生成对象条目，但功能条目仍存在', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [behavior('LegacyBehavior', '旧行为', null)],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord'])],
      }),
    );
    const legacy = layers.capabilities.find((entry) => entry.name === 'LegacyBehavior');
    expect(legacy?.objectNames).toEqual([]);
    expect(layers.capabilities.some((entry) => entry.name === 'SumQty')).toBe(true);
  });

  it('opType 三态：command / query / 本体未声明按只读', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [
          behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord'),
          behavior('QueryPurchaseRecords', '查询原材料采购单信息', 'PurchaseRecord'),
          behavior('LegacyBehavior', '旧行为', null),
        ],
      }),
    );
    const opTypeOf = (name: string) =>
      layers.capabilities.find((entry) => entry.name === name)?.opType;
    expect(opTypeOf('CreatePurchaseRecord')).toBe('command');
    expect(opTypeOf('QueryPurchaseRecords')).toBe('query');
    expect(opTypeOf('LegacyBehavior')).toBe('query');
  });

  it('对象人读名取本体 concepts 标题；本体没写标题时以 name 兜底', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord')],
        ontologies: [{ ...ONTOLOGY, concepts: [{ name: 'PurchaseRecord', title: '' }] }],
      }),
    );
    expect(layers.objects[0]).toMatchObject({ name: 'PurchaseRecord', title: 'PurchaseRecord' });
  });
});
describe('buildFocusLayers · 功能层', () => {
  it('入选函数写入 FocusCapability，objectNames 为其全部关联概念', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord', 'RawMaterial'])],
      }),
    );
    const fn = layers.capabilities.find((entry) => entry.kind === 'function');
    expect(fn).toMatchObject({
      name: 'SumQty',
      title: '统计数量',
      kind: 'function',
      opType: null,
      ontologyId: 'ont-1',
      domainKey: 'ont-1',
      objectNames: ['PurchaseRecord', 'RawMaterial'],
      origin: 'judged',
    });
  });

  it('一个函数关联多个对象时对象各产生一条，功能本身只登记一次', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord', 'RawMaterial'])],
      }),
    );
    expect(layers.capabilities.filter((entry) => entry.kind === 'function')).toHaveLength(1);
    expect(layers.objects.map((object) => object.name)).toEqual(['PurchaseRecord', 'RawMaterial']);
  });

  it('函数过阈值而行为未过时函数仍入选', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord'])],
      }),
    );
    expect(layers.capabilities.filter((entry) => entry.kind === 'behavior')).toHaveLength(0);
    expect(layers.capabilities.filter((entry) => entry.kind === 'function')).toHaveLength(1);
  });

  it('取数行为记为 source=concept_query 且分数缺省为 null', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        conceptQueries: [
          queryDecision('QueryPurchaseRecords', '查询原材料采购单信息', 'PurchaseRecord'),
        ],
      }),
    );
    expect(layers.capabilities[0]).toMatchObject({
      name: 'QueryPurchaseRecords',
      origin: 'rule',
      score: null,
      objectNames: ['PurchaseRecord'],
    });
  });

  it('功能排序：类别 → 分数降序 → 判分原序', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [
          behavior('B1', '行为一', null, 0.6),
          behavior('B2', '行为二', null, 0.9),
        ],
        functions: [fnDecision('F1', '函数一', [], 0.7)],
      }),
    );
    expect(layers.capabilities.map((entry) => entry.name)).toEqual(['B2', 'B1', 'F1']);
  });
});

describe('buildFocusLayers · 三层不变量（data-model §1.5）', () => {
  const layers = buildFocusLayers(
    input({
      skills: [skill('onto', { score: 0.9 })],
      behaviors: [behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord')],
      functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord'])],
      conceptQueries: [
        queryDecision('QueryRawMaterials', '查询原材料基本信息', 'RawMaterial'),
      ],
    }),
  );
  const domainKeys = new Set(layers.domains.map((domain) => domainKeyOf(domain)));

  it('不变量 1：每个对象的 domainKey 命中某个领域的键', () => {
    for (const object of layers.objects) {
      expect(domainKeys.has(object.domainKey)).toBe(true);
    }
  });

  it('不变量 2：每个功能的 domainKey 命中某个领域的键', () => {
    for (const capability of layers.capabilities) {
      expect(domainKeys.has(capability.domainKey)).toBe(true);
    }
  });

  it('不变量 3：功能关联的对象名命中同本体下的某个对象', () => {
    for (const capability of layers.capabilities) {
      for (const name of capability.objectNames) {
        const hit = layers.objects.some(
          (object) => object.name === name && object.ontologyId === capability.ontologyId,
        );
        expect(hit).toBe(true);
      }
    }
  });

  it('不变量 4：同 (本体, 名称, 类别) 只登记一条', () => {
    const keys = layers.capabilities.map((entry) => `${entry.ontologyId}\u0000${entry.name}\u0000${entry.kind}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('不变量 5：行为至多 1 个对象，函数可多个', () => {
    for (const capability of layers.capabilities) {
      if (capability.kind === 'behavior') expect(capability.objectNames.length).toBeLessThanOrEqual(1);
    }
  });
});
describe('三层只含直接命中（FR-033）', () => {
  it('下游发散的行为 / 概念 / 图路径不进入 layers', () => {
    const result = buildFocusLayers({
      skills: [skill('onto-skill', { score: 0.9 })],
      behaviors: [
        {
          name: 'CreatePurchaseRecord',
          title: '创建原材料采购单',
          ontologyId: 'ont-1',
          ontologyName: '原材料采购和库存',
          concept: 'PurchaseRecord',
          score: 0.9,
          index: 0,
        },
      ],
      functions: [],
      conceptQueries: [],
      ontologies: [ONTOLOGY],
    });

    // 三层只有「直接命中」：来源全是 auto，来源为 direct/upstream/downstream 的发散条目不在其中
    expect(result.capabilities.map((entry) => entry.origin)).toEqual(['judged']);
    expect(result.objects.map((object) => object.name)).toEqual(['PurchaseRecord']);
    // 图路径是独立段，不占三层的位置
    expect(Object.keys(result).sort()).toEqual(['capabilities', 'domains', 'objects']);
  });

  it('取数行为（概念查询召回）单独标记来源，不与直接命中混淆', () => {
    const result = buildFocusLayers({
      skills: [skill('onto-skill', { score: 0.9 })],
      behaviors: [],
      functions: [],
      conceptQueries: [
        {
          name: 'QueryRawMaterials',
          title: '查询原材料基本信息',
          ontologyId: 'ont-1',
          ontologyName: '原材料采购和库存',
          concept: 'RawMaterial',
          index: 0,
        },
      ],
      ontologies: [ONTOLOGY],
    });

    expect(result.capabilities.map((entry) => entry.origin)).toEqual(['rule']);
    expect(result.objects.map((object) => object.name)).toEqual(['RawMaterial']);
  });
});

describe('mergeClarified · 澄清选中并入三层', () => {
  const layers = buildFocusLayers(input({ skills: [skill('onto-skill', { score: 0.9 })] }));
  const view = buildOntologyIndexView([ONTOLOGY]);

  function candidate(
    overrides: Partial<ClarificationCandidateInput> = {},
  ): ClarificationCandidateInput {
    return {
      name: 'CreatePurchaseRecord',
      title: '创建原材料采购单',
      kind: 'behavior',
      ontologyId: 'ont-1',
      ontologyName: '原材料采购和库存',
      score: 0.4,
      objectNames: ['PurchaseRecord'],
      opType: 'command',
      ...overrides,
    };
  }

  it('选中项绕过阈值并入，来源标 clarified 并补全关联对象', () => {
    const merged = mergeClarified(
      layers,
      ['b:ont-1::CreatePurchaseRecord'],
      [candidate()],
      view,
      [ONTOLOGY],
    );

    expect(merged.capabilities).toHaveLength(1);
    expect(merged.capabilities[0]).toMatchObject({
      name: 'CreatePurchaseRecord',
      origin: 'user',
      score: 0.4,
      opType: 'command',
      objectNames: ['PurchaseRecord'],
    });
    expect(merged.objects).toEqual([
      {
        name: 'PurchaseRecord',
        title: '原材料采购记录',
        ontologyId: 'ont-1',
        domainKey: 'ont-1',
      },
    ]);
  });

  it('两条勾选共享同一对象：对象只补一次', () => {
    const merged = mergeClarified(
      layers,
      ['b:ont-1::CreatePurchaseRecord', 'b:ont-1::QueryPurchaseRecords'],
      [candidate(), candidate({ name: 'QueryPurchaseRecords', opType: 'query', score: 0.3 })],
      view,
      [ONTOLOGY],
    );

    expect(merged.capabilities).toHaveLength(2);
    expect(merged.objects.map((object) => object.name)).toEqual(['PurchaseRecord']);
  });

  it('本体未写标题的对象以概念名兜底', () => {
    const merged = mergeClarified(
      layers,
      ['b:ont-1::CreatePurchaseRecord'],
      [candidate({ objectNames: ['UnknownConcept'] })],
      view,
      [ONTOLOGY],
    );

    expect(merged.objects[0]).toMatchObject({ name: 'UnknownConcept', title: 'UnknownConcept' });
  });

  it('未知 id 与跨本体候选一律跳过（不产生孤立条目）', () => {
    const unknownId = mergeClarified(layers, ['b:ont-1::Nope'], [candidate()], view, [ONTOLOGY]);
    expect(unknownId.capabilities).toEqual([]);
    expect(unknownId.objects).toEqual([]);

    const plainLayers = buildFocusLayers(
      input({ skills: [skill('plain-skill', { isOntology: false, score: 0.9 })] }),
    );
    const foreignOntology = mergeClarified(
      plainLayers,
      ['b:ont-1::CreatePurchaseRecord'],
      [candidate()],
      view,
      [ONTOLOGY],
    );
    expect(foreignOntology.capabilities).toEqual([]);
    expect(foreignOntology.objects).toEqual([]);
  });

  it('无关联对象的勾选项只并入能力条目', () => {
    const merged = mergeClarified(
      layers,
      ['f:ont-1::SumQty'],
      [candidate({ name: 'SumQty', kind: 'function', opType: null, objectNames: [] })],
      view,
      [ONTOLOGY],
    );

    expect(merged.objects).toEqual([]);
    expect(merged.capabilities[0]).toMatchObject({ kind: 'function', opType: null });
  });

  /**
   * FR-022：选中的函数与判定命中的函数同等待遇——补出关联对象的取数行为。
   */
  it('选中函数补出其关联对象的取数行为', () => {
    const merged = mergeClarified(
      layers,
      ['f:ont-1::SumQty'],
      [candidate({ name: 'SumQty', title: '统计数量', kind: 'function', opType: null, score: 0.35 })],
      view,
      [ONTOLOGY],
    );

    expect(merged.capabilities.map((entry) => [entry.name, entry.origin])).toEqual([
      ['SumQty', 'user'],
      ['QueryPurchaseRecords', 'rule'],
    ]);
    expect(merged.capabilities[1]).toMatchObject({
      kind: 'behavior',
      opType: 'query',
      score: null,
      objectNames: ['PurchaseRecord'],
    });
  });

  it('勾选项的关联对象重复时只登记一次', () => {
    const merged = mergeClarified(
      layers,
      ['b:ont-1::CreatePurchaseRecord'],
      [candidate({ objectNames: ['PurchaseRecord', 'PurchaseRecord'] })],
      view,
      [ONTOLOGY],
    );

    expect(merged.objects.map((object) => object.name)).toEqual(['PurchaseRecord']);
    expect(merged.capabilities[0]?.objectNames).toEqual(['PurchaseRecord']);
  });

  it('三层里已有的函数条目不影响行为的去重集合', () => {
    const withFunction = buildFocusLayers(
      input({
        skills: [skill('onto-skill', { score: 0.9 })],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord'], 0.7)],
      }),
    );
    const merged = mergeClarified(
      withFunction,
      ['b:ont-1::CreatePurchaseRecord'],
      [candidate()],
      view,
      [ONTOLOGY],
    );

    expect(merged.capabilities.map((entry) => entry.name)).toEqual(['CreatePurchaseRecord']);
  });

  it('勾选项未写标题时以标识名兜底', () => {
    const merged = mergeClarified(
      layers,
      ['b:ont-1::CreatePurchaseRecord'],
      [candidate({ title: '' })],
      view,
      [ONTOLOGY],
    );

    expect(merged.capabilities[0]).toMatchObject({ title: 'CreatePurchaseRecord' });
  });

  it('同一取数行为已在场时不重复补', () => {
    const withQuery = buildFocusLayers(
      input({
        skills: [skill('onto-skill', { score: 0.9 })],
        behaviors: [behavior('QueryPurchaseRecords', '查询原材料采购单信息', 'PurchaseRecord', 0.9)],
      }),
    );
    const merged = mergeClarified(
      withQuery,
      ['f:ont-1::SumQty'],
      [candidate({ name: 'SumQty', title: '统计数量', kind: 'function', opType: null })],
      view,
      [ONTOLOGY],
    );

    expect(merged.capabilities.map((entry) => entry.name)).toEqual(['SumQty']);
  });
});

describe('buildFocusLayers · 概念种子与对象过滤（039 LLM 模式）', () => {
  it('conceptSeeds 先登记对象并映射到领域（即使没有关联能力）', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [],
        functions: [],
        conceptSeeds: [{ ontologyId: 'ont-1', name: 'RawMaterial' }],
      }),
    );
    expect(layers.objects).toEqual([
      {
        name: 'RawMaterial',
        title: '原材料',
        ontologyId: 'ont-1',
        domainKey: 'ont-1',
      },
    ]);
    expect(layers.capabilities).toEqual([]);
  });

  it('objectFilter 限制对象层与对象名只取聚焦概念（未选概念不进入对象层）', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [
          behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord', null),
          behavior('QueryRawMaterials', '查询原材料基本信息', 'RawMaterial', null),
        ],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord', 'RawMaterial'], null)],
        conceptSeeds: [{ ontologyId: 'ont-1', name: 'PurchaseRecord' }],
        objectFilter: new Set(['ont-1\u0000PurchaseRecord']),
      }),
    );
    expect(layers.objects.map((object) => object.name)).toEqual(['PurchaseRecord']);
    const fn = layers.capabilities.find((entry) => entry.kind === 'function');
    expect(fn?.objectNames).toEqual(['PurchaseRecord']);
    const rawBehavior = layers.capabilities.find((entry) => entry.name === 'QueryRawMaterials');
    expect(rawBehavior?.objectNames).toEqual([]);
  });

  it('不传新参数时行为与既有口径一致（非 LLM 路径零变化）', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: 0.9 })],
        behaviors: [behavior('CreatePurchaseRecord', '创建原材料采购单', 'PurchaseRecord', 0.9)],
        functions: [fnDecision('SumQty', '统计数量', ['PurchaseRecord', 'RawMaterial'], 0.8)],
      }),
    );
    expect(layers.objects.map((object) => object.name)).toEqual([
      'PurchaseRecord',
      'RawMaterial',
    ]);
    expect(layers.capabilities.every((entry) => entry.score !== null)).toBe(true);
  });

  it('空分数稳定排序：同分（null）按登记顺序', () => {
    const layers = buildFocusLayers(
      input({
        skills: [skill('onto', { score: null })],
        behaviors: [
          behavior('B1', '行为一', null, null),
          behavior('B2', '行为二', null, null),
        ],
      }),
    );
    expect(layers.capabilities.map((entry) => entry.name)).toEqual(['B1', 'B2']);
    expect(layers.domains[0]?.score).toBeNull();
  });
});