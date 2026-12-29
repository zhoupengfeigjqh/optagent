import { describe, expect, it } from 'vitest';
import { selectConcepts, selectSkills } from '../../src/domain/intent-focus/selection.js';
import type {
  ConceptCandidate,
  OntologyDefinition,
  SkillCandidate,
} from '../../src/domain/intent-focus/types.js';

function ontology(): OntologyDefinition {
  return {
    filePath: '/o/1.yaml',
    ontologyId: '1',
    ontologyName: '原材料采购和库存',
    scenarioId: '2',
    scenarioName: '生产调度',
    behaviors: [
      { name: 'B1', title: '创建采购单', description: '', opType: 'command', concept: 'PurchaseRecord' },
      { name: 'B2', title: '取消采购单', description: '', opType: 'command', concept: 'PurchaseRecord' },
      { name: 'Q1', title: '查询采购记录', description: '', opType: 'query', concept: 'PurchaseRecord' },
      { name: 'Q2', title: '查询原材料', description: '', opType: 'query', concept: 'RawMaterial' },
      { name: 'Q3', title: '查询供应商', description: '', opType: 'query', concept: 'Supplier' },
    ],
    functions: [
      { name: 'F1', title: '未到位数', description: '', relatedConcepts: ['PurchaseRecord'] },
      { name: 'F2', title: '库存天数', description: '', relatedConcepts: [] },
    ],
    concepts: [],
    relations: [],
  };
}

describe('selectSkills · 042 选中上限（对齐 LLM 模式最多 3 个）', () => {
  const ontologyDef = ontology();
  const skillCandidates: SkillCandidate[] = ['a', 'b', 'c', 'd'].map((name, index) => ({
    qid: `s${index + 1}`,
    header: {
      name,
      description: name.toUpperCase(),
      dirName: name,
      metadata: { ontologyId: '1', ontologyName: '本体', scenarioId: null, scenarioName: null },
    },
    matchedOntologies: [ontologyDef],
    isOntologySkill: true,
    index,
  }));

  it('超过上限的高分技能标记 cap_exceeded，且按分数降序取前 N', () => {
    const decisions = selectSkills(
      skillCandidates,
      { s1: 0.7, s2: 0.9, s3: 0.95, s4: 0.9 },
      0.6,
      3,
    );
    expect(decisions.map((d) => d.selected)).toEqual([false, true, true, true]);
    expect(decisions[0]).toMatchObject({ selected: false, reason: 'cap_exceeded' });
    expect(decisions.every((d) => d.reason !== 'below_threshold')).toBe(true);
  });

  it('低分仍标 below_threshold；缺失分数标 missing_score', () => {
    const decisions = selectSkills(skillCandidates.slice(0, 3), { s1: 0.5, s2: 0.9 }, 0.6, 3);
    expect(decisions.map((d) => d.reason)).toEqual(['below_threshold', null, 'missing_score']);
  });
});

describe('selectConcepts · 042 非 LLM step2', () => {
  const candidates: ConceptCandidate[] = [
    {
      qid: 'k1',
      ontologyId: '1',
      ontologyName: '原材料采购和库存',
      name: 'A',
      title: '概念A',
      description: '',
      index: 0,
    },
    {
      qid: 'k2',
      ontologyId: '1',
      ontologyName: '原材料采购和库存',
      name: 'B',
      title: '概念B',
      description: '描述B',
      index: 1,
    },
    {
      qid: 'k3',
      ontologyId: '1',
      ontologyName: '原材料采购和库存',
      name: 'C',
      title: '概念C',
      description: '',
      index: 2,
    },
    {
      qid: 'k4',
      ontologyId: '1',
      ontologyName: '原材料采购和库存',
      name: 'D',
      title: '概念D',
      description: '',
      index: 3,
    },
  ];

  it('严格大于阈值；分数降序、同分原序；最多保留 maxSelected', () => {
    const selected = selectConcepts(
      candidates,
      { k1: 0.9, k2: 0.6, k3: 0.9, k4: 0.95 },
      0.6,
      2,
    );
    expect(selected.map((c) => c.name)).toEqual(['D', 'A']);
    expect(selected.map((c) => c.score)).toEqual([0.95, 0.9]);
  });

  it('缺失分数的候选不入选', () => {
    const selected = selectConcepts(candidates, { k1: 0.9 }, 0.6, 10);
    expect(selected.map((c) => c.name)).toEqual(['A']);
  });
});

describe('selectSkills', () => {
  it('严格阈值 + 未入选原因；保留候选原序', () => {
    const skillCandidates: SkillCandidate[] = [
      {
        qid: 's1',
        header: {
          name: 'a',
          description: 'A',
          dirName: 'a',
          metadata: { ontologyId: null, ontologyName: null, scenarioId: null, scenarioName: null },
        },
        matchedOntologies: [],
        isOntologySkill: false,
        index: 0,
      },
      {
        qid: 's2',
        header: {
          name: 'b',
          description: 'B',
          dirName: 'b',
          metadata: { ontologyId: '1', ontologyName: '本体', scenarioId: null, scenarioName: null },
        },
        matchedOntologies: [ontology()],
        isOntologySkill: true,
        index: 1,
      },
    ];
    const decisions = selectSkills(skillCandidates, { s1: 0.6, s2: 0.61 }, 0.6);
    expect(decisions.map((decision) => decision.selected)).toEqual([false, true]);
    expect(decisions[0]!.reason).toBe('below_threshold');
    expect(decisions[0]!.ontologyId).toBeNull();
    expect(decisions[1]!.ontologyId).toBe('1');
  });
});
