import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { IntentFocusConfig } from '../../src/config.js';
import { agentDir } from '../../src/domain/dirs.js';
import { CONCEPT_ONLY_PROMPT_PREFIX } from '../../src/domain/intent-focus/prompt.js';
import {
  IntentFocusRunner,
  type IntentFocusClient,
  type IntentFocusInput,
} from '../../src/domain/intent-focus/runner.js';
import type { IntentFocusRecordDraft } from '../../src/domain/intent-focus/store.js';
import type { LayaDecideResult } from '../../src/infra/laya-client.js';
import type { UsageInfo } from '../../src/types.js';

const USER = 'u1';
const AGENT = '生产计划助手';

const CONFIG: IntentFocusConfig = {
  baseUrl: 'http://laya:8000',
  model: 'laya-multilingual',
  apiKey: 'k',
  timeoutMs: 10_000,
  skillThreshold: 0.6,
  ontologyConceptThreshold: 0.6,
  maxSkills: 32,
  maxCapabilities: 96,
  rewriteKeywords: ['上述', '它'],
  rewriteTimeoutMs: 5000,
};

const KEYWORD_INPUT = '请根据上述结果分析';
const ONE_TURN = [
  { role: 'user' as const, content: '上一轮问的采购单', status: 'completed' as const },
  { role: 'assistant' as const, content: '上一轮的回答', status: 'completed' as const },
];

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ONTOLOGY_YAML = [
  'metadata:',
  '  ontology_id: 1',
  '  ontology_name: 原材料采购和库存',
  '  scenario_id: 2',
  '  scenario_name: 生产调度',
  'concepts:',
  '  - name: PurchaseRecord',
  '    title: 原材料采购记录',
  '    description: 一笔原材料采购单记录',
  '  - name: RawMaterial',
  '    title: 原材料',
  '    description: 原材料档案，表示生产所需的原材料',
  '  - name: Supplier',
  '    title: 供应商',
  '    description: 向企业供货的供应商档案',
  'functions:',
  '  - name: F1',
  '    title: 校验采购单位一致性',
  '    description: 函数内部实现说明',
  '    related_concepts: [PurchaseRecord]',
  '  - name: F2',
  '    title: 库存周转天数',
  '    related_concepts: [RawMaterial]',
  '  - name: F4',
  '    title: 供应商关联校验',
  '    related_concepts: [PurchaseRecord, Supplier]',
  'behaviors:',
  '  - name: B1',
  '    title: 创建采购单',
  '    op_type: command',
  '    related_concept: PurchaseRecord',
  '  - name: B2',
  '    title: 取消采购单',
  '    op_type: command',
  '    concept: PurchaseRecord',
  '  - name: Q1',
  '    title: 查询采购记录',
  '    op_type: query',
  '    concept: PurchaseRecord',
  '  - name: Q2',
  '    title: 查询原材料',
  '    op_type: query',
  '    concept: RawMaterial',
  '  - name: Q3',
  '    title: 查询供应商',
  '    op_type: query',
  '    concept: Supplier',
  'object_relations:',
  '  - name: uses',
  '    title: 使用',
  '    source: RawMaterial',
  '    target: PurchaseRecord',
  '  - name: supplied_by',
  '    title: 由供应商提供',
  '    source: PurchaseRecord',
  '    target: Supplier',
].join('\n');

const CONCEPT_ONLY_YAML = [
  'metadata:',
  '  ontology_id: 1',
  '  ontology_name: 原材料采购和库存',
  '  scenario_id: 2',
  '  scenario_name: 生产调度',
  'concepts:',
  '  - name: PurchaseRecord',
  '    title: 原材料采购记录',
  '    description: 一笔原材料采购单记录',
  '  - name: RawMaterial',
  '    title: 原材料',
  '    description: 原材料档案',
].join('\n');

function conceptsYaml(count: number): string {
  const lines = [
    'metadata:',
    '  ontology_id: 1',
    '  ontology_name: 原材料采购和库存',
    '  scenario_id: 2',
    '  scenario_name: 生产调度',
    'concepts:',
  ];
  for (let i = 1; i <= count; i++) {
    lines.push(`  - name: C${i}`);
    lines.push(`    title: 概念${i}`);
    lines.push(`    description: 概念${i}的描述`);
  }
  return lines.join('\n');
}

function makeSkill(name: string, description: string, ontologyId?: string): string {
  const metadata = ontologyId
    ? `metadata:\n  ontology_id: ${ontologyId}\n  ontology_name: 原材料采购和库存\n  scenario_id: 2\n  scenario_name: 生产调度\n`
    : '';
  return `---\nname: ${name}\ndescription: ${description}\n${metadata}---\n\n# ${name}\n`;
}

interface Fixture {
  root: string;
  dir: string;
}

function fixture(
  options: {
    skills?: Array<{ dir: string; name: string; description: string; ontologyId?: string }>;
    ontologyYaml?: string;
  } = {},
): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-focus-'));
  tmpDirs.push(root);
  const dir = agentDir(root, USER, AGENT);
  fs.mkdirSync(dir, { recursive: true });

  const skills = options.skills ?? [
    { dir: 'onto', name: 'onto-skill', description: '原材料采购和库存本体技能', ontologyId: '1' },
    { dir: 'plain', name: 'plain-skill', description: '普通技能' },
  ];
  for (const skill of skills) {
    const skillDir = path.join(dir, 'skills', skill.dir);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      makeSkill(skill.name, skill.description, skill.ontologyId),
      'utf8',
    );
  }
  const ontoDir = path.join(dir, 'ontology', '生产调度', '原材料采购和库存');
  fs.mkdirSync(ontoDir, { recursive: true });
  fs.writeFileSync(
    path.join(ontoDir, 'ontology.yaml'),
    options.ontologyYaml ?? ONTOLOGY_YAML,
    'utf8',
  );
  return { root, dir };
}

function input(overrides: Partial<IntentFocusInput> = {}): IntentFocusInput {
  return {
    userId: USER,
    agentName: AGENT,
    threadId: 't1',
    messageId: 'm-1',
    userInput: '帮我创建一笔原材料采购单',
    skip: false,
    ...overrides,
  };
}

function defaultScore(instructions: string): number {
  if (instructions.includes('原材料采购和库存本体技能')) return 0.9;
  if (instructions.includes('与概念「')) {
    if (instructions.includes('原材料采购记录')) return 0.9;
    if (instructions.includes('原材料：')) return 0.85;
    if (instructions.includes('供应商')) return 0.1;
    return 0.05;
  }
  return 0.05;
}

interface Call {
  state: string;
  questions: Record<string, { instructions: string }>;
}

function makeClient(score: (instructions: string) => number = defaultScore): {
  calls: Call[];
  decide: IntentFocusClient['decide'];
} {
  const calls: Call[] = [];
  const decide: IntentFocusClient['decide'] = async (state, questions) => {
    calls.push({ state, questions: questions as Call['questions'] });
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      scores[qid] = score((question as { instructions: string }).instructions);
    }
    return { ok: true, scores, model: 'laya-multilingual' };
  };
  return { calls, decide };
}

interface HarnessOptions {
  enabled?: boolean;
  configured?: boolean;
  config?: IntentFocusConfig;
  decide?: IntentFocusClient['decide'];
  withStore?: boolean;
  storeThrows?: boolean;
  depth?: number;
  logger?: {
    info: (obj: Record<string, unknown>, msg: string) => void;
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
  rewrite?: {
    enabled?: boolean;
    text?: string;
    history?: ReadonlyArray<{
      role: 'user' | 'assistant';
      content: string;
      status?: 'completed' | 'failed';
    }>;
    fail?: boolean;
  };
}

function harness(root: string, options: HarnessOptions = {}) {
  const records: IntentFocusRecordDraft[] = [];
  const defaultClient = makeClient();
  const client: IntentFocusClient = { decide: options.decide ?? defaultClient.decide };
  const runner = new IntentFocusRunner({
    root,
    ...(options.configured === false ? {} : { config: options.config ?? CONFIG }),
    ...(options.configured === false ? {} : { client }),
    ...(options.withStore === false
      ? {}
      : {
          store: {
            append: (_u: string, _a: string, _t: string, draft: IntentFocusRecordDraft) => {
              if (options.storeThrows) return Promise.reject(new Error('disk full'));
              records.push(draft);
              return Promise.resolve();
            },
          },
        }),
    isEnabled: () => options.enabled ?? true,
    getDepth: () => options.depth ?? 0,
    isRewriteEnabled: () => options.rewrite?.enabled === true,
    ...(options.rewrite
      ? {
          readHistory: () => options.rewrite!.history ?? [],
          rewriteLlm: {
            complete: async (req: { onUsage?: (usage: UsageInfo) => void }) => {
              if (options.rewrite!.fail) throw new Error('改写模型不可用');
              req.onUsage?.({ inputTokens: 11, outputTokens: 3 });
              return options.rewrite!.text ?? '改写后的意图';
            },
          },
        }
      : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    now: () => 1_000,
  });
  return { runner, records, calls: defaultClient.calls };
}

describe('开关、跳过与未配置', () => {
  it('开关关闭：不读取、不判定、不留档', async () => {
    const { root } = fixture();
    const client = makeClient();
    const { runner, records } = harness(root, { enabled: false, decide: client.decide });

    const result = await runner.judge(input());
    expect(result).toEqual({ prompt: '', toolTips: [], planEligible: false });
    expect(client.calls).toHaveLength(0);
    expect(records).toHaveLength(0);
  });

  it('预置动作入口：只留一条 skipped，且不调用判定', async () => {
    const { root } = fixture();
    const client = makeClient();
    const { runner, records } = harness(root, { decide: client.decide });

    await runner.judge(input({ skip: true }));
    expect(client.calls).toHaveLength(0);
    expect(records[0]).toMatchObject({
      disposition: 'skipped',
      reason: 'skip:preset_action',
      intent_focus_mode: 'non_llm',
    });
  });

  it('未配置：留档 unconfigured，不发起调用', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, { configured: false });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(records[0]).toMatchObject({
      disposition: 'unconfigured',
      reason: 'no_config',
      intent_focus_mode: 'non_llm',
    });
  });

  it('非本体技能：不参与候选与判定（与 LLM 模式一致）', async () => {
    const { root } = fixture({
      skills: [{ dir: 'plain', name: 'plain-skill', description: '普通技能' }],
      ontologyYaml: ONTOLOGY_YAML,
    });
    const client = makeClient();
    const { runner, records } = harness(root, { decide: client.decide });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(client.calls).toHaveLength(0);
    expect(records[0]).toMatchObject({
      disposition: 'empty',
      reason: 'no_focusable_skills',
      intent_focus_mode: 'non_llm',
    });
  });
});

describe('step1 / step2 空结果与早退', () => {
  it('没有任何技能：empty/no_skills，且不调用判定', async () => {
    const { root } = fixture({ skills: [] });
    const client = makeClient();
    const { runner, records } = harness(root, { decide: client.decide });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(client.calls).toHaveLength(0);
    expect(records[0]).toMatchObject({ disposition: 'empty', reason: 'no_skills' });
  });

  it('技能全部低于阈值：empty/below_threshold，不进入概念层', async () => {
    const { root } = fixture();
    const client = makeClient(() => 0.1);
    const { runner, records } = harness(root, { decide: client.decide });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(client.calls).toHaveLength(1);
    expect(records[0]).toMatchObject({
      disposition: 'empty',
      reason: 'below_threshold',
      intent_focus_mode: 'non_llm',
    });
    expect(records[0]!.skills.map((s) => ({ name: s.name, selected: s.selected }))).toEqual([
      { name: 'onto-skill', selected: false },
    ]);
  });

  it('本体无 concepts：empty/no_concept_candidates，不调用概念判定', async () => {
    const { root } = fixture({
      ontologyYaml: [
        'metadata:',
        '  ontology_id: 1',
        '  ontology_name: 原材料采购和库存',
        'behaviors:',
        '  - name: B1',
        '    title: 创建采购单',
        '    op_type: command',
        '    concept: PurchaseRecord',
      ].join('\n'),
    });
    const client = makeClient();
    const { runner, records } = harness(root, { decide: client.decide });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(client.calls).toHaveLength(1);
    expect(records[0]).toMatchObject({
      disposition: 'empty',
      reason: 'no_concept_candidates',
      intent_focus_mode: 'non_llm',
    });
    expect(records[0]!.behaviors).toEqual([]);
  });

  it('概念全部低于阈值：empty/below_threshold，行为/函数不再被单独判分', async () => {
    const { root } = fixture();
    const client = makeClient((text) => (text.includes('原材料采购和库存本体技能') ? 0.9 : 0.1));
    const { runner, records } = harness(root, { decide: client.decide });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(client.calls).toHaveLength(2);
    expect(records[0]).toMatchObject({
      disposition: 'empty',
      reason: 'below_threshold',
      intent_focus_mode: 'non_llm',
    });
    expect(records[0]!.skills[0]).toMatchObject({ name: 'onto-skill', selected: true });
    expect(records[0]!.concepts).toEqual([]);
    expect(records[0]!.behaviors).toEqual([]);
  });

  it('概念阈值严格大于：等于阈值不入', async () => {
    const { root } = fixture({ ontologyYaml: CONCEPT_ONLY_YAML });
    const client = makeClient((text) =>
      text.includes('原材料采购和库存本体技能') ? 0.9 : text.includes('原材料采购记录') ? 0.6 : 0.1,
    );
    const { runner, records } = harness(root, {
      decide: client.decide,
      config: { ...CONFIG, ontologyConceptThreshold: 0.6 },
    });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(records[0]).toMatchObject({ disposition: 'empty', reason: 'below_threshold' });
  });
});

describe('成功链路：概念 → 确定性行为/函数 → 发散', () => {
  it('技能 → 概念 → 确定性提取；行为/函数 score=null、概念保留判定分', async () => {
    const { root } = fixture();
    const client = makeClient();
    const { runner, records } = harness(root, {
      decide: client.decide,
    });
    const result = await runner.judge(input());

    // 仅技能 + 概念两批：行为/函数不再逐条判分
    expect(client.calls).toHaveLength(2);
    expect(Object.keys(client.calls[0]!.questions)).toHaveLength(1);
    expect(Object.keys(client.calls[1]!.questions)).toHaveLength(3);

    const [record] = records;
    expect(record).toMatchObject({
      disposition: 'focused',
      reason: null,
      intent_focus_mode: 'non_llm',
      model: 'laya-multilingual',
    });
    expect(record!.skills.map((s) => s.name)).toEqual(['onto-skill']);
    expect(record!.behaviors.map((b) => b.name)).toEqual(['B1', 'B2', 'Q1', 'Q2', 'Q3']);
    expect(record!.behaviors.filter((b) => b.origin === 'judged').map((b) => b.name)).toEqual([
      'B1',
      'B2',
      'Q1',
      'Q2',
    ]);
    expect(record!.behaviors.find((b) => b.name === 'Q3')?.origin).toBe('rule');
    expect(record!.behaviors.every((b) => b.score === null)).toBe(true);
    expect(record!.functions.map((f) => f.name)).toEqual(['F1', 'F2', 'F4']);
    expect(record!.functions.every((f) => f.score === null)).toBe(true);
    expect(record!.concepts.map((c) => ({ name: c.name, score: c.score }))).toEqual([
      { name: 'PurchaseRecord', score: 0.9 },
      { name: 'RawMaterial', score: 0.85 },
    ]);
    expect(record!.layers?.objects.map((o) => o.name)).toEqual(['PurchaseRecord', 'RawMaterial']);
    expect(result.prompt).toContain('创建采购单');
    expect(result.prompt).toContain('校验采购单位一致性');
    expect(result.planEligible).toBe(true);
  });

  it('仅概念级聚焦：概念非空但无关联行为/函数，只追加概念提示、不发散、不可规划', async () => {
    const { root } = fixture({ ontologyYaml: CONCEPT_ONLY_YAML });
    const client = makeClient();
    const logs: Array<{ obj: Record<string, unknown>; msg: string }> = [];
    const { runner, records } = harness(root, {
      decide: client.decide,
      depth: 1,
      logger: {
        info: (obj, msg) => logs.push({ obj, msg }),
        warn: () => undefined,
      },
    });
    const result = await runner.judge(input());

    expect(result.toolTips).toEqual([]);
    expect(result.planEligible).toBe(false);
    expect(result.prompt.startsWith(CONCEPT_ONLY_PROMPT_PREFIX)).toBe(true);
    expect(result.prompt).toContain('原材料采购记录');
    expect(result.prompt).not.toContain('写行为');
    expect(result.prompt).not.toContain('图路径');

    const [record] = records;
    expect(record).toMatchObject({
      disposition: 'focused',
      reason: null,
      intent_focus_mode: 'non_llm',
    });
    expect(record!.concepts).toHaveLength(2);
    expect(record!.behaviors).toEqual([]);
    expect(record!.functions).toEqual([]);
    expect(record!.layers?.capabilities).toEqual([]);
    const doneLog = logs.find((entry) => entry.obj.event === 'intent-focus.done');
    expect(doneLog?.obj).toMatchObject({ concept_only: true, intent_focus_mode: 'non_llm' });
  });

  it('行为无 concept 时确定性提取为空 → 仍走仅概念级聚焦', async () => {
    const { root } = fixture({
      ontologyYaml: [
        'metadata:',
        '  ontology_id: 1',
        '  ontology_name: 原材料采购和库存',
        'concepts:',
        '  - name: PurchaseRecord',
        '    title: 原材料采购记录',
        '    description: 一笔原材料采购单记录',
        'behaviors:',
        '  - name: B1',
        '    title: 创建采购单',
        '    op_type: command',
      ].join('\n'),
    });
    const { runner, records } = harness(root);
    const result = await runner.judge(input());
    expect(result.prompt.startsWith(CONCEPT_ONLY_PROMPT_PREFIX)).toBe(true);
    expect(records[0]!.behaviors).toEqual([]);
    expect(records[0]).toMatchObject({ disposition: 'focused', reason: null });
  });
});

describe('042：与 LLM 模式对齐的数量上限', () => {
  it('技能最多选 3 个：超出的高分技能标记 cap_exceeded', async () => {
    const skills = [1, 2, 3, 4].map((i) => ({
      dir: `s${i}`,
      name: `onto-${i}`,
      description: `本体技能${i}`,
      ontologyId: '1',
    }));
    const { root } = fixture({ skills, ontologyYaml: ONTOLOGY_YAML });
    const { runner, records } = harness(root, {
      decide: makeClient(() => 0.9).decide,
    });
    await runner.judge(input());
    const skillRecords = records[0]!.skills;
    expect(skillRecords).toHaveLength(4);
    expect(skillRecords.map((s) => s.selected)).toEqual([true, true, true, false]);
    expect(skillRecords[3]).toMatchObject({ selected: false, reason: 'cap_exceeded' });
  });

  it('概念最多选 10 个：按分数降序、同分按本体原序截断', async () => {
    const { root } = fixture({
      skills: [
        {
          dir: 'onto',
          name: 'onto-skill',
          description: '原材料采购和库存本体技能',
          ontologyId: '1',
        },
      ],
      ontologyYaml: conceptsYaml(12),
    });
    const client = makeClient((text) =>
      text.includes('与概念「') || text.includes('本体技能') ? 0.9 : 0.1,
    );
    const { runner, records } = harness(root, { decide: client.decide });
    await runner.judge(input());
    expect(records[0]!.concepts.map((c) => c.name)).toEqual(
      Array.from({ length: 10 }, (_, i) => `C${i + 1}`),
    );
  });
});

describe('042：发散、三层与规划资格', () => {
  it('depth=0 不发散；depth=1 上下游发散进记录与提示，下游进卡片', async () => {
    const { root } = fixture();
    const onlyPurchase = makeClient((text) => {
      if (text.includes('原材料采购和库存本体技能')) return 0.9;
      if (text.includes('原材料采购记录')) return 0.9;
      if (text.includes('与概念「')) return 0.1;
      return 0.1;
    });

    const shallow = harness(root, { decide: onlyPurchase.decide, depth: 0 });
    const shallowResult = await shallow.runner.judge(input());
    expect(shallow.records[0]!.behaviors.filter((b) => b.direction === 'upstream')).toEqual([]);
    expect(
      shallow.records[0]!.tool_tip_behaviors.filter((b) => b.direction === 'downstream'),
    ).toEqual([]);
    expect(shallow.records[0]!.concepts.map((c) => c.name)).toEqual(['PurchaseRecord']);
    expect(shallowResult.prompt).not.toContain('图路径');

    const deepClient = makeClient((text) => {
      if (text.includes('原材料采购和库存本体技能')) return 0.9;
      if (text.includes('原材料采购记录')) return 0.9;
      if (text.includes('与概念「')) return 0.1;
      return 0.1;
    });
    const deep = harness(root, { decide: deepClient.decide, depth: 1 });
    const deepResult = await deep.runner.judge(input());
    const record = deep.records[0]!;
    expect(record.behaviors.filter((b) => b.direction === 'upstream').map((b) => b.name)).toEqual([
      'Q2',
    ]);
    expect(
      record.tool_tip_behaviors.filter((b) => b.direction === 'downstream').map((b) => b.name),
    ).toEqual(['Q3']);
    expect(record.concepts.map((c) => ({ name: c.name, direction: c.direction }))).toEqual([
      { name: 'PurchaseRecord', direction: 'self' },
      { name: 'RawMaterial', direction: 'upstream' },
    ]);
    expect(deepResult.prompt).toContain('图路径');
    expect(deepResult.toolTips.map((tip) => tip.name)).toContain('Q3');
    expect(deepResult.planEligible).toBe(true);
  });
});

describe('042：分批、部分降级与失败', () => {
  it('技能超过单批 32 题拆两批，候选按 max_skills 截断', async () => {
    const skills = Array.from({ length: 41 }, (_, i) => ({
      dir: `s${i}`,
      name: `onto-${i}`,
      description: `本体技能${i}`,
      ontologyId: '1',
    }));
    const { root } = fixture({ skills, ontologyYaml: ONTOLOGY_YAML });
    const client = makeClient((text) => (text.includes('本体技能') ? 0.9 : 0.05));
    const { runner, records } = harness(root, {
      decide: client.decide,
      config: { ...CONFIG, maxSkills: 40 },
    });
    await runner.judge(input());
    // 41 个技能截断到 40 → 2 批技能 + 1 批概念
    expect(client.calls.filter((call) => Object.keys(call.questions).length > 0)).toHaveLength(3);
    expect(records[0]!.skills).toHaveLength(40);
    expect(records[0]!.truncated).toBe(true);
  });

  it('技能全批失败：degraded + 空串，不进入概念层', async () => {
    const { root } = fixture();
    const calls: Call[] = [];
    const decide: IntentFocusClient['decide'] = async (state, questions) => {
      calls.push({ state, questions: questions as Call['questions'] });
      return { ok: false, reason: 'timeout', message: '超时' } as LayaDecideResult;
    };
    const { runner, records } = harness(root, { decide });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(calls).toHaveLength(1);
    expect(records[0]).toMatchObject({
      disposition: 'degraded',
      reason: 'timeout',
      intent_focus_mode: 'non_llm',
    });
  });

  it('概念全批失败：degraded，保留已选技能，错误归因到 concept', async () => {
    const { root } = fixture();
    const decide: IntentFocusClient['decide'] = async (_state, questions) => {
      if (
        Object.values(questions).some((q) =>
          (q as { instructions: string }).instructions.includes('本体技能'),
        )
      ) {
        const scores: Record<string, number> = {};
        for (const qid of Object.keys(questions)) scores[qid] = 0.9;
        return { ok: true, scores, model: 'laya' };
      }
      return { ok: false, reason: 'timeout', message: '超时' };
    };
    const warns: Array<{ obj: Record<string, unknown> }> = [];
    const { runner, records } = harness(root, {
      decide,
      logger: { info: () => undefined, warn: (obj) => warns.push({ obj }) },
    });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(records[0]).toMatchObject({
      disposition: 'degraded',
      reason: 'timeout',
      intent_focus_mode: 'non_llm',
    });
    expect(records[0]!.skills.some((s) => s.selected)).toBe(true);
    expect(records[0]!.error).toContain('batch_0:timeout');
    const degraded = warns.filter((w) => w.obj.event === 'intent-focus.degraded');
    expect(degraded.some((w) => w.obj.stage === 'concept')).toBe(true);
  });

  it('概念部分批次失败：继续用剩余结果聚焦并在 error 留痕', async () => {
    const { root } = fixture({
      skills: [
        {
          dir: 'onto',
          name: 'onto-skill',
          description: '原材料采购和库存本体技能',
          ontologyId: '1',
        },
      ],
      ontologyYaml: conceptsYaml(40),
    });
    let conceptCall = 0;
    const decide: IntentFocusClient['decide'] = async (_state, questions) => {
      const instructions = Object.values(questions).map(
        (q) => (q as { instructions: string }).instructions,
      );
      if (instructions.some((text) => text.includes('本体技能'))) {
        const scores: Record<string, number> = {};
        for (const qid of Object.keys(questions)) scores[qid] = 0.9;
        return { ok: true, scores, model: 'laya' };
      }
      conceptCall += 1;
      if (conceptCall === 1) {
        return { ok: false, reason: 'timeout', message: '超时' };
      }
      const scores: Record<string, number> = {};
      for (const qid of Object.keys(questions)) scores[qid] = 0.9;
      return { ok: true, scores, model: 'laya' };
    };
    const { runner, records } = harness(root, { decide });
    const result = await runner.judge(input());
    expect(result.prompt.startsWith(CONCEPT_ONLY_PROMPT_PREFIX)).toBe(true);
    expect(records[0]!.concepts.map((c) => c.title)).toEqual(
      Array.from({ length: 8 }, (_, i) => `概念${i + 33}`),
    );
    expect(records[0]!.error).toContain('batch_0:timeout');
    expect(records[0]!.disposition).toBe('focused');
  });

  it('判定抛错按 network 降级，不冒泡', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, {
      decide: async () => {
        throw new Error('boom');
      },
    });
    const result = await runner.judge(input());
    expect(result.prompt).toBe('');
    expect(records[0]).toMatchObject({ disposition: 'degraded', reason: 'network' });
    expect(records[0]!.error).toContain('batch_0:network');
  });

  it('记录写入抛错 / 未装配存储：不影响返回结果', async () => {
    const { root } = fixture();
    const { runner: throwingRunner } = harness(root, { storeThrows: true });
    const r1 = await throwingRunner.judge(input());
    expect(r1.prompt).toContain('创建采购单');
    const { runner: noStoreRunner } = harness(root, { withStore: false });
    const r2 = await noStoreRunner.judge(input());
    expect(r2.prompt).toContain('创建采购单');
  });
});

describe('027 改写 / 031 清理 / 日志 / 性能口径', () => {
  it('改写成功后：技能与概念判定用改写文本，留档 input 仍是原文', async () => {
    const { root } = fixture();
    const states: string[] = [];
    const base = makeClient();
    const { runner, records } = harness(root, {
      rewrite: { enabled: true, text: '帮我创建一笔原材料采购单', history: ONE_TURN },
      decide: async (state, questions) => {
        states.push(state);
        return base.decide(state, questions);
      },
    });
    await runner.judge(input({ userInput: KEYWORD_INPUT }));
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((state) => state === '帮我创建一笔原材料采购单')).toBe(true);
    expect(records[0]).toMatchObject({
      disposition: 'focused',
      input: KEYWORD_INPUT,
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '帮我创建一笔原材料采购单',
      rewrite_reason: null,
    });
  });

  it('改写失败：判定退回原文，仍然完成聚焦', async () => {
    const { root } = fixture();
    const states: string[] = [];
    const base = makeClient();
    const { runner, records } = harness(root, {
      rewrite: { enabled: true, fail: true, history: ONE_TURN },
      decide: async (state, questions) => {
        states.push(state);
        return base.decide(state, questions);
      },
    });
    const result = await runner.judge(input({ userInput: KEYWORD_INPUT }));
    expect(result.prompt).toContain('创建采购单');
    expect(states.every((state) => state === KEYWORD_INPUT)).toBe(true);
    expect(records[0]).toMatchObject({
      disposition: 'focused',
      rewrite_reason: 'llm_failed',
    });
  });

  it('改写 LLM 的 token 用量经 onUsage 上报', async () => {
    const { root } = fixture();
    const usages: UsageInfo[] = [];
    const { runner } = harness(root, {
      rewrite: { enabled: true, text: '帮我创建一笔原材料采购单', history: ONE_TURN },
    });
    await runner.judge(input({ userInput: KEYWORD_INPUT, onUsage: (usage) => usages.push(usage) }));
    expect(usages).toEqual([{ inputTokens: 11, outputTokens: 3 }]);
  });

  it('超长输入：记录 input_truncated=true 且取尾部，判定收到截断文本', async () => {
    const { root } = fixture();
    const states: string[] = [];
    const base = makeClient();
    const { runner, records } = harness(root, {
      decide: async (state, questions) => {
        states.push(state);
        return base.decide(state, questions);
      },
    });
    await runner.judge(input({ userInput: `${'材料'.repeat(300)}创建采购单` }));
    expect(records[0]!.input_truncated).toBe(true);
    expect(records[0]!.input.endsWith('创建采购单')).toBe(true);
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((state) => state.length <= 200 && state.endsWith('创建采购单'))).toBe(true);
  });

  it('日志：done / empty / degraded 都带 intent_focus_mode=non_llm', async () => {
    const { root } = fixture();
    const logs: Array<Record<string, unknown>> = [];
    const logger = {
      info: (obj: Record<string, unknown>) => logs.push(obj),
      warn: (obj: Record<string, unknown>) => logs.push(obj),
    };
    const ok = harness(root, { logger });
    await ok.runner.judge(input());
    expect(
      logs.some(
        (entry) => entry.event === 'intent-focus.done' && entry.intent_focus_mode === 'non_llm',
      ),
    ).toBe(true);

    logs.length = 0;
    const empty = harness(root, { logger, decide: makeClient(() => 0.1).decide });
    await empty.runner.judge(input());
    expect(
      logs.some(
        (entry) => entry.event === 'intent-focus.done' && entry.reason === 'below_threshold',
      ),
    ).toBe(true);

    logs.length = 0;
    const failed = harness(root, {
      logger,
      decide: async () => ({ ok: false, reason: 'network', message: 'x' }),
    });
    await failed.runner.judge(input());
    expect(
      logs.some(
        (entry) => entry.event === 'intent-focus.degraded' && entry.intent_focus_mode === 'non_llm',
      ),
    ).toBe(true);
  });

  it('系统侧聚焦耗时：不再包含澄清挂起与行为/函数逐条判分', async () => {
    const { root } = fixture();
    const client = makeClient();
    const { runner } = harness(root, { decide: client.decide });
    await runner.judge(input());
    expect(client.calls).toHaveLength(2);
  });
});
