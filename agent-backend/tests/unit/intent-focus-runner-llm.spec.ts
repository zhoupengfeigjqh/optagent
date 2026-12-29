import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntentFocusConfig } from '../../src/config.js';
import { agentDir } from '../../src/domain/dirs.js';
import type { FocusLlm, FocusLlmRequest } from '../../src/domain/intent-focus/llm-focus/types.js';
import { CONCEPT_ONLY_PROMPT_PREFIX } from '../../src/domain/intent-focus/prompt.js';
import {
  IntentFocusRunner,
  type IntentFocusClient,
  type IntentFocusInput,
} from '../../src/domain/intent-focus/runner.js';
import { IntentFocusStore, type IntentFocusRecord } from '../../src/domain/intent-focus/store.js';

const USER = 'u1';
const AGENT = '生产计划助手';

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
  '    description: 原材料档案',
  'functions:',
  '  - name: F1',
  '    title: 校验采购单位一致性',
  '    description: 函数内部实现说明',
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
  '  - name: Q2',
  '    title: 查询原材料',
  '    op_type: query',
  '    related_concept: RawMaterial',
  'object_relations:',
  '  - name: uses',
  '    title: 使用',
  '    source: RawMaterial',
  '    target: PurchaseRecord',
].join('\n');

const CONCEPT_ONLY_ONTOLOGY_YAML = [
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

const CONFIG: IntentFocusConfig = {
  baseUrl: 'http://laya:8000',
  model: 'laya-multilingual',
  apiKey: 'k',
  timeoutMs: 10_000,
  skillThreshold: 0.6,
  ontologyConceptThreshold: 0.6,
  maxSkills: 32,
  maxCapabilities: 96,
  rewriteKeywords: [],
  rewriteTimeoutMs: 5000,
};

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-focus-llm-'));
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

function makeInput(overrides: Partial<IntentFocusInput> = {}): IntentFocusInput {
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

function scriptedLlm(responses: Array<string | Error>): {
  llm: FocusLlm;
  calls: FocusLlmRequest[];
} {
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

const HAPPY_RESPONSES = [
  '{"skills":["onto-skill"]}',
  '{"concepts":[{"ontology_id":"1","name":"PurchaseRecord"}]}',
];

interface HarnessOptions {
  mode?: 'non_llm' | 'llm';
  enabled?: boolean;
  config?: IntentFocusConfig;
  client?: IntentFocusClient;
  responses?: Array<string | Error>;
  ontologyYaml?: string;
  withStore?: boolean;
  storeThrows?: boolean;
  depth?: number;
  llm?: FocusLlm;
  logger?: {
    info: (obj: Record<string, unknown>, msg: string) => void;
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
  rewriteLlm?: { complete: (req: unknown) => Promise<string> };
  signal?: AbortSignal;
}

function harness(options: HarnessOptions = {}) {
  const { root } = fixture(
    options.ontologyYaml === undefined ? {} : { ontologyYaml: options.ontologyYaml },
  );
  const store = new IntentFocusStore(root);
  const { llm, calls } = scriptedLlm(options.responses ?? HAPPY_RESPONSES);
  const runner = new IntentFocusRunner({
    root,
    ...(options.config ? { config: options.config } : {}),
    ...(options.client ? { client: options.client } : {}),
    ...(options.withStore === false ? {} : { store }),
    isEnabled: () => options.enabled ?? true,
    getMode: () => options.mode ?? 'llm',
    getDepth: () => options.depth ?? 0,
    focusLlm: options.llm ?? llm,
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.rewriteLlm ? { rewriteLlm: options.rewriteLlm as never } : {}),
    now: () => 0,
  });
  const records = (): IntentFocusRecord[] => store.readAll(USER, AGENT, 't1');
  return { runner, store, records, calls, root };
}

describe('IntentFocusRunner —— LLM 模式成功链路', () => {
  it('不依赖 Laya 配置/客户端：成功聚焦，记录带 llm 模式与合并字段、无分数', async () => {
    const infos: Array<Record<string, unknown>> = [];
    const warns: Array<Record<string, unknown>> = [];
    const logger = {
      info: (obj: Record<string, unknown>) => infos.push(obj),
      warn: (obj: Record<string, unknown>) => warns.push(obj),
    };
    const h = harness({ logger });

    const result = await h.runner.judge(makeInput());

    // 无 Laya 配置/client（未传）仍成功
    expect(h.calls).toHaveLength(2);
    expect(result.prompt).not.toBe('');
    expect(result.planEligible).toBe(true);
    expect(result.toolTips.length).toBeGreaterThan(0);

    const [record] = h.records();
    expect(record).toBeDefined();
    expect(record!.disposition).toBe('focused');
    expect(record!.reason).toBeNull();
    expect(record!.intent_focus_mode).toBe('llm');
    expect(record!.model).toBe('default');
    // 技能：仅本体技能，score 为 null
    expect(record!.skills.map((s) => s.name)).toEqual(['onto-skill']);
    expect(record!.skills[0]).toMatchObject({
      selected: true,
      score: null,
      reason: 'llm_selected',
    });
    // 行为 / 函数 / 取数行为均无分数
    expect(record!.behaviors.map((b) => [b.name, b.score])).toEqual([
      ['B1', null],
      ['Q1', null],
    ]);
    expect(record!.functions.map((f) => [f.name, f.score])).toEqual([['F1', null]]);
    expect(record!.concepts.map((c) => [c.name, c.direction])).toEqual([
      ['PurchaseRecord', 'self'],
    ]);
    expect(record!.prompt).toBe(result.prompt);
    expect(record!.layers).toBeDefined();
    expect(record!.layers!.capabilities.every((cap) => cap.score === null)).toBe(true);
    // depth=0 不发散
    expect(record!.behaviors.map((b) => b.direction)).toEqual(['self', 'self']);
    expect(record!.depth).toBe(0);

    // 日志：两步 + 完成；step 字段齐全，不泄漏原文 / 描述全文 / 提示词
    const steps = infos.filter((e) => e.event === 'intent-focus.llm.step');
    expect(steps.map((e) => [e.step, e.status])).toEqual([
      ['skill', 'done'],
      ['concept', 'done'],
    ]);
    for (const step of steps) {
      expect(step).toMatchObject({
        intent_focus_mode: 'llm',
        agent_name: AGENT,
        thread_id: 't1',
        message_id: 'm-1',
        candidate_count: expect.any(Number),
        selected_count: expect.any(Number),
        duration_ms: expect.any(Number),
      });
    }
    const done = infos.find((e) => e.event === 'intent-focus.done' && e.stage === 'prompt');
    expect(done).toMatchObject({ intent_focus_mode: 'llm', reason: null });
    const dumped = JSON.stringify([...infos, ...warns]);
    expect(dumped).not.toContain('帮我创建一笔原材料采购单');
    expect(dumped).not.toContain('一笔原材料采购单记录');
    expect(dumped).not.toContain('函数内部实现说明');
    expect(dumped).not.toContain(result.prompt);
  });

  it('请求指定模型时记录 model 为实际模型名，并把 model 透传给聚焦 LLM', async () => {
    const h = harness();
    const model = { model: 'llm-x', apiKey: 'k', baseUrl: 'http://llm:8000' };

    await h.runner.judge(makeInput({ model }));

    expect(h.calls[0]!.model).toEqual(model);
    expect(h.records()[0]!.model).toBe('llm-x');
  });

  it('depth=2：走共用发散尾部，上游概念/行为进入记录（五元组结构不变）', async () => {
    const h = harness({ depth: 2 });

    const result = await h.runner.judge(makeInput());

    const [record] = h.records();
    expect(result.prompt).not.toBe('');
    expect(record!.depth).toBe(2);
    const upstream = record!.concepts.filter((c) => c.direction === 'upstream');
    expect(upstream.map((c) => c.name)).toContain('RawMaterial');
    expect(record!.behaviors.some((b) => b.direction === 'upstream')).toBe(true);
  });

  it('仅聚焦到概念（行为/函数为空）→ 只追加概念对象提示，不产工具提示与规划资格', async () => {
    const infos: Array<Record<string, unknown>> = [];
    const h = harness({
      depth: 2,
      ontologyYaml: CONCEPT_ONLY_ONTOLOGY_YAML,
      responses: [
        '{"skills":["onto-skill"]}',
        '{"concepts":[{"ontology_id":"1","name":"PurchaseRecord"}]}',
      ],
      logger: {
        info: (obj) => infos.push(obj),
        warn: () => undefined,
      },
    });

    const result = await h.runner.judge(makeInput());

    expect(h.calls).toHaveLength(2);
    expect(result.prompt).toContain(CONCEPT_ONLY_PROMPT_PREFIX);
    expect(result.prompt).toContain('知识领域：本体 原材料采购和库存（ontology_id=1）');
    expect(result.prompt).toContain('- 原材料采购记录（PurchaseRecord）：一笔原材料采购单记录');
    expect(result.prompt).not.toContain('技能 onto-skill');
    expect(result.prompt).not.toContain('RawMaterial');
    expect(result.prompt).not.toContain('读行为');
    expect(result.toolTips).toEqual([]);
    expect(result.planEligible).toBe(false);

    const [record] = h.records();
    expect(record!.disposition).toBe('focused');
    expect(record!.reason).toBeNull();
    expect(record!.intent_focus_mode).toBe('llm');
    expect(record!.concepts.map((c) => [c.name, c.direction])).toEqual([
      ['PurchaseRecord', 'self'],
    ]);
    expect(record!.behaviors).toEqual([]);
    expect(record!.functions).toEqual([]);
    expect(record!.prompt).toBe(result.prompt);
    expect(record!.layers?.capabilities).toEqual([]);
    expect(record!.layers?.objects.map((o) => o.name)).toEqual(['PurchaseRecord']);
    const done = infos.find((e) => e.event === 'intent-focus.done' && e.stage === 'prompt');
    expect(done).toMatchObject({
      intent_focus_mode: 'llm',
      reason: null,
      concept_only: true,
      concepts: 1,
      behaviors: 0,
      functions: 0,
    });
  });

  it('非本体技能不占候选：只有非本体技能 → no_focusable_skills（不调用 LLM）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-focus-llm-'));
    tmpDirs.push(root);
    const dir = agentDir(root, USER, AGENT);
    const skillDir = path.join(dir, 'skills', 'plain');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), makeSkill('plain-skill', '普通技能'), 'utf8');
    const ontoDir = path.join(dir, 'ontology', '生产调度', '原材料采购和库存');
    fs.mkdirSync(ontoDir, { recursive: true });
    fs.writeFileSync(path.join(ontoDir, 'ontology.yaml'), ONTOLOGY_YAML, 'utf8');
    const store = new IntentFocusStore(root);
    const { llm, calls } = scriptedLlm([]);
    const runner = new IntentFocusRunner({
      root,
      store,
      isEnabled: () => true,
      getMode: () => 'llm',
      focusLlm: llm,
      now: () => 0,
    });

    const result = await runner.judge(makeInput());

    expect(calls).toHaveLength(0);
    expect(result).toEqual({ prompt: '', toolTips: [], planEligible: false });
    const [record] = store.readAll(USER, AGENT, 't1');
    expect(record!.disposition).toBe('empty');
    expect(record!.reason).toBe('no_focusable_skills');
    expect(record!.intent_focus_mode).toBe('llm');
  });

  it('skip=true：写 skipped 记录并带 llm 模式，不调用聚焦 LLM', async () => {
    const h = harness();

    await h.runner.judge(makeInput({ skip: true }));

    expect(h.calls).toHaveLength(0);
    const [record] = h.records();
    expect(record!.disposition).toBe('skipped');
    expect(record!.intent_focus_mode).toBe('llm');
  });
});

describe('IntentFocusRunner —— LLM 模式早退与降级记录', () => {
  it('step1 空结果 → empty/llm_no_skill，已完成技能判定保留', async () => {
    const h = harness({ responses: ['{"skills":[]}'] });

    const result = await h.runner.judge(makeInput());

    expect(result).toEqual({ prompt: '', toolTips: [], planEligible: false });
    const [record] = h.records();
    expect(record!).toMatchObject({
      disposition: 'empty',
      intent_focus_mode: 'llm',
      model: 'default',
      error: null,
    });
    expect(record!.skills.map((s) => [s.name, s.selected])).toEqual([['onto-skill', false]]);
    expect(record!.behaviors).toEqual([]);
    expect(record!.functions).toEqual([]);
    expect(record!.prompt).toBe('');
  });

  it('step1 调用失败 → degraded/llm_skill_failed，error 带脱敏摘要，日志告警', async () => {
    const warns: Array<Record<string, unknown>> = [];
    const h = harness({
      responses: [Object.assign(new Error('上游 503'), { reason: 'llm_failed' })],
      logger: { info: () => undefined, warn: (obj) => warns.push(obj) },
    });

    await h.runner.judge(makeInput());

    const [record] = h.records();
    expect(record!).toMatchObject({
      disposition: 'degraded',
      reason: 'llm_skill_failed',
      intent_focus_mode: 'llm',
      error: '上游 503',
    });
    const degraded = warns.find((e) => e.event === 'intent-focus.degraded');
    expect(degraded).toMatchObject({
      stage: 'skill',
      reason: 'llm_skill_failed',
      intent_focus_mode: 'llm',
      alert: true,
    });
  });

  it('非法 JSON → degraded/llm_bad_json', async () => {
    const h = harness({ responses: ['not json at all'] });

    await h.runner.judge(makeInput());

    const [record] = h.records();
    expect(record!).toMatchObject({
      disposition: 'degraded',
      reason: 'llm_bad_json',
      intent_focus_mode: 'llm',
    });
    expect(record!.skills).toEqual([]);
  });

  it('本轮已中止 → degraded/llm_aborted，告警 alert=false', async () => {
    const warns: Array<Record<string, unknown>> = [];
    const controller = new AbortController();
    controller.abort();
    const h = harness({
      responses: [],
      signal: controller.signal,
      logger: { info: () => undefined, warn: (obj) => warns.push(obj) },
    });

    await h.runner.judge(makeInput({ signal: controller.signal }));

    const [record] = h.records();
    expect(record!).toMatchObject({
      disposition: 'degraded',
      reason: 'llm_aborted',
      intent_focus_mode: 'llm',
    });
    const degraded = warns.find((e) => e.event === 'intent-focus.degraded');
    expect(degraded).toMatchObject({ reason: 'llm_aborted', alert: false });
  });

  it('聚焦端口未装配 → degraded/llm_skill_failed 且不抛错', async () => {
    const { root } = fixture();
    const store = new IntentFocusStore(root);
    const runner = new IntentFocusRunner({
      root,
      store,
      isEnabled: () => true,
      getMode: () => 'llm',
      now: () => 0,
    });

    const result = await runner.judge(makeInput());

    expect(result).toEqual({ prompt: '', toolTips: [], planEligible: false });
    const [record] = store.readAll(USER, AGENT, 't1');
    expect(record!).toMatchObject({
      disposition: 'degraded',
      reason: 'llm_skill_failed',
      intent_focus_mode: 'llm',
      error: 'LLM 聚焦端口未装配',
    });
  });

  it('记录写入失败不影响已计算的聚焦结果（只告警不抛错）', async () => {
    const infos: Array<Record<string, unknown>> = [];
    const warns: Array<Record<string, unknown>> = [];
    const h = harness({
      storeThrows: true,
      logger: {
        info: (obj) => infos.push(obj),
        warn: (obj) => warns.push(obj),
      },
    });
    // 让 store 写入抛错
    h.store.append = vi.fn(async () => {
      throw new Error('磁盘已满');
    });

    const result = await h.runner.judge(makeInput());

    expect(result.prompt).not.toBe('');
    expect(result.planEligible).toBe(true);
    expect(infos.some((e) => e.event === 'intent-focus.done')).toBe(true);
    expect(warns.some((e) => String(e.event).includes('record'))).toBe(true);
  });
});

describe('IntentFocusRunner —— 非 LLM 模式模式字段（039 兼容）', () => {
  it('未注入 getMode 时按 non_llm；跳过 / 成功记录均带 intent_focus_mode: non_llm', async () => {
    const { root } = fixture();
    const store = new IntentFocusStore(root);
    const evaluate = vi.fn(async (_state: string, questions: Record<string, unknown>) => ({
      ok: true as const,
      model: 'laya',
      scores: Object.fromEntries(Object.keys(questions).map((qid) => [qid, 0.9])),
    }));
    const client: IntentFocusClient = { decide: evaluate };
    const runner = new IntentFocusRunner({
      root,
      config: CONFIG,
      client,
      store,
      isEnabled: () => true,
      now: () => 0,
    });

    // 关闭 getMode → 默认 non_llm
    await runner.judge(makeInput({ skip: true }));
    const result = await runner.judge(makeInput());
    expect(result.prompt).not.toBe('');

    const records = store.readAll(USER, AGENT, 't1');
    expect(records).toHaveLength(2);
    expect(records.map((r) => r.intent_focus_mode)).toEqual(['non_llm', 'non_llm']);
    expect(records[0]!.disposition).toBe('skipped');
    expect(records[1]!.disposition).toBe('focused');
    expect(records[1]!.skills.every((s) => typeof s.score === 'number')).toBe(true);
  });
});

describe('IntentFocusRunner —— LLM 模式 token 用量', () => {
  function usageLlm(responses: string[]): {
    llm: FocusLlm;
    usages: Array<{ inputTokens: number; outputTokens: number }>;
  } {
    const usages: Array<{ inputTokens: number; outputTokens: number }> = [];
    let cursor = 0;
    return {
      usages,
      llm: {
        async complete(req) {
          const text = responses[cursor] ?? '{"skills":[]}';
          cursor += 1;
          req.onUsage?.({ inputTokens: 10 * cursor, outputTokens: cursor });
          return text;
        },
      },
    };
  }

  it('judge 的 onUsage 收到 step1 / step2 的 usage', async () => {
    const { llm, usages } = usageLlm(HAPPY_RESPONSES);
    const h = harness({ llm });

    await h.runner.judge(makeInput({ onUsage: (usage) => usages.push(usage) }));

    expect(usages).toEqual([
      { inputTokens: 10, outputTokens: 1 },
      { inputTokens: 20, outputTokens: 2 },
    ]);
  });

  it('早退（step2 非法 JSON）时已发生步骤的 usage 仍上报', async () => {
    const { llm, usages } = usageLlm(['{"skills":["onto-skill"]}', '不是 JSON']);
    const h = harness({ llm });

    const result = await h.runner.judge(makeInput({ onUsage: (usage) => usages.push(usage) }));

    expect(result.prompt).toBe('');
    expect(usages).toHaveLength(2);
  });
});
