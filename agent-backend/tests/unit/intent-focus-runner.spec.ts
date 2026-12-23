import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntentFocusConfig } from '../../src/config.js';
import { agentDir } from '../../src/domain/dirs.js';
import {
  IntentFocusRunner,
  type IntentFocusClient,
  type IntentFocusInput,
} from '../../src/domain/intent-focus/runner.js';
import type { IntentFocusRecordDraft } from '../../src/domain/intent-focus/store.js';
import type {
  ClarificationOutcome,
  ClarificationRequestInput,
} from '../../src/domain/interaction-gate.js';
import type { UsageInfo } from '../../src/types.js';

const USER = 'u1';
const AGENT = '生产计划助手';

const CONFIG: IntentFocusConfig = {
  baseUrl: 'http://laya:8000',
  model: 'laya-multilingual',
  apiKey: 'k',
  timeoutMs: 10_000,
  skillThreshold: 0.6,
  ontologyBehaviorThreshold: 0.6,
  ontologyFunctionThreshold: 0.6,
  maxSkills: 32,
  maxCapabilities: 96,
  rewriteKeywords: ['上述', '它'],
  rewriteTimeoutMs: 5000,
};

/** 027：含关键词的输入（关键词未命中时不会改写） */
const KEYWORD_INPUT = '请根据上述结果分析';
/** 027：一组完整问答轮（首轮不判，改写必须有历史） */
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
  'functions:',
  '  - name: F1',
  '    title: 校验采购单位一致性',
  'behaviors:',
  '  - name: B1',
  '    title: 创建采购单',
  '    op_type: command',
  '  - name: B2',
  '    title: 取消采购单',
  '    op_type: command',
  '  - name: Q1',
  '    title: 查询采购记录',
  '    op_type: query',
  '  - name: Q2',
  '    title: 查询原材料',
  '    op_type: query',
  'rules:',
  '  - behavior: B1',
  '    data_supplements: [Q1, Q2]',
  '  - behavior: Q1',
  '    data_supplements: [Q2]',
].join('\n');

/** 031：带对象与函数关联概念的本体——用于验证「选中函数补取数行为」 */
const OBJECT_ONTOLOGY_YAML = [
  'metadata:',
  '  ontology_id: 1',
  '  ontology_name: 原材料采购和库存',
  '  scenario_id: 2',
  '  scenario_name: 生产调度',
  'concepts:',
  '  - name: PurchaseRecord',
  '    title: 原材料采购记录',
  'functions:',
  '  - name: F1',
  '    title: 校验采购单位一致性',
  '    related_concepts: [PurchaseRecord]',
  'behaviors:',
  '  - name: B1',
  '    title: 创建采购单',
  '    op_type: command',
  '    related_concept: PurchaseRecord',
  '  - name: Q1',
  '    title: 查询采购记录',
  '    op_type: query',
  '    related_concept: PurchaseRecord',
].join('\n');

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

function fixture(options: {
  skills?: Array<{ dir: string; name: string; description: string; ontologyId?: string }>;
  ontology?: boolean;
  duplicateOntology?: boolean;
  ontologyYaml?: string;
} = {}): Fixture {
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
  if (options.ontology !== false) {
    const ontoDir = path.join(dir, 'ontology', '生产调度', '原材料采购和库存');
    fs.mkdirSync(ontoDir, { recursive: true });
    fs.writeFileSync(
      path.join(ontoDir, 'ontology.yaml'),
      options.ontologyYaml ?? ONTOLOGY_YAML,
      'utf8',
    );
  }
  if (options.duplicateOntology) {
    const copyDir = path.join(dir, 'ontology', '生产调度', '原材料采购和库存副本');
    fs.mkdirSync(copyDir, { recursive: true });
    fs.writeFileSync(path.join(copyDir, 'ontology.yaml'), ONTOLOGY_YAML, 'utf8');
  }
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

function scoreOf(instructions: string): number {
  if (instructions.includes('原材料采购和库存本体技能')) return 0.9;
  if (instructions.includes('普通技能')) return 0.3;
  if (instructions.includes('创建采购单')) return 0.9;
  if (instructions.includes('取消采购单')) return 0.1;
  if (instructions.includes('查询采购记录')) return 0.05;
  if (instructions.includes('查询原材料')) return 0.05;
  if (instructions.includes('校验采购单位一致性')) return 0.7;
  return 0.05;
}

interface HarnessOptions {
  enabled?: boolean;
  configured?: boolean;
  config?: IntentFocusConfig;
  decide?: IntentFocusClient['decide'];
  withStore?: boolean;
  storeThrows?: boolean;
  depth?: number;
  gate?: {
    requestClarification(input: ClarificationRequestInput): Promise<ClarificationOutcome>;
  };
  logger?: { info: (obj: Record<string, unknown>, msg: string) => void; warn: (obj: Record<string, unknown>, msg: string) => void };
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
  const defaultDecide: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      scores[qid] = scoreOf((question as { instructions: string }).instructions);
    }
    return { ok: true, scores, model: 'laya-multilingual' };
  };
  const client: IntentFocusClient = { decide: options.decide ?? defaultDecide };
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
    ...(options.gate ? { gate: options.gate } : {}),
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
  return { runner, records, client };
}

describe('开关、跳过与未配置', () => {
  it('开关关闭：不读取、不判定、不留档', async () => {
    const { root } = fixture();
    const { runner, records, client } = harness(root, { enabled: false });
    const spy = vi.spyOn(client, 'decide');
    await expect(runner.judge(input())).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
    expect(spy).not.toHaveBeenCalled();
    expect(records).toHaveLength(0);
  });

  it('预置动作入口：只留一条 skipped，且不调用判定', async () => {
    const { root } = fixture();
    const { runner, records, client } = harness(root);
    const spy = vi.spyOn(client, 'decide');
    await expect(runner.judge(input({ skip: true }))).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
    expect(spy).not.toHaveBeenCalled();
    expect(records).toHaveLength(1);
    expect(records[0]!.disposition).toBe('skipped');
    expect(records[0]!.prompt).toBe('');
  });

  it('跳过优先于未配置', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, { configured: false });
    await runner.judge(input({ skip: true }));
    expect(records[0]!.disposition).toBe('skipped');
  });

  it('未配置：留档 unconfigured，不发起调用', async () => {
    const { root } = fixture();
    const { runner, records, client } = harness(root, { configured: false });
    const spy = vi.spyOn(client, 'decide');
    await expect(runner.judge(input())).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
    expect(spy).not.toHaveBeenCalled();
    expect(records[0]!.disposition).toBe('unconfigured');
    expect(records[0]!.reason).toBe('no_config');
  });
});

describe('空结果', () => {
  it('没有任何技能：empty/no_skills，且不调用判定', async () => {
    const { root } = fixture({ skills: [] });
    const { runner, records, client } = harness(root);
    const spy = vi.spyOn(client, 'decide');
    await runner.judge(input());
    expect(spy).not.toHaveBeenCalled();
    expect(records[0]!.disposition).toBe('empty');
    expect(records[0]!.reason).toBe('no_skills');
  });

  it('本体未物化：empty/no_focusable_skills，技能决策记原因', async () => {
    const { root } = fixture({
      skills: [{ dir: 'orphan', name: 'orphan-skill', description: '孤儿本体技能', ontologyId: '404' }],
      ontology: false,
    });
    const { runner, records, client } = harness(root);
    const spy = vi.spyOn(client, 'decide');
    await runner.judge(input());
    expect(spy).not.toHaveBeenCalled();
    expect(records[0]!.disposition).toBe('empty');
    expect(records[0]!.reason).toBe('no_focusable_skills');
    expect(records[0]!.skills[0]!.reason).toBe('no_matching_ontology');
  });

  it('全部低于阈值：empty/below_threshold', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, {
      decide: async () => ({ ok: true, scores: { s1: 0.3, s2: 0.2 }, model: 'm' }),
    });
    await expect(runner.judge(input())).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
    expect(records[0]!.disposition).toBe('empty');
    expect(records[0]!.reason).toBe('below_threshold');
  });
});

describe('成功链路', () => {
  it('技能 + 行为 + 函数：函数进提示但不进卡片（FR-069 回归）', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root);
    const { prompt, toolTips } = await runner.judge(input());

    expect(prompt).toBe(
      `${FOCUS_PREFIX}\n` +
        '技能 onto-skill → 本体 原材料采购和库存（ontology_id=1）\n\n' +
        '· 写行为：创建采购单 B1\n\n' +
        '· 函数：校验采购单位一致性 F1',
    );
    // 卡片候选范围＝入选行为（顺序沿判定结果，字段原样透传）；函数 F1 不得出现
    expect(toolTips).toEqual([
      { name: 'B1', title: '创建采购单', ontology_id: '1', ontology_name: '原材料采购和库存' },
    ]);
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record.disposition).toBe('focused');
    expect(record.batches).toBe(2);
    expect(record.candidates).toBe(2 + 5);
    expect(record.behaviors.map((item) => item.name)).toEqual(['B1']);
    expect(record.functions).toEqual([
      {
        name: 'F1',
        title: '校验采购单位一致性',
        ontology_id: '1',
        ontology_name: '原材料采购和库存',
        score: 0.7,
        related_concepts: [],
      },
    ]);
    expect(record.tool_tip_behaviors.map((item) => item.name)).toEqual(['B1']);
    expect(record).not.toHaveProperty('data_supplements');
    expect(record.prompt).toBe(prompt);
  });

  it('同一 ontology_id 物化成多份文件：提示里只出现一组本体字段', async () => {
    const { root } = fixture({ duplicateOntology: true });
    const { runner } = harness(root);
    const { prompt } = await runner.judge(input());
    expect(prompt.match(/ontology_id=/g)).toHaveLength(1);
    expect(prompt.match(/本体 原材料采购和库存/g)).toHaveLength(1);
  });

  it('规则不再补入低于阈值的行为：Q1/Q2 得分 0.05，仍不出现', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root);
    await runner.judge(input());
    const names = records[0]!.behaviors.map((item) => item.name);
    expect(names).toEqual(['B1']);
    expect(names).not.toContain('Q1');
    expect(names).not.toContain('Q2');
  });

  it('本体只有技能、没有能力：提示只有技能段，仍算 focused', async () => {
    const { root } = fixture({
      skills: [{ dir: 'plain', name: 'plain-skill', description: '普通技能' }],
      ontology: false,
    });
    const { runner, records } = harness(root, {
      decide: async (_state, questions) => {
        const scores: Record<string, number> = {};
        for (const qid of Object.keys(questions)) scores[qid] = 0.9;
        return { ok: true, scores, model: 'm' };
      },
    });
    const { prompt, toolTips } = await runner.judge(input());
    expect(prompt).toContain('技能 plain-skill（非本体技能）');
    expect(prompt).not.toContain('→ 本体');
    expect(prompt).not.toContain('ontology_id');
    expect(toolTips).toEqual([]);
    expect(records[0]!.disposition).toBe('focused');
  });

  it('超长输入：记录 input_truncated=true 且取尾部', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root);
    await runner.judge(input({ userInput: `${'材料'.repeat(300)}创建采购单` }));
    expect(records[0]!.input_truncated).toBe(true);
    expect(records[0]!.input.endsWith('创建采购单')).toBe(true);
  });
});

const FOCUS_ONTOLOGY_YAML = [
  'metadata:',
  '  ontology_id: 7',
  '  ontology_name: 原材料采购和库存',
  '  scenario_id: 2',
  '  scenario_name: 生产调度',
  'concepts:',
  '  - name: RawMaterial',
  '    title: 原材料',
  '  - name: RawMaterialInventory',
  '    title: 原材料库存',
  '  - name: PurchaseRecord',
  '    title: 原材料采购记录',
  'object_relations:',
  '  - name: HasRawInventory',
  '    source: RawMaterial',
  '    target: RawMaterialInventory',
  '    cardinality: 1:1',
  '    relation_type: [Functional, InverseFunctional]',
  '  - name: RecordsRawMaterial',
  '    source: PurchaseRecord',
  '    target: RawMaterial',
  '    cardinality: N:1',
  '    relation_type: [Functional]',
  'behaviors:',
  '  - name: QueryInventory',
  '    title: 查询原材料库存信息',
  '    op_type: query',
  '    related_concept: RawMaterialInventory',
  '  - name: QueryRawMaterials',
  '    title: 查询原材料基本信息',
  '    op_type: query',
  '    related_concept: RawMaterial',
  '  - name: CreatePurchaseRecord',
  '    title: 创建原材料采购单',
  '    op_type: command',
  '    related_concept: PurchaseRecord',
].join('\n');

const FOCUS_PREFIX = '［聚焦参考］以下为背景知识，不是工具清单；工具调用仍以工具清单为准。';

function focusFixture(): Fixture {
  return fixture({
    skills: [
      { dir: 'inv', name: 'inventory-skill', description: '库存本体技能', ontologyId: '7' },
    ],
    ontologyYaml: FOCUS_ONTOLOGY_YAML,
  });
}

function focusDecide(allow: readonly string[]): IntentFocusClient['decide'] {
  return async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      const text = (question as { instructions: string }).instructions;
      if (text.includes('库存本体技能')) scores[qid] = 0.9;
      else if (allow.some((keyword) => text.includes(keyword))) scores[qid] = 0.9;
      else scores[qid] = 0.05;
    }
    return { ok: true, scores, model: 'm' };
  };
}

describe('聚焦阶数（019）', () => {
  it('阶数 0：只有直接命中的概念与行为，卡片也只有直接命中', async () => {
    const { root } = focusFixture();
    const { runner, records } = harness(root, { decide: focusDecide(['查询原材料库存信息']) });
    const { prompt, toolTips } = await runner.judge(input());

    expect(prompt).toBe(
      `${FOCUS_PREFIX}\n技能 inventory-skill → 本体 原材料采购和库存（ontology_id=7）\n\n` +
        '对象 原材料库存（RawMaterialInventory）\n' +
        '· 读行为：查询原材料库存信息 QueryInventory',
    );
    expect(toolTips).toEqual([
      { name: 'QueryInventory', title: '查询原材料库存信息', ontology_id: '7', ontology_name: '原材料采购和库存' },
    ]);
    expect(records[0]!.depth).toBe(0);
    expect(records[0]!.concepts.map((item) => [item.name, item.origin, item.hop])).toEqual([
      ['RawMaterialInventory', 'judged', 0],
    ]);
    expect(records[0]!.behaviors.map((item) => item.name)).toEqual(['QueryInventory']);
    expect(records[0]!.tool_tip_behaviors.map((item) => item.name)).toEqual(['QueryInventory']);
  });

  it('阶数 1：上游发散只进提示（一条五元组），卡片保持直接命中', async () => {
    const { root } = focusFixture();
    const { runner, records } = harness(root, {
      decide: focusDecide(['查询原材料库存信息']),
      depth: 1,
    });
    const { prompt, toolTips } = await runner.judge(input());

    expect(prompt).toContain(
      '查询原材料库存信息 QueryInventory @RawMaterialInventory ' +
        '←〔HasRawInventory〕— RawMaterial → 查询原材料基本信息 QueryRawMaterials',
    );
    expect(prompt).not.toContain('关联概念：');
    expect(prompt).not.toContain('上游概念：');
    expect(prompt).not.toContain('上游参考：');
    expect(toolTips.map((item) => item.name)).toEqual(['QueryInventory']);

    const record = records[0]!;
    expect(record.depth).toBe(1);
    expect(record.concepts.map((item) => [item.name, item.origin, item.hop])).toEqual([
      ['RawMaterialInventory', 'judged', 0],
      ['RawMaterial', 'judged', 1],
    ]);
    expect(record.behaviors.map((item) => [item.name, item.origin, item.score])).toEqual([
      ['QueryInventory', 'judged', 0.9],
      ['QueryRawMaterials', 'judged', null],
    ]);
    expect(record.tool_tip_behaviors.map((item) => item.name)).toEqual(['QueryInventory']);
  });

  it('阶数 1：下游发散只进卡片（含写行为），提示不多一行', async () => {
    const { root } = focusFixture();
    const { runner, records } = harness(root, {
      decide: focusDecide(['查询原材料库存信息', '查询原材料基本信息']),
      depth: 1,
    });
    const { prompt, toolTips } = await runner.judge(input());

    expect(prompt).toContain(
      '查询原材料库存信息 QueryInventory @RawMaterialInventory ' +
        '←〔HasRawInventory〕— RawMaterial → 查询原材料基本信息 QueryRawMaterials',
    );

    expect(toolTips.map((item) => item.name)).toEqual([
      'QueryInventory',
      'QueryRawMaterials',
      'CreatePurchaseRecord',
    ]);
    const record = records[0]!;
    expect(record.behaviors.map((item) => item.name)).toEqual(['QueryInventory', 'QueryRawMaterials']);
    expect(
      record.tool_tip_behaviors.map((item) => [
        item.name,
        item.origin,
        item.score,
        item.via_concept,
        item.from_concept,
      ]),
    ).toEqual([
      ['QueryInventory', 'judged', 0.9, 'RawMaterialInventory', null],
      ['QueryRawMaterials', 'judged', 0.9, 'RawMaterial', null],
      // 下游：via_concept 是终点（采购单），from_concept 才说明"因为问的是原材料"
      ['CreatePurchaseRecord', 'judged', null, 'PurchaseRecord', 'RawMaterial'],
    ]);
  });
});

describe('取数行为作为发散起点（031 FR-034）', () => {
  const CONCEPT_QUERY_ONTOLOGY_YAML = [
    'metadata:',
    '  ontology_id: 7',
    '  ontology_name: 原材料采购和库存',
    '  scenario_id: 2',
    '  scenario_name: 生产调度',
    'concepts:',
    '  - name: PurchaseRecord',
    '    title: 原材料采购记录',
    '  - name: RawMaterial',
    '    title: 原材料',
    'object_relations:',
    '  - name: RecordsRawMaterial',
    '    source: PurchaseRecord',
    '    target: RawMaterial',
    '    cardinality: N:1',
    '    relation_type: [Functional]',
    'functions:',
    '  - name: CheckUnit',
    '    title: 校验采购单位一致性',
    '    related_concepts: [PurchaseRecord]',
    'behaviors:',
    '  - name: QueryPurchaseRecords',
    '    title: 查询原材料采购记录',
    '    op_type: query',
    '    related_concept: PurchaseRecord',
    '  - name: QueryRawMaterials',
    '    title: 查询原材料基本信息',
    '    op_type: query',
    '    related_concept: RawMaterial',
  ].join('\n');

  /** 只命中函数：派生出的取数行为是唯一的发散起点 */
  const functionOnlyDecide: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      const text = (question as { instructions: string }).instructions;
      if (text.includes('库存本体技能')) scores[qid] = 0.9;
      else if (text.includes('校验采购单位一致性')) scores[qid] = 0.9;
      else scores[qid] = 0.05;
    }
    return { ok: true, scores, model: 'm' };
  };

  function conceptQueryFixture(): Fixture {
    return fixture({
      skills: [
        { dir: 'inv', name: 'inventory-skill', description: '库存本体技能', ontologyId: '7' },
      ],
      ontologyYaml: CONCEPT_QUERY_ONTOLOGY_YAML,
    });
  }

  it('函数派生的取数行为纳入起点：其对象与上游发散均出现在留档里', async () => {
    const { root } = conceptQueryFixture();
    const { runner, records } = harness(root, { decide: functionOnlyDecide, depth: 1 });

    await runner.judge(input());

    const record = records[0]!;
    expect(record.layers?.capabilities.map((entry) => [entry.name, entry.origin])).toEqual([
      ['QueryPurchaseRecords', 'rule'],
      ['CheckUnit', 'judged'],
    ]);
    // 起点对象记作直接命中概念，随后沿 PurchaseRecord → RawMaterial 上游发散
    expect(record.concepts.map((item) => [item.name, item.origin, item.hop])).toEqual([
      ['PurchaseRecord', 'judged', 0],
      ['RawMaterial', 'judged', 1],
    ]);
    expect(record.behaviors.map((item) => [item.name, item.origin, item.via_concept])).toEqual([
      ['QueryPurchaseRecords', 'rule', 'PurchaseRecord'],
      ['QueryRawMaterials', 'judged', 'RawMaterial'],
    ]);
  });

  it('阶数 0：取数行为只作三层条目，不发起发散', async () => {
    const { root } = conceptQueryFixture();
    const { runner, records } = harness(root, { decide: functionOnlyDecide });

    await runner.judge(input());

    const record = records[0]!;
    expect(record.layers?.capabilities.map((entry) => entry.name)).toContain('QueryPurchaseRecords');
    expect(record.concepts.map((item) => item.name)).toEqual(['PurchaseRecord']);
    expect(record.behaviors.map((item) => item.name)).toEqual(['QueryPurchaseRecords']);
  });
});

describe('分批与降级', () => {
  it('33 个技能切 2 批；首批失败仍用剩余结果继续（部分降级）', async () => {
    const skills = Array.from({ length: 33 }, (_, i) => ({
      dir: `s${i}`,
      name: `skill-${i}`,
      description: `技能${i}`,
    }));
    const { root } = fixture({ skills, ontology: false });
    const calls: number[] = [];
    const { runner, records } = harness(root, {
      config: { ...CONFIG, maxSkills: 64 },
      decide: async (_state, questions) => {
        calls.push(Object.keys(questions).length);
        if (calls.length === 1) {
          return { ok: false as const, reason: 'timeout' as const, message: 'timeout' };
        }
        const scores: Record<string, number> = {};
        for (const qid of Object.keys(questions)) scores[qid] = 0.9;
        return { ok: true as const, scores, model: 'm' };
      },
    });
    const { prompt } = await runner.judge(input());
    expect(calls).toEqual([32, 1]);
    expect(prompt).toContain('技能 skill-');
    expect(prompt).toContain('（非本体技能）');
    expect(records[0]!.disposition).toBe('focused');
    expect(records[0]!.error).toContain('batch_0:timeout');
  });

  it('技能全批失败：degraded + 空串', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, {
      decide: async () => ({ ok: false, reason: 'timeout', message: 'timeout' }),
    });
    await expect(runner.judge(input())).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
    expect(records[0]!.disposition).toBe('degraded');
    expect(records[0]!.reason).toBe('timeout');
    expect(records[0]!.prompt).toBe('');
  });

  it('能力全批失败：degraded + 空串（技能已选出也不给提示）', async () => {
    const { root } = fixture();
    let call = 0;
    const { runner, records } = harness(root, {
      decide: async (_state, questions) => {
        call += 1;
        if (call === 1) {
          const scores: Record<string, number> = {};
          for (const qid of Object.keys(questions)) scores[qid] = 0.9;
          return { ok: true, scores, model: 'm' };
        }
        return { ok: false, reason: 'http', status: 503, message: 'busy' };
      },
    });
    await expect(runner.judge(input())).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
    expect(records[0]!.disposition).toBe('degraded');
    expect(records[0]!.skills.some((skill) => skill.selected)).toBe(true);
  });

  it('判定抛错按 network 降级，不冒泡', async () => {
    const { root } = fixture();
    const { runner } = harness(root, {
      decide: (async () => {
        throw new Error('boom');
      }) as IntentFocusClient['decide'],
    });
    await expect(runner.judge(input())).resolves.toEqual({
      prompt: '',
      toolTips: [],
      planEligible: false,
    });
  });

  it('记录写入抛错不影响返回值', async () => {
    const { root } = fixture();
    const { runner } = harness(root, { storeThrows: true });
    await expect(runner.judge(input())).resolves.toMatchObject({
      prompt: expect.stringContaining('技能 onto-skill'),
    });
  });

  it('未装配存储时不影响返回值', async () => {
    const { root } = fixture();
    const { runner } = harness(root, { withStore: false });
    await expect(runner.judge(input())).resolves.toMatchObject({
      prompt: expect.stringContaining('技能 onto-skill'),
    });
  });
});

describe('日志与本体名回退', () => {
  it('注入 logger 时：成功 / 空结果 / 降级各写一条日志', async () => {
    const info = vi.fn();
    const warn = vi.fn();
    const logger = { info, warn };

    await harness(fixture().root, { logger }).runner.judge(input());
    expect(info).toHaveBeenCalled();

    const empty = harness(fixture().root, {
      logger,
      decide: async () => ({ ok: true, scores: { s1: 0.1, s2: 0.1 }, model: 'm' }),
    });
    await empty.runner.judge(input());

    const degraded = harness(fixture().root, {
      logger,
      decide: async () => ({ ok: false, reason: 'timeout', message: 'timeout' }),
    });
    await degraded.runner.judge(input());
    expect(warn).toHaveBeenCalled();
  });

  it('本体文件缺 ontology_name：提示回落到技能头部的本体名', async () => {
    const { root, dir } = fixture();
    fs.writeFileSync(
      path.join(dir, 'ontology', '生产调度', '原材料采购和库存', 'ontology.yaml'),
      ['metadata:', '  ontology_id: 1', 'behaviors:', '  - name: B1', '    title: 创建采购单'].join('\n'),
      'utf8',
    );
    const { runner } = harness(root);
    const { prompt } = await runner.judge(input());
    expect(prompt).toContain('本体 原材料采购和库存');
  });
});

/**
 * 027：指代改写在编排里的接入位置。
 *
 * 两件事必须能测出来：
 * - **短路先于改写**：无技能 / 无可聚焦技能轮次零判定零改写（契约 O-3）；
 * - **评分素材已切换**：改写成功后，技能与行为判定收到的 `state` 是改写文本，
 *   而留档的 `input` 仍是原文（C-1 / O-5）。
 */
describe('027 指代改写接入', () => {
  // 2026-11-29：指代判定与规划门禁都不再走 Laya，这里只剩技能 / 能力题面打分
  const decideWithRewrite: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      scores[qid] = scoreOf((question as { instructions: string }).instructions);
    }
    return { ok: true, scores, model: 'laya-multilingual' };
  };

  it('无技能短路：零判定零改写，记录里 need_rewrite=null', async () => {
    const { root } = fixture({ skills: [] });
    const calls: Array<{ state: string }> = [];
    const { runner, records } = harness(root, {
      rewrite: { enabled: true },
      decide: async (state, questions) => {
        calls.push({ state });
        return decideWithRewrite(state, questions);
      },
    });

    await runner.judge(input());

    expect(calls).toHaveLength(0);
    expect(records[0]).toMatchObject({
      disposition: 'empty',
      reason: 'no_skills',
      need_rewrite: null,
      rewrite_query: '',
      rewrite_reason: null,
    });
  });

  it('无可聚焦技能短路：同样零判定零改写', async () => {
    const { root } = fixture({
      skills: [{ dir: 'orphan', name: 'orphan-skill', description: '孤儿本体技能', ontologyId: '404' }],
      ontology: false,
    });
    const calls: Array<{ state: string }> = [];
    const { runner, records } = harness(root, {
      rewrite: { enabled: true },
      decide: async (state, questions) => {
        calls.push({ state });
        return decideWithRewrite(state, questions);
      },
    });

    await runner.judge(input());

    expect(calls).toHaveLength(0);
    expect(records[0]).toMatchObject({ need_rewrite: null, rewrite_query: '' });
  });

  it('改写成功后：技能 / 行为评分用改写文本，留档 input 仍是原文', async () => {
    const { root } = fixture();
    const states: string[] = [];
    const { runner, records } = harness(root, {
      rewrite: {
        enabled: true,
        text: '分析上批原材料采购单的到货延迟',
        history: ONE_TURN,
      },
      decide: async (state, questions) => {
        states.push(state);
        return decideWithRewrite(state, questions);
      },
    });

    await runner.judge(input({ userInput: KEYWORD_INPUT }));

    // 判定下线后不再出现"先按原文判一次"：所有批次都用改写文本
    expect(states.every((state) => state === '分析上批原材料采购单的到货延迟')).toBe(true);

    const [record] = records;
    expect(record).toMatchObject({
      disposition: 'focused',
      input: KEYWORD_INPUT,
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '分析上批原材料采购单的到货延迟',
      rewrite_truncated: false,
      rewrite_history_turns: 1,
      rewrite_reason: null,
    });
  });

  it('首轮（无完整问答轮）：零改写、need_rewrite=null、reason=first_turn', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, {
      rewrite: { enabled: true, history: [] },
      decide: decideWithRewrite,
    });

    await runner.judge(input({ userInput: KEYWORD_INPUT }));

    expect(records[0]).toMatchObject({
      disposition: 'focused',
      need_rewrite: null,
      rewrite_keyword: null,
      rewrite_query: '',
      rewrite_reason: 'first_turn',
    });
  });

  it('改写失败：评分退回原文，记录带原因，仍然完成聚焦', async () => {
    const { root } = fixture();
    const states: string[] = [];
    const { runner, records } = harness(root, {
      rewrite: { enabled: true, fail: true, history: ONE_TURN },
      decide: async (state, questions) => {
        states.push(state);
        return decideWithRewrite(state, questions);
      },
    });

    const result = await runner.judge(input({ userInput: KEYWORD_INPUT }));

    expect(result.prompt).toContain('onto-skill');
    expect(states.every((state) => state === KEYWORD_INPUT)).toBe(true);
    expect(records[0]).toMatchObject({
      disposition: 'focused',
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '',
      rewrite_reason: 'llm_failed',
    });
  });

  it('改写 LLM 的 token 用量经 onUsage 上报（供本轮合计）', async () => {
    const { root } = fixture();
    const usages: UsageInfo[] = [];
    const { runner } = harness(root, {
      rewrite: { enabled: true, text: '分析上批原材料采购单的到货延迟', history: ONE_TURN },
      decide: decideWithRewrite,
    });

    await runner.judge(input({ userInput: KEYWORD_INPUT, onUsage: (usage) => usages.push(usage) }));

    expect(usages).toEqual([{ inputTokens: 11, outputTokens: 3 }]);
  });
});

describe('028 规划资格（纯规则）', () => {
  it('本体 skill + 本体行为/函数命中：planEligible=true', async () => {
    const { root } = fixture();
    const { runner } = harness(root);

    const result = await runner.judge(input());

    expect(result.planEligible).toBe(true);
  });

  it('只命中普通技能（非本体 skill）：planEligible=false', async () => {
    const { root } = fixture({
      skills: [{ dir: 'plain', name: 'plain-skill', description: '普通技能' }],
    });
    const { runner } = harness(root, {
      decide: async (_state, questions) => {
        const scores: Record<string, number> = {};
        for (const qid of Object.keys(questions)) scores[qid] = 0.9;
        return { ok: true, scores, model: 'laya-multilingual' };
      },
    });

    const result = await runner.judge(input());

    expect(result.prompt).toContain('plain-skill');
    expect(result.planEligible).toBe(false);
  });

  it('选中本体 skill 但行为/函数全部低于阈值：planEligible=false', async () => {
    const { root } = fixture();
    const { runner } = harness(root, {
      decide: async (_state, questions) => {
        const scores: Record<string, number> = {};
        for (const [qid, question] of Object.entries(questions)) {
          const instructions = (question as { instructions: string }).instructions;
          scores[qid] = instructions.includes('本体技能') ? 0.9 : 0.1;
        }
        return { ok: true, scores, model: 'laya-multilingual' };
      },
    });

    const result = await runner.judge(input());

    expect(result.prompt).toContain('onto-skill');
    expect(result.planEligible).toBe(false);
  });

  it('本体函数也算合法起点：仅函数命中仍 planEligible=true', async () => {
    const { root } = fixture();
    const { runner } = harness(root, {
      decide: async (_state, questions) => {
        const scores: Record<string, number> = {};
        for (const [qid, question] of Object.entries(questions)) {
          const instructions = (question as { instructions: string }).instructions;
          scores[qid] = instructions.includes('本体技能') || instructions.includes('校验采购单位一致性')
            ? 0.9
            : 0.1;
        }
        return { ok: true, scores, model: 'laya-multilingual' };
      },
    });

    const result = await runner.judge(input());

    expect(result.planEligible).toBe(true);
  });

  it('不再产生 plan_gate 判定，也不落 plan_score', async () => {
    const { root } = fixture();
    const calls: string[][] = [];
    const h = harness(root, {
      decide: async (_state, questions) => {
        calls.push(Object.keys(questions));
        const scores: Record<string, number> = {};
        for (const [qid, question] of Object.entries(questions)) {
          scores[qid] = scoreOf((question as { instructions: string }).instructions);
        }
        return { ok: true, scores, model: 'laya-multilingual' };
      },
    });

    await h.runner.judge(input());

    expect(calls.flat()).not.toContain('plan_gate');
    expect(h.records[0]).not.toHaveProperty('plan_score');
    expect(h.records[0]).not.toHaveProperty('plan_round_ms');
  });
});

describe('三层聚焦结果（031）', () => {
  it('提示只呈现过阈值的本体领域，非本体技能不产生对象与功能段', async () => {
    const { root } = fixture();
    const { runner } = harness(root);
    const { prompt } = await runner.judge(input());

    expect(prompt).toContain('技能 onto-skill → 本体 原材料采购和库存（ontology_id=1）');
    expect(prompt).not.toContain('plain-skill');
    expect(prompt).not.toContain('关键行为');
  });

  it('行为聚焦结果贯通到提示：行为按读写类别呈现', async () => {
    const { root } = fixture();
    const { runner } = harness(root);
    const { prompt } = await runner.judge(input());

    expect(prompt).toContain('· 写行为：创建采购单 B1');
  });

  it('功能聚焦结果贯通到提示：函数条目独立成行', async () => {
    const { root } = fixture();
    const { runner } = harness(root);
    const { prompt } = await runner.judge(input());

    expect(prompt).toContain('· 函数：校验采购单位一致性 F1');
  });

  it('既有留档 behaviors[] / functions[] 映射不变', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root);
    await runner.judge(input());

    const record = records[0]!;
    expect(record.behaviors.map((item) => item.name)).toEqual(['B1']);
    expect(record.functions.map((item) => item.name)).toEqual(['F1']);
  });

  it('判定模型调用次数不因分层增加（KFR-002）', async () => {
    const { root } = fixture();
    let calls = 0;
    const { runner } = harness(root, {
      decide: async (_state, questions) => {
        calls += 1;
        const scores: Record<string, number> = {};
        for (const [qid, question] of Object.entries(questions)) {
          scores[qid] = scoreOf((question as { instructions: string }).instructions);
        }
        return { ok: true, scores, model: 'm' };
      },
    });
    await runner.judge(input());

    expect(calls).toBe(2);
  });
});
describe('澄清阶段接入（031）', () => {
  const lowScoreDecide: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      const instructions = (question as { instructions: string }).instructions;
      scores[qid] = instructions.includes('原材料采购和库存本体技能') ? 0.9 : 0.05;
    }
    return { ok: true, scores, model: 'm' };
  };

  it('领域命中本体且行为与函数同时未命中 → 恰好发起一次澄清', async () => {
    const { root } = fixture();
    const requests: ClarificationRequestInput[] = [];
    const { runner, records } = harness(root, {
      decide: lowScoreDecide,
      gate: {
        requestClarification: async (input) => {
          requests.push(input);
          return { kind: 'submit', selected: [input.options[0]!.id] };
        },
      },
    });

    const { prompt } = await runner.judge(input());

    expect(requests).toHaveLength(1);
    expect(requests[0]?.options.length).toBeGreaterThan(0);
    expect(requests[0]?.title).toBe('请问你想聚焦哪方面信息（可多选）');
    expect(prompt).toContain(requests[0]!.options[0]!.label);

    const record = records[0]!;
    expect(record.clarification?.triggered).toBe(true);
    expect(record.clarification?.outcome).toBe('selected');
    expect(record.clarification?.selected).toEqual([requests[0]!.options[0]!.id]);
    // 留档候选保留下发项的数据层全量字段（弹窗只渲染 label）
    expect(record.clarification?.candidate_count).toBe(record.clarification?.candidates.length);
    expect(record.clarification?.candidates[0]).toMatchObject({
      id: requests[0]!.options[0]!.id,
      kind: 'behavior',
      ontology_id: '1',
    });
    const clarified = record.layers?.capabilities.find((entry) => entry.origin === 'user');
    expect(clarified).toBeDefined();
    for (const objectName of clarified!.object_names) {
      expect(record.layers?.objects.map((object) => object.name)).toContain(objectName);
    }
  });

  it('选中函数 → 补出其关联对象的取数行为（与判定命中函数同等待遇）', async () => {
    const { root } = fixture({ ontologyYaml: OBJECT_ONTOLOGY_YAML });
    const { runner, records } = harness(root, {
      decide: lowScoreDecide,
      gate: {
        requestClarification: async (input) => ({
          kind: 'submit',
          selected: [input.options.find((option) => option.id.startsWith('f:'))!.id],
        }),
      },
    });

    const { prompt } = await runner.judge(input());

    expect(records[0]?.layers?.capabilities.map((entry) => [entry.name, entry.origin])).toEqual([
      ['F1', 'user'],
      ['Q1', 'rule'],
    ]);
    expect(prompt).toContain('· 读行为：查询采购记录 Q1');
  });

  it('跳过 → 只有领域层，本轮不中断', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, {
      decide: lowScoreDecide,
      gate: {
        requestClarification: async () => ({ kind: 'reject', reason: 'user' }),
      },
    });

    const { prompt } = await runner.judge(input());

    expect(prompt).toContain('原材料采购和库存');
    expect(prompt).not.toContain('· 写行为：');
    expect(records[0]?.clarification?.outcome).toBe('skipped');
    expect(records[0]?.clarification?.selected).toEqual([]);
  });

  it('超时 → 只有领域层，本轮不中断', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, {
      decide: lowScoreDecide,
      gate: {
        requestClarification: async () => ({ kind: 'expired' }),
      },
    });

    await runner.judge(input());

    expect(records[0]?.clarification?.outcome).toBe('expired');
    expect(records[0]?.clarification?.selected).toEqual([]);
  });

  it('能力全批失败 → 零发起（早退分支）', async () => {
    const { root } = fixture();
    let called = false;
    const { runner } = harness(root, {
      decide: async (_state, questions) => {
        const instructions = Object.values(questions).map(
          (question) => (question as { instructions: string }).instructions,
        );
        if (instructions.some((text) => text.includes('原材料采购和库存本体技能'))) {
          const scores: Record<string, number> = {};
          for (const [qid, question] of Object.entries(questions)) {
            scores[qid] = (question as { instructions: string }).instructions.includes(
              '原材料采购和库存本体技能',
            )
              ? 0.9
              : 0.05;
          }
          return { ok: true, scores, model: 'm' };
        }
        return { ok: false, error: '模型不可用' };
      },
      gate: {
        requestClarification: async () => {
          called = true;
          return { kind: 'submit', selected: [] };
        },
      },
    });

    await runner.judge(input());

    expect(called).toBe(false);
  });

  it('闸门缺省 → 不发起澄清，本轮按只有领域层继续', async () => {
    const { root } = fixture();
    const { runner, records } = harness(root, { decide: lowScoreDecide });

    await runner.judge(input());

    expect(records[0]?.clarification).toBeUndefined();
  });
});
describe('规划资格与开关回归（031）', () => {
  const lowScoreDecide: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      const instructions = (question as { instructions: string }).instructions;
      scores[qid] = instructions.includes('原材料采购和库存本体技能') ? 0.9 : 0.05;
    }
    return { ok: true, scores, model: 'm' };
  };

  const plainOnlyDecide: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      const instructions = (question as { instructions: string }).instructions;
      scores[qid] = instructions.includes('原材料采购和库存本体技能') ? 0.05 : 0.9;
    }
    return { ok: true, scores, model: 'm' };
  };

  it('规划资格：本体领域 + 能力条目 → 可规划（纯规则判定）', async () => {
    const { root } = fixture();
    const { runner } = harness(root);

    const result = await runner.judge(input());

    expect(result.planEligible).toBe(true);
  });

  it('规划资格：澄清选中的聚焦点计入资格', async () => {
    const { root } = fixture();
    const { runner } = harness(root, {
      decide: lowScoreDecide,
      gate: {
        requestClarification: async (input) => ({
          kind: 'submit',
          selected: [input.options[0]!.id],
        }),
      },
    });

    const result = await runner.judge(input());

    expect(result.planEligible).toBe(true);
  });

  it('规划资格：仅非本体领域 → 不可规划', async () => {
    const { root } = fixture();
    const { runner } = harness(root, { decide: plainOnlyDecide });

    const result = await runner.judge(input());

    expect(result.planEligible).toBe(false);
  });

  it('意图聚焦关闭：零判定调用、零新增留档字段、零澄清挂起', async () => {
    const { root } = fixture();
    let calls = 0;
    const { runner, records } = harness(root, {
      enabled: false,
      decide: async () => {
        calls += 1;
        return { ok: true, scores: {}, model: 'm' };
      },
      gate: {
        requestClarification: async () => {
          throw new Error('意图聚焦关闭时不应发起澄清');
        },
      },
    });

    const result = await runner.judge(input());

    expect(calls).toBe(0);
    expect(result.prompt).toBe('');
    expect(result.planEligible).toBe(false);
    expect(records[0]?.layers).toBeUndefined();
    expect(records[0]?.clarification).toBeUndefined();
  });
});
describe('系统侧聚焦耗时（031 性能口径）', () => {
  const lowScoreDecide: IntentFocusClient['decide'] = async (_state, questions) => {
    const scores: Record<string, number> = {};
    for (const [qid, question] of Object.entries(questions)) {
      const instructions = (question as { instructions: string }).instructions;
      scores[qid] = instructions.includes('原材料采购和库存本体技能') ? 0.9 : 0.05;
    }
    return { ok: true, scores, model: 'm' };
  };

  const SAMPLES = 30;

  const p95 = (samples: readonly number[]): number => {
    const sorted = [...samples].sort((left, right) => left - right);
    return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!;
  };

  const median = (samples: readonly number[]): number => {
    const sorted = [...samples].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? (sorted[middle - 1]! + sorted[middle]!) / 2
      : sorted[middle]!;
  };

  it('澄清阶段引入的系统侧增量 ≤ 20%（不含用户停留时长）', async () => {
    const { root } = fixture();

    const runOnce = async (withGate: boolean): Promise<number> => {
      const { runner } = harness(root, {
        decide: lowScoreDecide,
        ...(withGate
          ? {
              gate: {
                requestClarification: async () => ({
                  kind: 'reject' as const,
                  reason: 'user' as const,
                }),
              },
            }
          : {}),
      });
      const startedAt = performance.now();
      await runner.judge(input());
      return performance.now() - startedAt;
    };

    // 成对交错采样：每轮紧邻测"基线 → 含澄清"，环境负载漂移对两者等价；
    // 全量套件并发下分段测量的 P95 会被瞬时负载放大数倍，只能用于报告、不能用于比对。
    const baseline: number[] = [];
    const withClarification: number[] = [];
    const deltas: number[] = [];
    for (let index = 0; index < SAMPLES; index += 1) {
      const base = await runOnce(false);
      const test = await runOnce(true);
      baseline.push(base);
      withClarification.push(test);
      deltas.push(test - base);
    }

    const baseMedian = median(baseline);
    const delta = median(deltas);
    const ratio = delta / baseMedian;

    console.log(
      `[聚焦耗时] 成对样本 ${SAMPLES} 轮：基线中位 ${baseMedian.toFixed(2)}ms / 含澄清中位 ` +
        `${median(withClarification).toFixed(2)}ms / 增量中位 ${delta.toFixed(2)}ms（${(ratio * 100).toFixed(1)}%）；` +
        `P95 基线 ${p95(baseline).toFixed(2)}ms / 含澄清 ${p95(withClarification).toFixed(2)}ms`,
    );

    // 两侧都在 1~2ms 量级时，20% 的比例判据低于计时器分辨率，故留 1ms 绝对下限
    expect(delta).toBeLessThanOrEqual(Math.max(baseMedian * 0.2, 1));
  }, 60_000);
});

describe('039：非 LLM 模式记录与日志携带 intent_focus_mode=non_llm', () => {
  it('跳过 / 未配置 / 空结果 / 成功记录均写 non_llm，且完成日志带模式', async () => {
    const { root } = fixture();
    const infos: Array<Record<string, unknown>> = [];
    const logger = {
      info: (obj: Record<string, unknown>) => infos.push(obj),
      warn: () => undefined,
    };

    const skipped = harness(root, { logger });
    await skipped.runner.judge(input({ skip: true }));

    const unconfigured = harness(root, { configured: false, logger });
    await unconfigured.runner.judge(input());

    const empty = harness(root, {
      logger,
      decide: async (_state, questions) => ({
        ok: true,
        model: 'm',
        scores: Object.fromEntries(Object.keys(questions).map((qid) => [qid, 0.1])),
      }),
    });
    await empty.runner.judge(input());

    const focused = harness(root, { logger });
    await focused.runner.judge(input());

    const all = [...skipped.records, ...unconfigured.records, ...empty.records, ...focused.records];
    expect(all.length).toBe(4);
    expect(all.map((record) => record.intent_focus_mode)).toEqual([
      'non_llm',
      'non_llm',
      'non_llm',
      'non_llm',
    ]);
    const doneEvents = infos.filter((event) => event.event === 'intent-focus.done');
    expect(doneEvents.length).toBeGreaterThan(0);
    expect(doneEvents.every((event) => event.intent_focus_mode === 'non_llm')).toBe(true);
  });
});