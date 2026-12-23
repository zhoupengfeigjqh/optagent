import { describe, expect, it } from 'vitest';
import { buildRecordDraft, type RecordInput } from '../../src/domain/intent-focus/record.js';
import { composeFocusPrompt } from '../../src/domain/intent-focus/prompt.js';
import type { ClarificationCandidateRecord } from '../../src/domain/intent-focus/clarification.js';
import type {
  CapabilityDecision,
  CapabilitySelection,
  FocusLayers,
  SkillDecision,
} from '../../src/domain/intent-focus/types.js';

const CLARIFICATION_CANDIDATE: ClarificationCandidateRecord = {
  id: 'b:ont-1::B1',
  kind: 'behavior',
  name: 'B1',
  title: '创建采购单',
  op_type: 'command',
  ontology_id: 'ont-1',
  ontology_name: '原材料采购和库存',
  object_names: ['PurchaseRecord'],
  score: 0.8,
};

function skill(selected: boolean): SkillDecision {
  return {
    header: {
      name: 'skill',
      description: '技能',
      dirName: 'skill',
      metadata: { ontologyId: '1', ontologyName: '本体', scenarioId: null, scenarioName: null },
    },
    isOntology: true,
    ontologyId: '1',
    score: 0.9,
    selected,
    reason: selected ? null : 'below_threshold',
  };
}

function behavior(index: number): CapabilityDecision {
  return {
    name: `B${index}`,
    title: `行为${index}`,
    ontologyId: '1',
    ontologyName: '本体',
    concept: null,
    score: 0.9,
    index,
  };
}

function selection(overrides: Partial<CapabilitySelection> = {}): CapabilitySelection {
  return { behaviors: [behavior(0)], functions: [], conceptQueries: [], ...overrides };
}

const BASE = {
  threadId: 't1',
  agentName: 'a',
  messageId: 'm1',
  input: '创建采购单',
  inputTruncated: false,
  disposition: 'focused' as const,
  reason: null,
  model: 'laya',
  roundMs: 12,
  candidateCount: 3,
  batches: 1,
  truncated: false,
  prompt: '提示',
  promptTruncated: false,
  warnings: [],
  error: null,
};

describe('buildRecordDraft', () => {
  it('映射技能与入选行为；不写数据补充 / 恒定字段', () => {
    const draft = buildRecordDraft({
      ...BASE,
      skills: [skill(true), skill(false)],
      capabilities: selection({ behaviors: [behavior(0), behavior(1)] }),
    });

    expect(draft.skills.map((item) => item.selected)).toEqual([true, false]);
    expect(draft.behaviors.map((item) => item.name)).toEqual(['B0', 'B1']);
    expect(draft.behaviors[0]).toEqual({
      name: 'B0',
      title: '行为0',
      ontology_id: '1',
      ontology_name: '本体',
      score: 0.9,
      origin: 'judged', direction: 'self',
      hop: 0,
      via_concept: null,
      from_concept: null,
    });
    expect(draft.depth).toBe(0);
    expect(draft.concepts).toEqual([]);
    expect(draft.tool_tip_behaviors.map((item) => item.name)).toEqual(['B0', 'B1']);
    expect(draft.functions).toEqual([]);
    expect(draft).not.toHaveProperty('data_supplements');
  });

  it('函数与取数：functions 只写入选函数，取数项进提示通道且标 concept_query', () => {
    const draft = buildRecordDraft({
      ...BASE,
      skills: [skill(true)],
      capabilities: selection({
        behaviors: [behavior(0)],
        functions: [
          {
            name: 'sumRawNotArrivalQty',
            title: '原材料未到位数',
            ontologyId: '1',
            ontologyName: '本体',
            score: 0.88,
            relatedConcepts: ['PurchaseRecord'],
            index: 0,
          },
        ],
        conceptQueries: [
          {
            name: 'QuerySuppliers',
            title: '查询供应商信息',
            ontologyId: '1',
            ontologyName: '本体',
            concept: 'Supplier',
            index: 1,
          },
        ],
      }),
    });

    expect(draft.functions).toEqual([
      {
        name: 'sumRawNotArrivalQty',
        title: '原材料未到位数',
        ontology_id: '1',
        ontology_name: '本体',
        score: 0.88,
        related_concepts: ['PurchaseRecord'],
      },
    ]);
    const query = draft.behaviors.find((item) => item.origin === 'rule');
    expect(query).toEqual({
      name: 'QuerySuppliers',
      title: '查询供应商信息',
      ontology_id: '1',
      ontology_name: '本体',
      score: null,
      origin: 'rule', direction: 'self',
      hop: 0,
      via_concept: 'Supplier',
      from_concept: null,
    });
    // 卡片通道一条都不能有（函数与取数都不进 toolTips）
    expect(draft.tool_tip_behaviors.map((item) => item.name)).toEqual(['B0']);
  });

  it('两通道分账：提示＝direct+上游，卡片＝direct+下游；发散项 score 恒为 null', () => {
    const draft = buildRecordDraft({
      ...BASE,
      depth: 1,
      skills: [skill(true)],
      capabilities: selection({ behaviors: [behavior(0)] }),
      concepts: [
        {
          ontologyId: '1',
          ontologyName: '本体',
          name: 'C0',
          title: '概念0',
          origin: 'judged', direction: 'self',
          hop: 0,
          viaConcept: null,
        },
        {
          ontologyId: '1',
          ontologyName: '本体',
          name: 'C1',
          title: '概念1',
          origin: 'judged', direction: 'upstream',
          hop: 1,
          viaConcept: 'C0',
        },
      ],
      upstreamBehaviors: [
        {
          ontologyId: '1',
          ontologyName: '本体',
          name: 'U1',
          title: '上游行为',
          concept: 'C1',
          hop: 1,
          viaConcept: 'C1',
          fromConcept: 'C0',
        },
      ],
      downstreamBehaviors: [
        {
          ontologyId: '1',
          ontologyName: '本体',
          name: 'D1',
          title: '下游行为',
          concept: 'C2',
          hop: 1,
          viaConcept: 'C2',
          fromConcept: 'C0',
        },
      ],
    });

    expect(draft.depth).toBe(1);
    expect(draft.concepts.map((item) => [item.name, item.origin, item.hop, item.via_concept])).toEqual([
      ['C0', 'judged', 0, null],
      ['C1', 'judged', 1, 'C0'],
    ]);
    expect(draft.behaviors.map((item) => [item.name, item.origin, item.score, item.hop])).toEqual([
      ['B0', 'judged', 0.9, 0],
      ['U1', 'judged', null, 1],
    ]);
    expect(draft.tool_tip_behaviors.map((item) => [item.name, item.origin, item.score])).toEqual([
      ['B0', 'judged', 0.9],
      ['D1', 'judged', null],
    ]);
    expect(draft.behaviors.map((item) => [item.name, item.from_concept])).toEqual([
      ['B0', null],
      ['U1', 'C0'],
    ]);
    expect(draft.tool_tip_behaviors.map((item) => [item.name, item.from_concept])).toEqual([
      ['B0', null],
      ['D1', 'C0'],
    ]);
  });

  it('行为明细原样透传，不做二次裁剪', () => {
    const behaviors = Array.from({ length: 96 }, (_, i) => behavior(i));
    const draft = buildRecordDraft({
      ...BASE,
      skills: [skill(true)],
      capabilities: selection({ behaviors }),
    });
    expect(draft.behaviors).toHaveLength(96);
  });

  it('027：早退分支（不传 rewrite）也恒有七个改写字段，取缺省', () => {
    const draft = buildRecordDraft({
      ...BASE,
      skills: [],
      capabilities: selection(),
    });

    expect(draft).toMatchObject({
      need_rewrite: null,
      rewrite_keyword: null,
      rewrite_query: '',
      rewrite_truncated: false,
      rewrite_ms: null,
      rewrite_history_turns: 0,
      rewrite_reason: null,
    });
    // "未执行"与"失败"必须可分：未执行时两个键都是 null（契约 §8）
    expect(draft.need_rewrite).toBeNull();
    expect(draft.rewrite_reason).toBeNull();
  });

  it('027：改写字段原样落档（含截断标记与原因）', () => {
    const draft = buildRecordDraft({
      ...BASE,
      skills: [skill(true)],
      capabilities: selection(),
      rewrite: {
        need_rewrite: true,
        rewrite_keyword: '上述',
        rewrite_query: '分析上批原材料采购单的到货延迟',
        rewrite_truncated: true,
        rewrite_ms: 812,
        rewrite_history_turns: 2,
        rewrite_reason: null,
      },
    });

    expect(draft).toMatchObject({
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '分析上批原材料采购单的到货延迟',
      rewrite_truncated: true,
      rewrite_ms: 812,
      rewrite_history_turns: 2,
      rewrite_reason: null,
    });
    expect(draft.input).toBe('创建采购单');
  });

  it('输入截断标记与错误原样带出', () => {
    const draft = buildRecordDraft({
      ...BASE,
      inputTruncated: true,
      error: 'timeout',
      skills: [skill(true)],
      capabilities: selection(),
    });
    expect(draft.input_truncated).toBe(true);
    expect(draft.error).toBe('timeout');
  });
});

describe('留档扩展（031）', () => {
  const LAYERS: FocusLayers = {
    domains: [
      {
        skillName: 'onto-skill',
        isOntology: true,
        ontologyId: 'ont-1',
        ontologyName: '原材料采购和库存',
        score: 0.9,
        order: 0,
      },
    ],
    objects: [
      { name: 'PurchaseRecord', title: '原材料采购记录', ontologyId: 'ont-1', domainKey: 'ont-1' },
    ],
    capabilities: [
      {
        name: 'B1',
        title: '创建采购单',
        kind: 'behavior',
        opType: 'command',
        ontologyId: 'ont-1',
        domainKey: 'ont-1',
        score: 0.8,
        objectNames: ['PurchaseRecord'],
        origin: 'user',
      },
    ],
  };

  const BASE: RecordInput = {
    threadId: 't1',
    agentName: '生产计划助手',
    messageId: 'm-1',
    input: '帮我创建一笔采购单',
    inputTruncated: false,
    disposition: 'focused',
    reason: null,
    model: 'laya-multilingual',
    roundMs: 120,
    candidateCount: 4,
    batches: 2,
    truncated: false,
    skills: [],
    capabilities: { behaviors: [], functions: [], conceptQueries: [] },
    prompt: '【意图聚焦】\n技能 onto-skill',
    promptTruncated: false,
    warnings: [],
    error: null,
  };

  it('layers 三层快照逐条落盘', () => {
    const draft = buildRecordDraft({ ...BASE, layers: LAYERS });

    expect(draft.layers).toEqual({
      domains: [
        {
          skill_name: 'onto-skill',
          is_ontology: true,
          ontology_id: 'ont-1',
          ontology_name: '原材料采购和库存',
          score: 0.9,
          order: 0,
        },
      ],
      objects: [
        {
          name: 'PurchaseRecord',
          title: '原材料采购记录',
          ontology_id: 'ont-1',
          domain_key: 'ont-1',
        },
      ],
      capabilities: [
        {
          name: 'B1',
          title: '创建采购单',
          kind: 'behavior',
          op_type: 'command',
          ontology_id: 'ont-1',
          domain_key: 'ont-1',
          score: 0.8,
          object_names: ['PurchaseRecord'],
          origin: 'user',
        },
      ],
    });
  });

  it('clarification 六字段落盘：选择结局', () => {
    const draft = buildRecordDraft({
      ...BASE,
      clarification: {
        triggered: true,
        outcome: { kind: 'submit', selected: ['b:ont-1::B1'] },
        candidates: [CLARIFICATION_CANDIDATE],
        selected: ['b:ont-1::B1'],
        waitMs: 1_200,
      },
    });

    expect(draft.clarification).toEqual({
      triggered: true,
      outcome: 'selected',
      candidate_count: 1,
      // 留档候选保留数据层全量字段（弹窗渲染只取 label）
      candidates: [CLARIFICATION_CANDIDATE],
      selected: ['b:ont-1::B1'],
      wait_ms: 1_200,
    });
  });

  it('clarification 结局：跳过 / 超时 / 中断时 selected 为空数组', () => {
    const skipped = buildRecordDraft({
      ...BASE,
      clarification: {
        triggered: true,
        outcome: { kind: 'reject', reason: 'user' },
        candidates: [CLARIFICATION_CANDIDATE],
        selected: [],
        waitMs: 100,
      },
    });
    expect(skipped.clarification?.outcome).toBe('skipped');
    expect(skipped.clarification?.selected).toEqual([]);

    const expired = buildRecordDraft({
      ...BASE,
      clarification: {
        triggered: true,
        outcome: { kind: 'expired' },
        candidates: [],
        selected: [],
        waitMs: 300_000,
      },
    });
    expect(expired.clarification?.outcome).toBe('expired');

    const aborted = buildRecordDraft({
      ...BASE,
      clarification: {
        triggered: true,
        outcome: { kind: 'reject', reason: 'aborted' },
        candidates: [],
        selected: [],
        waitMs: 10,
      },
    });
    expect(aborted.clarification?.outcome).toBe('aborted');
  });

  it('未触发澄清时该键缺席', () => {
    const draft = buildRecordDraft({ ...BASE });

    expect(draft.clarification).toBeUndefined();
    expect('clarification' in draft).toBe(false);
  });

  it('既有字段与改造前同构', () => {
    const draft = buildRecordDraft({ ...BASE });

    expect(draft.behaviors).toEqual([]);
    expect(draft.functions).toEqual([]);
    expect(draft.concepts).toEqual([]);
    expect(draft.tool_tip_behaviors).toEqual([]);
    expect(draft.prompt).toBe('【意图聚焦】\n技能 onto-skill');
  });

  it('新增字段不被提示词拼装链路读回（只写不读）', () => {
    const draft = buildRecordDraft({
      ...BASE,
      layers: LAYERS,
      clarification: {
        triggered: true,
        outcome: { kind: 'submit', selected: ['b:ont-1::B1'] },
        candidates: [CLARIFICATION_CANDIDATE],
        selected: ['b:ont-1::B1'],
        waitMs: 10,
      },
    });

    const prompt = composeFocusPrompt(LAYERS, { paths: [], maxChars: 2_000 });

    expect(prompt).not.toContain('b:ont-1::B1');
    expect(prompt).not.toContain('candidate_count');
    expect(prompt).not.toContain('wait_ms');
    expect(draft.prompt).toBe(BASE.prompt);
  });
});

describe('039：intent_focus_mode 与可空 score', () => {
  it('缺省写入 non_llm；显式传入原样保留', () => {
    const base = { ...BASE, skills: [skill(true)], capabilities: selection() };
    expect(buildRecordDraft(base).intent_focus_mode).toBe('non_llm');
    expect(buildRecordDraft({ ...base, intentFocusMode: 'llm' }).intent_focus_mode).toBe('llm');
  });

  it('LLM 模式函数 / 行为 score 为 null 时原样留档', () => {
    const draft = buildRecordDraft({
      ...BASE,
      skills: [skill(true)],
      intentFocusMode: 'llm',
      capabilities: selection({
        behaviors: [
          {
            name: 'CreateOrder',
            title: '创建订单',
            ontologyId: 'ont-1',
            ontologyName: '销售',
            concept: 'Order',
            score: null,
            index: 0,
          },
        ],
        functions: [
          {
            name: 'queryOrder',
            title: '查询订单',
            ontologyId: 'ont-1',
            ontologyName: '销售',
            score: null,
            relatedConcepts: ['Order'],
            index: 1,
          },
        ],
      }),
    });

    expect(draft.behaviors[0]!.score).toBeNull();
    expect(draft.functions[0]!.score).toBeNull();
  });
});