import { describe, expect, it } from 'vitest';
import {
  LLM_FOCUS_LIMITS,
  runLlmFocus,
  type LlmFocusRunInput,
  type LlmFocusStepLog,
} from '../../src/domain/intent-focus/llm-focus/run.js';
import type { FocusLlm, FocusLlmRequest, LlmDegradedReason } from '../../src/domain/intent-focus/llm-focus/types.js';
import type {
  OntologyDefinition,
  OntologyIndex,
  SkillCandidate,
  SkillHeaderLike,
} from '../../src/domain/intent-focus/types.js';

function header(
  name: string,
  metadata: Partial<SkillHeaderLike['metadata']> = {},
): SkillHeaderLike {
  return {
    name,
    description: `${name} 的说明`,
    dirName: name,
    metadata: {
      ontologyId: null,
      ontologyName: null,
      scenarioId: null,
      scenarioName: null,
      ...metadata,
    },
  };
}

function ontology(overrides: Partial<OntologyDefinition> = {}): OntologyDefinition {
  return {
    filePath: 'order.yaml',
    ontologyId: 'ont-order',
    ontologyName: '订单本体',
    scenarioId: null,
    scenarioName: null,
    behaviors: [
      { name: 'CreateOrder', title: '创建订单', description: '', opType: 'command', concept: 'Order' },
      { name: 'QueryOrder', title: '查询订单', description: '', opType: 'query', concept: 'Order' },
    ],
    functions: [
      { name: 'calcAmount', title: '算金额', description: '', relatedConcepts: ['Order'] },
    ],
    concepts: [
      { name: 'Order', title: '订单', description: '销售订单' },
      { name: 'Customer', title: '客户', description: '' },
    ],
    relations: [],
    ...overrides,
  };
}

function indexOf(...ontologies: OntologyDefinition[]): OntologyIndex {
  const byId = new Map<string, OntologyDefinition[]>();
  for (const o of ontologies) {
    const list = byId.get(o.ontologyId) ?? [];
    list.push(o);
    byId.set(o.ontologyId, list);
  }
  return { byId, all: ontologies, warnings: [] };
}

function candidatesOf(ontologies: OntologyDefinition[]): SkillCandidate[] {
  return [
    {
      qid: 's1',
      header: header('普通技能'),
      matchedOntologies: [],
      isOntologySkill: false,
      index: 0,
    },
    {
      qid: 's2',
      header: header('订单排程', {
        ontologyId: 'ont-order',
        ontologyName: '订单本体',
        scenarioName: '供应链',
      }),
      matchedOntologies: ontologies,
      isOntologySkill: true,
      index: 1,
    },
  ];
}

function makeScript(responses: Array<string | Error>): { llm: FocusLlm; calls: FocusLlmRequest[] } {
  const calls: FocusLlmRequest[] = [];
  let cursor = 0;
  return {
    calls,
    llm: {
      async complete(req) {
        calls.push(req);
        const next = responses[cursor++] ?? '{"skills":[]}';
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
}

function baseInput(llm: FocusLlm, overrides: Partial<LlmFocusRunInput> = {}): LlmFocusRunInput {
  const ont = ontology();
  return {
    query: '查一下昨天的订单',
    candidates: candidatesOf([ont]),
    index: indexOf(ont),
    llm,
    timeoutMs: 30_000,
    now: () => 0,
    ...overrides,
  };
}

describe('runLlmFocus —— 成功路径', () => {
  it('step1 选技能 → step2 选概念 → step3 确定性提取，只调用 2 次 LLM', async () => {
    const { llm, calls } = makeScript([
      '{"skills":["订单排程"]}',
      '{"concepts":[{"ontology_id":"ont-order","name":"Order"}]}',
    ]);
    const logs: LlmFocusStepLog[] = [];
    const degraded: Array<[string, LlmDegradedReason, string]> = [];

    const out = await runLlmFocus(
      baseInput(llm, {
        logStep: (fields) => logs.push(fields),
        logDegraded: (step, reason, detail) => degraded.push([step, reason, detail]),
      }),
    );

    expect(calls).toHaveLength(2);
    expect(out.focused).toBe(true);
    expect(out.earlyExit).toBeNull();
    expect(degraded).toEqual([]);
    expect(logs.map((l) => [l.step, l.status, l.candidate_count, l.selected_count])).toEqual([
      ['skill', 'done', 1, 1],
      ['concept', 'done', 2, 1],
    ]);
    // 技能判定：非本体技能完全排除
    expect(out.skills.map((s) => s.header.name)).toEqual(['订单排程']);
    expect(out.skills[0]).toMatchObject({ selected: true, score: null, reason: 'llm_selected' });
    expect(out.selectedSkillCandidates.map((c) => c.header.name)).toEqual(['订单排程']);
    expect(out.selectedOntologies.map((o) => o.ontologyId)).toEqual(['ont-order']);
    expect(out.concepts).toEqual([{ ontologyId: 'ont-order', name: 'Order' }]);
    expect(out.behaviors.map((b) => b.name)).toEqual(['CreateOrder', 'QueryOrder']);
    expect(out.behaviors.every((b) => b.score === null)).toBe(true);
    expect(out.functions.map((f) => f.name)).toEqual(['calcAmount']);
    expect(out.selection?.skills).toEqual(out.skills);
    expect(out.selection?.concepts).toEqual(out.concepts);
    expect(out.selection?.conceptOnly).toBe(false);
    // step2 载荷只含选中技能的关联本体概念，且不含 score 字段
    const step2Payload = JSON.parse(calls[1]!.messages[0]!.content) as Record<string, unknown>;
    expect(step2Payload.query).toBe('查一下昨天的订单');
    expect(JSON.stringify(step2Payload)).not.toContain('score');
    expect(JSON.stringify(step2Payload)).not.toContain('普通技能');
  });

  it('选中多个技能时保持 LLM 返回顺序；未选中技能 selected=false', async () => {
    const second = ontology({
      filePath: 'stock.yaml',
      ontologyId: 'ont-stock',
      ontologyName: '库存本体',
      concepts: [{ name: 'Stock', title: '库存', description: '' }],
      behaviors: [],
      functions: [],
    });
    const first = ontology();
    const ontologies = [first, second];
    const candidates: SkillCandidate[] = [
      {
        qid: 's1',
        header: header('订单排程', { ontologyId: 'ont-order', ontologyName: '订单本体' }),
        matchedOntologies: [first],
        isOntologySkill: true,
        index: 0,
      },
      {
        qid: 's2',
        header: header('库存查询', { ontologyId: 'ont-stock', ontologyName: '库存本体' }),
        matchedOntologies: [second],
        isOntologySkill: true,
        index: 1,
      },
    ];
    const { llm, calls } = makeScript([
      '{"skills":["库存查询","订单排程"]}',
      '{"concepts":[{"ontology_id":"ont-order","name":"Order"}]}',
    ]);

    const out = await runLlmFocus(
      baseInput(llm, { candidates, index: indexOf(...ontologies) }),
    );

    expect(out.selectedSkillCandidates.map((c) => c.header.name)).toEqual(['库存查询', '订单排程']);
    expect(out.skills.map((s) => [s.header.name, s.selected])).toEqual([
      ['订单排程', true],
      ['库存查询', true],
    ]);
    const step2Payload = JSON.parse(calls[1]!.messages[0]!.content) as {
      ontologies: Array<{ ontology_id: string }>;
    };
    expect(step2Payload.ontologies.map((o) => o.ontology_id)).toEqual(['ont-order', 'ont-stock']);
  });

  it('模型覆盖与单步超时按预算传递', async () => {
    const { llm, calls } = makeScript([
      '{"skills":["订单排程"]}',
      '{"concepts":[{"ontology_id":"ont-order","name":"Order"}]}',
    ]);
    const model = { model: 'm-2', apiKey: 'k', baseUrl: 'http://llm:8000' };
    const controller = new AbortController();

    await runLlmFocus(
      baseInput(llm, { model, signal: controller.signal, timeoutMs: 5_000 }),
    );

    expect(calls[0]!.model).toEqual(model);
    expect(calls[0]!.signal).toBe(controller.signal);
    expect(calls[0]!.timeoutMs).toBe(5_000 - LLM_FOCUS_LIMITS.stepMarginMs);
    expect(calls[0]!.timeoutMs).toBeLessThanOrEqual(LLM_FOCUS_LIMITS.maxStepMs);
  });
});

describe('runLlmFocus —— 空结果早退', () => {
  it('无可聚焦本体技能 → llm_no_skill，不调用 LLM', async () => {
    const { llm, calls } = makeScript([]);
    const out = await runLlmFocus(
      baseInput(llm, {
        candidates: [
          { qid: 's1', header: header('普通技能'), matchedOntologies: [], isOntologySkill: false, index: 0 },
        ],
      }),
    );

    expect(calls).toHaveLength(0);
    expect(out.focused).toBe(false);
    expect(out.earlyExit).toEqual({ kind: 'empty', reason: 'llm_no_skill' });
  });

  it('step1 返回空选择 → llm_no_skill，保留全部候选的未选中判定，不调用 step2', async () => {
    const { llm, calls } = makeScript(['{"skills":[]}']);
    const out = await runLlmFocus(baseInput(llm));

    expect(calls).toHaveLength(1);
    expect(out.earlyExit).toEqual({ kind: 'empty', reason: 'llm_no_skill' });
    expect(out.skills).toHaveLength(1);
    expect(out.skills[0]).toMatchObject({ selected: false, score: null, reason: 'llm_not_selected' });
    expect(out.selectedSkillCandidates).toEqual([]);
  });

  it('选中技能的关联本体无 concepts → llm_no_concept_candidates，不调用 step2', async () => {
    const empty = ontology({ concepts: [] });
    const { llm, calls } = makeScript(['{"skills":["订单排程"]}']);
    const out = await runLlmFocus(
      baseInput(llm, {
        candidates: candidatesOf([empty]),
        index: indexOf(empty),
      }),
    );

    expect(calls).toHaveLength(1);
    expect(out.earlyExit).toEqual({ kind: 'empty', reason: 'llm_no_concept_candidates' });
    expect(out.selectedSkillCandidates).toHaveLength(1);
  });

  it('step2 返回空选择或全部不在白名单 → llm_no_concept，不提取能力', async () => {
    for (const reply of [
      '{"concepts":[]}',
      '{"concepts":[{"ontology_id":"ont-order","name":"编造概念"}]}',
    ]) {
      const { llm, calls } = makeScript(['{"skills":["订单排程"]}', reply]);
      const out = await runLlmFocus(baseInput(llm));

      expect(calls).toHaveLength(2);
      expect(out.earlyExit).toEqual({ kind: 'empty', reason: 'llm_no_concept' });
      expect(out.concepts).toEqual([]);
      expect(out.functions).toEqual([]);
      expect(out.behaviors).toEqual([]);
    }
  });

  it('聚焦概念无关联行为/函数 → 概念级成功（conceptOnly），仅调用 2 次 LLM', async () => {
    const noCapability = ontology({
      behaviors: [],
      functions: [],
      concepts: [{ name: 'Order', title: '订单', description: '' }],
    });
    const { llm, calls } = makeScript([
      '{"skills":["订单排程"]}',
      '{"concepts":[{"ontology_id":"ont-order","name":"Order"}]}',
    ]);
    const out = await runLlmFocus(
      baseInput(llm, { candidates: candidatesOf([noCapability]), index: indexOf(noCapability) }),
    );

    expect(calls).toHaveLength(2);
    expect(out.focused).toBe(true);
    expect(out.earlyExit).toBeNull();
    expect(out.concepts).toEqual([{ ontologyId: 'ont-order', name: 'Order' }]);
    expect(out.behaviors).toEqual([]);
    expect(out.functions).toEqual([]);
    expect(out.conceptQueries).toEqual([]);
    expect(out.selection?.conceptOnly).toBe(true);
    expect(out.selection?.concepts).toEqual(out.concepts);
  });
});

describe('runLlmFocus —— 降级与预算', () => {
  it('step1 调用失败 → llm_skill_failed，技能为空，记 degraded 日志', async () => {
    const { llm } = makeScript([Object.assign(new Error('上游 503'), { reason: 'llm_failed' })]);
    const degraded: Array<[string, LlmDegradedReason, string]> = [];

    const out = await runLlmFocus(
      baseInput(llm, { logDegraded: (step, reason, detail) => degraded.push([step, reason, detail]) }),
    );

    expect(out.focused).toBe(false);
    expect(out.earlyExit).toEqual({ kind: 'degraded', reason: 'llm_skill_failed', message: '上游 503' });
    expect(out.skills).toEqual([]);
    expect(degraded).toEqual([['skill', 'llm_skill_failed', '上游 503']]);
  });

  it('step1 超时归入 llm_skill_failed 且 detail 带 timeout', async () => {
    const { llm } = makeScript([Object.assign(new Error('聚焦模型调用超时'), { reason: 'timeout' })]);
    const out = await runLlmFocus(baseInput(llm));

    expect(out.earlyExit).toMatchObject({ kind: 'degraded', reason: 'llm_skill_failed' });
    expect((out.earlyExit as { message: string }).message).toContain('timeout');
  });

  it('step1 非法 JSON → llm_bad_json；step2 非法 JSON → llm_bad_json', async () => {
    const step1 = makeScript(['这不是 JSON']);
    const out1 = await runLlmFocus(baseInput(step1.llm));
    expect(out1.earlyExit).toEqual({
      kind: 'degraded',
      reason: 'llm_bad_json',
      message: '技能选择输出不是合法 JSON',
    });

    const step2 = makeScript(['{"skills":["订单排程"]}', '{"concepts": nonsense}']);
    const out2 = await runLlmFocus(baseInput(step2.llm));
    expect(out2.earlyExit).toEqual({
      kind: 'degraded',
      reason: 'llm_bad_json',
      message: '概念选择输出不是合法 JSON',
    });
    // 早退保留已完成步骤的数据
    expect(out2.selectedSkillCandidates).toHaveLength(1);
  });

  it('step2 调用失败 → llm_concept_failed，保留 step1 已完成数据', async () => {
    const { llm } = makeScript([
      '{"skills":["订单排程"]}',
      Object.assign(new Error('boom'), { reason: 'timeout' }),
    ]);
    const out = await runLlmFocus(baseInput(llm));

    expect(out.earlyExit).toMatchObject({ kind: 'degraded', reason: 'llm_concept_failed' });
    expect(out.skills).toHaveLength(1);
    expect(out.selectedSkillCandidates).toHaveLength(1);
    expect(out.behaviors).toEqual([]);
  });

  it('预算不足 → llm_budget_exhausted，不发起调用', async () => {
    const { llm, calls } = makeScript([]);
    const out = await runLlmFocus(
      baseInput(llm, { timeoutMs: 100, now: () => 0 }),
    );

    expect(calls).toHaveLength(0);
    expect(out.earlyExit).toEqual({
      kind: 'degraded',
      reason: 'llm_budget_exhausted',
      message: '聚焦预算不足（剩余 100ms）',
    });
  });

  it('step1 耗尽剩余预算后 step2 前判预算不足 → llm_budget_exhausted，保留 step1 数据', async () => {
    const { llm, calls } = makeScript(['{"skills":["订单排程"]}']);
    let clock = 0;
    const out = await runLlmFocus(
      baseInput(llm, {
        timeoutMs: 1_000,
        now: () => {
          const current = clock;
          clock += 450; // 每次读数前进 450ms：step1 结束时剩余不足
          return current;
        },
      }),
    );

    expect(calls).toHaveLength(1);
    expect(out.earlyExit).toMatchObject({ kind: 'degraded', reason: 'llm_budget_exhausted' });
    expect(out.selectedSkillCandidates).toHaveLength(1);
  });

  it('本轮已中止 → llm_aborted，不发起调用', async () => {
    const controller = new AbortController();
    controller.abort();
    const { llm, calls } = makeScript(['{"skills":["订单排程"]}']);
    const degraded: string[] = [];

    const out = await runLlmFocus(
      baseInput(llm, {
        signal: controller.signal,
        logDegraded: (_s, reason) => degraded.push(reason),
      }),
    );

    expect(calls).toHaveLength(0);
    expect(out.earlyExit).toEqual({ kind: 'degraded', reason: 'llm_aborted', message: '本轮已中止' });
    expect(degraded).toEqual(['llm_aborted']);
  });

  it('LLM 侧返回 aborted 错误 → llm_aborted', async () => {
    const { llm } = makeScript([Object.assign(new Error('本轮已中止'), { reason: 'aborted' })]);
    const out = await runLlmFocus(baseInput(llm));
    expect(out.earlyExit).toMatchObject({ kind: 'degraded', reason: 'llm_aborted' });
  });
});

describe('runLlmFocus —— token 用量上报', () => {
  it('step1 / step2 每次调用上报 usage，汇总交给 onUsage', async () => {
    const usages: Array<{ inputTokens: number; outputTokens: number }> = [];
    const responses = [
      '{"skills":["订单排程"]}',
      '{"concepts":[{"ontology_id":"ont-order","name":"Order"}]}',
    ];
    let cursor = 0;
    const llm: FocusLlm = {
      async complete(req) {
        const text = responses[cursor] ?? '{"skills":[]}';
        cursor += 1;
        req.onUsage?.({ inputTokens: 10 * cursor, outputTokens: cursor });
        return text;
      },
    };

    const out = await runLlmFocus(baseInput(llm, { onUsage: (usage) => usages.push(usage) }));

    expect(out.focused).toBe(true);
    expect(usages).toEqual([
      { inputTokens: 10, outputTokens: 1 },
      { inputTokens: 20, outputTokens: 2 },
    ]);
  });

  it('step2 输出非法早退时，已发生步骤的 usage 仍上报', async () => {
    const usages: Array<{ inputTokens: number; outputTokens: number }> = [];
    const responses = ['{"skills":["订单排程"]}', '不是 JSON'];
    let cursor = 0;
    const llm: FocusLlm = {
      async complete(req) {
        const text = responses[cursor] ?? '{"skills":[]}';
        cursor += 1;
        req.onUsage?.({ inputTokens: 5, outputTokens: 1 });
        return text;
      },
    };

    const out = await runLlmFocus(baseInput(llm, { onUsage: (usage) => usages.push(usage) }));

    expect(out.focused).toBe(false);
    expect(out.earlyExit).toMatchObject({ kind: 'degraded', reason: 'llm_bad_json' });
    expect(usages).toHaveLength(2);
  });
});

