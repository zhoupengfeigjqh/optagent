import { describe, expect, it } from 'vitest';
import {
  batchQuestions,
  buildConceptCandidates,
  buildConceptQuestions,
  buildSkillCandidates,
  buildSkillQuestions,
} from '../../src/domain/intent-focus/candidates.js';
import type {
  OntologyDefinition,
  OntologyIndex,
  SkillHeaderLike,
} from '../../src/domain/intent-focus/types.js';

function header(overrides: Partial<SkillHeaderLike['metadata']> & { name?: string } = {}): SkillHeaderLike {
  return {
    name: overrides.name ?? 'skill',
    description: `${overrides.name ?? 'skill'} 的用途`,
    dirName: overrides.name ?? 'skill',
    metadata: {
      ontologyId: overrides.ontologyId ?? null,
      ontologyName: overrides.ontologyName ?? null,
      scenarioId: overrides.scenarioId ?? null,
      scenarioName: overrides.scenarioName ?? null,
    },
  };
}

function ontology(overrides: Partial<OntologyDefinition> = {}): OntologyDefinition {
  return {
    filePath: `/o/${overrides.ontologyId ?? '1'}.yaml`,
    ontologyId: '1',
    ontologyName: '原材料采购和库存',
    scenarioId: '2',
    scenarioName: '生产调度',
    behaviors: [
      {
        name: 'CreatePurchaseRecord',
        title: '创建原材料采购单',
        description: '创建一笔新的原材料采购记录',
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
    ],
    functions: [
      {
        name: 'sumRawNotArrivalQty',
        title: '原材料未到位数',
        description: '按采购单汇总未到位数量',
        relatedConcepts: ['PurchaseRecord'],
      },
    ],
    concepts: [],
    relations: [],
    ...overrides,
  };
}

function index(definitions: OntologyDefinition[]): OntologyIndex {
  const byId = new Map<string, OntologyDefinition[]>();
  for (const definition of definitions) {
    const bucket = byId.get(definition.ontologyId);
    if (bucket) bucket.push(definition);
    else byId.set(definition.ontologyId, [definition]);
  }
  return { byId, all: definitions, warnings: [] };
}

describe('buildSkillCandidates', () => {
  it('非本体技能进入；命中本体的本体技能进入；未命中者排除且带原因', () => {
    const result = buildSkillCandidates(
      [
        header({ name: 'plain' }),
        header({ name: 'onto', ontologyId: '1', ontologyName: '原材料采购和库存' }),
        header({ name: 'orphan', ontologyId: '404', ontologyName: '不存在的本体' }),
      ],
      index([ontology()]),
      32,
    );

    expect(result.candidates.map((candidate) => candidate.header.name)).toEqual(['plain', 'onto']);
    expect(result.candidates.map((candidate) => candidate.qid)).toEqual(['s1', 's2']);
    expect(result.excluded.map((decision) => decision.header.name)).toEqual(['orphan']);
    expect(result.excluded[0]!.reason).toBe('no_matching_ontology');
    expect(result.excluded[0]!.score).toBeNull();
    expect(result.truncated).toBe(false);
  });

  it('本体技能与同 ID 的多个本体全部绑定', () => {
    const result = buildSkillCandidates(
      [header({ name: 'onto', ontologyId: '1', ontologyName: '原材料采购和库存' })],
      index([ontology(), ontology({ ontologyName: '同 ID 第二份' })]),
      32,
    );
    expect(result.candidates[0]!.matchedOntologies).toHaveLength(2);
  });

  it('技能总数上限生效并标 truncated', () => {
    const result = buildSkillCandidates(
      [header({ name: 'a' }), header({ name: 'b' }), header({ name: 'c' })],
      index([]),
      2,
    );
    expect(result.candidates).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it('技能题面只用 description（不含 name 前缀），判据为 需要/不需要', () => {
    const result = buildSkillCandidates([header({ name: 'a' })], index([]), 32);
    const questions = buildSkillQuestions(result.candidates);
    expect(questions.s1!.instructions).toBe('需要技能「a 的用途」');
    expect(questions.s1!.criteria).toEqual({ true: '需要', false: '不需要' });
  });
});

describe('buildConceptCandidates / buildConceptQuestions', () => {
  const conceptOntology = ontology({
    concepts: [
      { name: 'PurchaseRecord', title: '原材料采购记录', description: '一笔原材料采购单记录' },
      { name: 'RawMaterial', title: '原材料', description: '' },
    ],
  });
  const conceptSkills = buildSkillCandidates(
    [header({ name: 'onto', ontologyId: '1', ontologyName: '原材料采购和库存' })],
    index([conceptOntology]),
    32,
  ).candidates;

  it('从选中本体技能关联本体提取概念，qid 为 k1... 并保持原序', () => {
    const result = buildConceptCandidates(conceptSkills, index([conceptOntology]), 96);
    expect(result.candidates.map((candidate) => candidate.qid)).toEqual(['k1', 'k2']);
    expect(result.candidates.map((candidate) => candidate.name)).toEqual([
      'PurchaseRecord',
      'RawMaterial',
    ]);
    expect(result.truncated).toBe(false);
  });

  it('同 ontology_id 多本体文件按 (ontology_id, name) 去重，达到上限截断', () => {
    const duplicate = ontology({
      filePath: '/o/1-copy.yaml',
      concepts: [
        { name: 'PurchaseRecord', title: '重复', description: '' },
        { name: 'Supplier', title: '供应商', description: '' },
      ],
    });
    const result = buildConceptCandidates(
      conceptSkills,
      index([conceptOntology, duplicate]),
      2,
    );
    expect(result.candidates.map((candidate) => candidate.name)).toEqual([
      'PurchaseRecord',
      'RawMaterial',
    ]);
    expect(result.truncated).toBe(true);
  });

  it('题面为 输入与概念「标题：描述」相关，无描述只用标题，统一 40 字截断', () => {
    const questions = buildConceptQuestions(
      buildConceptCandidates(conceptSkills, index([conceptOntology]), 96).candidates,
    );
    expect(questions.k1!.instructions).toBe('输入与概念「原材料采购记录：一笔原材料采购单记录」相关');
    expect(questions.k2!.instructions).toBe('输入与概念「原材料」相关');
    expect(questions.k1!.criteria).toEqual({ true: '相关', false: '不相关' });

    const long = buildConceptQuestions([
      {
        qid: 'k1',
        ontologyId: '1',
        ontologyName: null,
        name: 'X',
        title: '长标题',
        description: '甲'.repeat(80),
        index: 0,
      },
    ]);
    const label = long.k1!.instructions;
    expect(label).toContain('长标题：');
    expect(label.length).toBeLessThanOrEqual('输入与概念「」相关'.length + 40);
  });
});

describe('batchQuestions', () => {
  it('按 32 切批，题号保持稳定且不丢失', () => {
    const candidates = Array.from({ length: 33 }, (_, i) => ({ qid: `s${i + 1}` }));
    const questions = Object.fromEntries(
      candidates.map((candidate) => [
        candidate.qid,
        { type: 'noul' as const, instructions: candidate.qid, criteria: { true: '需要', false: '不需要' } },
      ]),
    );
    const batches = batchQuestions(candidates, questions, 32);
    expect(batches).toHaveLength(2);
    expect(Object.keys(batches[0]!)).toHaveLength(32);
    expect(Object.keys(batches[1]!)).toEqual(['s33']);
  });
});
