import { describe, expect, it } from 'vitest';
import {
  CONCEPT_SYSTEM_PROMPT,
  LLM_FOCUS_DESCRIPTION_MAX_CHARS,
  SKILL_SYSTEM_PROMPT,
  buildConceptCandidateGroups,
  buildConceptFocusRequest,
  buildConceptPromptPayload,
  buildSkillFocusRequest,
  buildSkillPromptPayload,
  selectOntologySkillCandidates,
  truncateCodePoints,
} from '../../src/domain/intent-focus/llm-focus/prompts.js';
import type {
  OntologyDefinition,
  SkillCandidate,
  SkillHeaderLike,
} from '../../src/domain/intent-focus/types.js';

function header(name: string, description: string, overrides: Partial<SkillHeaderLike['metadata']> = {}): SkillHeaderLike {
  return {
    name,
    description,
    dirName: name,
    metadata: {
      ontologyId: null,
      ontologyName: null,
      scenarioId: null,
      scenarioName: null,
      ...overrides,
    },
  };
}

function skill(
  name: string,
  description: string,
  ontologyId: string | null,
  ontologyName: string | null,
  matched: OntologyDefinition[] = [],
): SkillCandidate {
  const isOntologySkill = ontologyId !== null && ontologyName !== null;
  return {
    qid: 's1',
    header: header(name, description, { ontologyId, ontologyName }),
    matchedOntologies: matched,
    isOntologySkill,
    index: 0,
  };
}

function ontology(overrides: Partial<OntologyDefinition> = {}): OntologyDefinition {
  return {
    filePath: 'a.yaml',
    ontologyId: 'ont-1',
    ontologyName: '销售本体',
    scenarioId: null,
    scenarioName: null,
    behaviors: [],
    functions: [],
    concepts: [],
    relations: [],
    ...overrides,
  };
}

describe('LLM 聚焦提示词常量', () => {
  it('step1 / step2 系统提示均要求严格 JSON 与原样挑选，不包含分数/阈值口径', () => {
    expect(SKILL_SYSTEM_PROMPT).toContain('只输出严格 JSON');
    expect(SKILL_SYSTEM_PROMPT).toContain('原样挑');
    expect(SKILL_SYSTEM_PROMPT).toContain('最多选 3 个');
    expect(SKILL_SYSTEM_PROMPT).toContain('不输出推理过程');
    expect(CONCEPT_SYSTEM_PROMPT).toContain('只输出严格 JSON');
    expect(CONCEPT_SYSTEM_PROMPT).toContain('原样挑');
    expect(CONCEPT_SYSTEM_PROMPT).toContain('最多选 10 个');
    expect(CONCEPT_SYSTEM_PROMPT).toContain('不输出推理过程');
    for (const prompt of [SKILL_SYSTEM_PROMPT, CONCEPT_SYSTEM_PROMPT]) {
      expect(prompt).not.toContain('分数');
      expect(prompt).not.toContain('阈值');
    }
  });
});

describe('truncateCodePoints', () => {
  it('按 Unicode 码点截断，不切坏代理对', () => {
    expect(truncateCodePoints('abcdef', 4)).toBe('abcd');
    expect(truncateCodePoints('你好世界', 2)).toBe('你好');
    const emoji = '😀'.repeat(3);
    expect(Array.from(truncateCodePoints(emoji, 2))).toEqual(['😀', '😀']);
    expect(truncateCodePoints('短', 120)).toBe('短');
  });
});

describe('buildSkillPromptPayload / buildSkillFocusRequest', () => {
  it('只纳入本体技能；非本体技能完全排除；顺序不变', () => {
    const candidates: SkillCandidate[] = [
      skill('非本体技能', '普通技能', null, null),
      skill('订单排程', '排订单', 'ont-1', '销售本体', [ontology()]),
      skill('库存查询', '查库存', 'ont-2', '库存本体', [ontology({ ontologyId: 'ont-2' })]),
    ];

    expect(selectOntologySkillCandidates(candidates).map((c) => c.header.name)).toEqual([
      '订单排程',
      '库存查询',
    ]);

    const payload = buildSkillPromptPayload('帮我排一下昨天的订单', candidates);
    expect(payload.query).toBe('帮我排一下昨天的订单');
    expect(payload.skills).toEqual([
      {
        name: '订单排程',
        description: '排订单',
        ontology_id: 'ont-1',
        ontology_name: '销售本体',
        scenario_name: null,
      },
      {
        name: '库存查询',
        description: '查库存',
        ontology_id: 'ont-2',
        ontology_name: '库存本体',
        scenario_name: null,
      },
    ]);
  });

  it('描述按 120 码点截断；scenario_name 原样带出', () => {
    const long = '很长的描述'.repeat(40);
    const candidates = [
      {
        ...skill('订单排程', long, 'ont-1', '销售本体', [ontology()]),
      },
    ];
    candidates[0]!.header.metadata.scenarioName = '供应链';

    const payload = buildSkillPromptPayload('问题', candidates);
    expect(Array.from(payload.skills[0]!.description)).toHaveLength(
      LLM_FOCUS_DESCRIPTION_MAX_CHARS,
    );
    expect(payload.skills[0]!.scenario_name).toBe('供应链');
  });

  it('systemPrompt 与 user JSON 载荷组装正确', () => {
    const candidates = [skill('订单排程', '排订单', 'ont-1', '销售本体', [ontology()])];
    const request = buildSkillFocusRequest('问题', candidates);

    expect(request.systemPrompt).toBe(SKILL_SYSTEM_PROMPT);
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0]!.role).toBe('user');
    expect(JSON.parse(request.messages[0]!.content)).toEqual({
      query: '问题',
      skills: [
        {
          name: '订单排程',
          description: '排订单',
          ontology_id: 'ont-1',
          ontology_name: '销售本体',
          scenario_name: null,
        },
      ],
    });
  });
});

describe('buildConceptCandidateGroups / buildConceptFocusRequest', () => {
  it('按 ontology_id 合并多文件、去重概念并保持顺序；title/description 按 120 码点截断', () => {
    const ontologyA = ontology({
      filePath: 'a.yaml',
      concepts: [
        { name: 'Order', title: '订单', description: '销售订单' },
        { name: 'Customer', title: '客户', description: '' },
      ],
    });
    const ontologyB = ontology({
      filePath: 'b.yaml',
      concepts: [{ name: 'Order', title: '订单副本', description: '重复' }],
    });
    const ontologyC = ontology({
      filePath: 'c.yaml',
      ontologyId: 'ont-2',
      ontologyName: '库存本体',
      concepts: [{ name: 'Stock', title: '库存', description: '很长的描述'.repeat(40) }],
    });

    const groups = buildConceptCandidateGroups([ontologyA, ontologyB, ontologyC]);
    expect(groups.map((g) => g.ontology_id)).toEqual(['ont-1', 'ont-2']);
    expect(groups[0]!.concepts.map((c) => c.name)).toEqual(['Order', 'Customer']);
    expect(groups[0]!.concepts[0]).toEqual({
      ontology_id: 'ont-1',
      ontology_name: '销售本体',
      name: 'Order',
      title: '订单',
      description: '销售订单',
    });
    expect(groups[0]!.concepts[1]!.description).toBe('');
    expect(Array.from(groups[1]!.concepts[0]!.description)).toHaveLength(
      LLM_FOCUS_DESCRIPTION_MAX_CHARS,
    );

    const payload = buildConceptPromptPayload('查订单', groups);
    expect(payload.ontologies[0]!.concepts[0]).toEqual({
      name: 'Order',
      title: '订单',
      description: '销售订单',
    });
    const request = buildConceptFocusRequest('查订单', groups);
    expect(request.systemPrompt).toBe(CONCEPT_SYSTEM_PROMPT);
    expect(JSON.parse(request.messages[0]!.content)).toEqual(payload);
  });
});
