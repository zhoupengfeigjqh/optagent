/**
 * 单元测试：输入改写阶段编排（027，2026-11-29 关键词化）。
 *
 * 这一层守的是**降级矩阵与预算切分**：
 * - 首轮（无完整问答轮）不判也不改写；
 * - 关键词命中即改写，未命中则原文，**全程不调 Laya**；
 * - 改写失败 / 空输出 / 与原话等价 一律回退原文，回答不受影响。
 *
 * 文字处理本身在 `intent-focus-rewrite-prompt.spec.ts`，命中口径在 `rewrite-rule.spec.ts`。
 */
import { describe, expect, it, vi } from 'vitest';
import type { IntentFocusConfig } from '../../src/config.js';
import {
  MIN_REWRITE_BUDGET_MS,
  REWRITE_BUDGET_MARGIN_MS,
  runRewriteStage,
  type RewriteHistoryMessage,
  type RewriteStageDeps,
} from '../../src/domain/intent-focus/rewrite.js';
import { REWRITE_MAX_CHARS } from '../../src/domain/intent-focus/rewrite-prompt.js';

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
  rewriteKeywords: ['上述', '上文', '它'],
  rewriteTimeoutMs: 5000,
};

const INPUT = '请根据上述结果分析';
const REWRITTEN = '分析上批原材料采购单的到货延迟';

/** 一组完整问答轮：主角是"有没有历史"，不是内容 */
const ONE_TURN: RewriteHistoryMessage[] = [
  { role: 'user', content: '创建一笔采购单', status: 'completed' },
  { role: 'assistant', content: '已创建', status: 'completed' },
];

interface Harness {
  deps: RewriteStageDeps;
  rewriteCalls: Array<{ systemPrompt: string; content: string; timeoutMs: number }>;
  infos: Array<Record<string, unknown>>;
  warns: Array<Record<string, unknown>>;
}

function harness(
  options: {
    enabled?: boolean;
    rewrite?: (req: { messages: Array<{ content: string }> }) => Promise<string>;
    history?: () => ReadonlyArray<RewriteHistoryMessage>;
    now?: () => number;
    config?: Partial<IntentFocusConfig>;
  } = {},
): Harness {
  const rewriteCalls: Harness['rewriteCalls'] = [];
  const infos: Harness['infos'] = [];
  const warns: Harness['warns'] = [];

  const deps: RewriteStageDeps = {
    config: { ...CONFIG, ...options.config },
    enabled: options.enabled ?? true,
    rewriteLlm: {
      complete: async (req) => {
        rewriteCalls.push({
          systemPrompt: req.systemPrompt,
          content: req.messages[0]!.content,
          timeoutMs: req.timeoutMs,
        });
        return options.rewrite ? options.rewrite(req) : REWRITTEN;
      },
    },
    readHistory: () => (options.history ? options.history() : ONE_TURN),
    logger: {
      info: (obj) => infos.push(obj),
      warn: (obj) => warns.push(obj),
    },
    ...(options.now ? { now: options.now } : {}),
  };

  return { deps, rewriteCalls, infos, warns };
}

function input(overrides: Partial<Parameters<typeof runRewriteStage>[1]> = {}) {
  return {
    userId: 'u1',
    agentName: 'a1',
    threadId: 't1',
    userInput: INPUT,
    deadline: Date.now() + 10_000,
    ...overrides,
  };
}

describe('runRewriteStage —— 开关矩阵', () => {
  it('开关关闭：零改写、零读历史，state = 原文（尾部 200 字）', async () => {
    const readHistory = vi.fn();
    const h = harness({ enabled: false, history: readHistory });

    const outcome = await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(0);
    expect(readHistory).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      state: INPUT,
      truncated: false,
      origin: 'original',
      needRewrite: null,
      keyword: null,
      rewrite: '',
      rewriteMs: null,
      historyTurns: 0,
      // "未执行"不是"失败"：记录里的原因必须为空（契约 §8）
      reason: null,
    });
    expect(h.infos[0]).toMatchObject({ event: 'intent-focus.rewrite.skipped', reason: 'switch_off' });
  });

  it('开关开启 + 命中关键词 + 有历史：改写 1 次，state 换成改写文本', async () => {
    const h = harness();

    const outcome = await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(1);
    expect(outcome).toMatchObject({
      state: REWRITTEN,
      origin: 'rewrite',
      needRewrite: true,
      keyword: '上述',
      rewrite: REWRITTEN,
      rewriteTruncated: false,
      historyTurns: 1,
      reason: null,
    });
    expect(outcome.rewriteMs).toBeGreaterThanOrEqual(0);
    expect(h.infos.at(-1)).toMatchObject({
      event: 'intent-focus.rewrite.done',
      need_rewrite: true,
      keyword: '上述',
      history_turns: 1,
    });
  });
});

describe('runRewriteStage —— 首轮不判（2026-11-29）', () => {
  it('无完整问答轮：零改写、needRewrite=null、reason=first_turn', async () => {
    const h = harness({ history: () => [] });

    const outcome = await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome).toMatchObject({
      state: INPUT,
      origin: 'original',
      needRewrite: null,
      keyword: null,
      rewrite: '',
      historyTurns: 0,
      reason: 'first_turn',
    });
    expect(h.infos.at(-1)).toMatchObject({
      event: 'intent-focus.rewrite.skipped',
      reason: 'first_turn',
    });
  });

  it('上一轮 assistant 失败：凑不出完整问答轮，按首轮处理', async () => {
    const h = harness({
      history: () => [
        { role: 'user', content: '上一轮问题' },
        { role: 'assistant', content: '上一轮失败', status: 'failed' },
      ],
    });

    const outcome = await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome.reason).toBe('first_turn');
  });

  it('历史读失败：按首轮口径不改写，原因记 history_failed（可与首轮区分）', async () => {
    const h = harness({
      history: () => {
        throw new Error('history.jsonl 损坏');
      },
    });

    const outcome = await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome).toMatchObject({ origin: 'original', needRewrite: null, reason: 'history_failed' });
    expect(h.warns[0]).toMatchObject({
      event: 'intent-focus.rewrite.degraded',
      stage: 'history',
      reason: 'history_failed',
    });
  });

  it('未接入历史读取端口：等同首轮（不改写）', async () => {
    const h = harness();
    const { readHistory: _omit, ...deps } = h.deps;

    const outcome = await runRewriteStage(deps, input());

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome.reason).toBe('first_turn');
  });
});

describe('runRewriteStage —— 关键词判定', () => {
  it('未命中关键词：不改写、needRewrite=false、reason=no_keyword', async () => {
    const h = harness();

    const outcome = await runRewriteStage(h.deps, input({ userInput: '查询原材料库存' }));

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome).toMatchObject({
      state: '查询原材料库存',
      origin: 'original',
      needRewrite: false,
      keyword: null,
      rewrite: '',
      rewriteMs: null,
      historyTurns: 1,
      reason: 'no_keyword',
    });
    expect(h.infos.at(-1)).toMatchObject({ event: 'intent-focus.rewrite.done', need_rewrite: false });
  });

  it('词表为空（显式关闭）：不改写、needRewrite=false、reason=no_keywords', async () => {
    const h = harness({ config: { rewriteKeywords: [] } });

    const outcome = await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome).toMatchObject({ needRewrite: false, reason: 'no_keywords' });
    expect(h.infos.at(-1)).toMatchObject({
      event: 'intent-focus.rewrite.skipped',
      reason: 'no_keywords',
    });
  });

  it('匹配窗口是判定素材（尾部 200 字）：正文里的关键词不触发', async () => {
    const long = `上述${'字'.repeat(300)}`;
    const h = harness();

    const outcome = await runRewriteStage(h.deps, input({ userInput: long }));

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome.truncated).toBe(true);
    expect(outcome.reason).toBe('no_keyword');
  });
});

describe('runRewriteStage —— 改写失败矩阵', () => {
  it('改写抛错 → 回退原文、reason=llm_failed、need_rewrite 仍为 true', async () => {
    const h = harness({
      rewrite: async () => {
        throw new Error('上游 503');
      },
    });

    const outcome = await runRewriteStage(h.deps, input());

    expect(outcome).toMatchObject({
      state: INPUT,
      origin: 'original',
      needRewrite: true,
      keyword: '上述',
      rewrite: '',
      reason: 'llm_failed',
    });
    expect(outcome.rewriteMs).not.toBeNull();
    expect(h.warns[0]).toMatchObject({
      event: 'intent-focus.rewrite.degraded',
      stage: 'rewrite',
      reason: 'llm_failed',
    });
  });

  it('归一化后为空（只有引号 / 空白）→ reason=empty_output，回退原文', async () => {
    const h = harness({ rewrite: async () => '""' });

    const outcome = await runRewriteStage(h.deps, input());

    expect(outcome).toMatchObject({
      state: INPUT,
      needRewrite: true,
      rewrite: '',
      reason: 'empty_output',
    });
    expect(h.warns[0]).toMatchObject({ reason: 'empty_output' });
  });

  it('改写结果与原话一致 → reason=no_change（视为无效改写）', async () => {
    const h = harness({ rewrite: async () => `  ${INPUT}  ` });

    const outcome = await runRewriteStage(h.deps, input());

    expect(outcome).toMatchObject({ state: INPUT, needRewrite: true, reason: 'no_change' });
    expect(h.warns[0]).toMatchObject({ reason: 'no_change' });
  });

  it('改写结果带上下文里的单号 → 直接采用（2026-11-29 起无 drift 守卫）', async () => {
    const h = harness({
      history: () => [
        { role: 'user', content: '创建一笔采购单 SO-2026-0011' },
        { role: 'assistant', content: '已创建 SO-2026-0011' },
      ],
      rewrite: async () => '查询 SO-2026-0011 采购单的最新状态',
    });

    const outcome = await runRewriteStage(h.deps, input());

    expect(outcome).toMatchObject({
      state: '查询 SO-2026-0011 采购单的最新状态',
      origin: 'rewrite',
      needRewrite: true,
      keyword: '上述',
      reason: null,
    });
    expect(h.warns).toHaveLength(0);
  });

  it('改写超 100 码点 → 截断后采用（仍只用于聚焦）', async () => {
    const long = '字'.repeat(REWRITE_MAX_CHARS + 20);
    const h = harness({ rewrite: async () => long });

    const outcome = await runRewriteStage(h.deps, input());

    expect(Array.from(outcome.state)).toHaveLength(REWRITE_MAX_CHARS);
    expect(outcome.rewriteTruncated).toBe(true);
    expect(outcome.origin).toBe('rewrite');
  });

  it('每轮至多一次改写：改写结果里再出现关键词也不重新判定（不递归）', async () => {
    const h = harness({ rewrite: async () => '结合上述原材料采购单分析到货延迟' });

    await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls).toHaveLength(1);
  });
});

describe('runRewriteStage —— 预算与素材', () => {
  it('剩余预算 <300ms：不发起改写，reason=budget_exhausted（关键词仍要落档）', async () => {
    const h = harness({ now: () => 10_000 });

    const outcome = await runRewriteStage(
      h.deps,
      input({ deadline: 10_000 + MIN_REWRITE_BUDGET_MS - 1 }),
    );

    expect(h.rewriteCalls).toHaveLength(0);
    expect(outcome).toMatchObject({
      state: INPUT,
      needRewrite: true,
      keyword: '上述',
      reason: 'budget_exhausted',
    });
    expect(h.infos.at(-1)).toMatchObject({
      event: 'intent-focus.rewrite.skipped',
      reason: 'budget_exhausted',
    });
  });

  it('改写超时取 min(rewriteTimeoutMs, 剩余 - 100)', async () => {
    const now = 1_000;
    const h = harness({ now: () => now });

    await runRewriteStage(h.deps, input({ deadline: now + 2_000 }));

    expect(h.rewriteCalls[0]!.timeoutMs).toBe(2_000 - REWRITE_BUDGET_MARGIN_MS);
  });

  it('剩余预算充裕时用配置上限', async () => {
    const h = harness();

    await runRewriteStage(h.deps, input());

    expect(h.rewriteCalls[0]!.timeoutMs).toBe(CONFIG.rewriteTimeoutMs);
  });

  it('改写素材：最近 2 轮（时间正序）+ 当前输入，且只含正文', async () => {
    const h = harness({
      history: () => [
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
        { role: 'assistant', content: 'a2', status: 'failed' },
        { role: 'user', content: 'u3' },
        { role: 'assistant', content: 'a3' },
        { role: 'user', content: 'u4' },
        { role: 'assistant', content: 'a4' },
      ],
    });

    const outcome = await runRewriteStage(h.deps, input());

    // 剩下 u1/a1、u3/a3、u4/a4 —— 上限 2 组，只保留最近的 u3/a3、u4/a4
    expect(outcome.historyTurns).toBe(2);
    const content = h.rewriteCalls[0]!.content;
    expect(content.indexOf('用户：u3')).toBeLessThan(content.indexOf('用户：u4'));
    expect(content).toContain(`【当前输入】\n${INPUT}`);
    expect(content).not.toContain('a1');
    expect(content).not.toContain('a2');
    expect(content).not.toContain('用户：u1');
    expect(content).not.toContain('用户：u2');
  });
});

describe('runRewriteStage —— 日志不含正文', () => {
  it('done / degraded / skipped 的字段里都不出现用户原文与改写全文', async () => {
    const cases = [
      harness(),
      harness({ rewrite: async () => '改写出来的完整句子内容' }),
      harness({ enabled: false }),
      harness({ history: () => [] }),
      harness({ config: { rewriteKeywords: [] } }),
    ];

    for (const h of cases) {
      await runRewriteStage(h.deps, input());
      const logged = JSON.stringify([...h.infos, ...h.warns]);
      expect(logged).not.toContain(INPUT);
      expect(logged).not.toContain('改写出来的完整句子内容');
    }
  });
});
