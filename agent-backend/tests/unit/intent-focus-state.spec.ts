import { describe, expect, it } from 'vitest';
import {
  EMPTY_REASON,
  LLM_DEGRADED_REASONS,
  LLM_EMPTY_REASONS,
  MAX_STATE_CHARS,
  decideDisposition,
  prepareState,
} from '../../src/domain/intent-focus/state.js';

describe('prepareState', () => {
  it('短输入原样返回且不标记截断', () => {
    expect(prepareState('创建采购单')).toEqual({ state: '创建采购单', truncated: false });
  });

  it('超长输入取尾部（问题通常在后半段）', () => {
    const input = `${'材料'.repeat(300)}创建采购单`;
    const result = prepareState(input);
    expect(result.truncated).toBe(true);
    expect(result.state.endsWith('创建采购单')).toBe(true);
    expect(result.state.length).toBeLessThanOrEqual(MAX_STATE_CHARS);
  });

  it('截断点尽量对齐到句首（切掉的部分足够长才切）', () => {
    const input = `前言。${'甲'.repeat(300)}。真正的需求是创建一笔原材料采购单并核对供应商资质`;
    expect(prepareState(input).state.startsWith('真正的需求是创建')).toBe(true);
  });

  it('边界值不截断', () => {
    expect(prepareState('甲'.repeat(MAX_STATE_CHARS)).truncated).toBe(false);
    expect(prepareState('甲'.repeat(MAX_STATE_CHARS + 1)).truncated).toBe(true);
  });

  it('按码点截断：emoji 不会被切成半个代理对（2026-11-26）', () => {
    const input = `${'😀'.repeat(MAX_STATE_CHARS)}创建采购单`;
    const result = prepareState(input);
    expect(result.truncated).toBe(true);
    expect(result.state).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(result.state).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(result.state.endsWith('创建采购单')).toBe(true);
  });

  it('码点数不超上限时不算截断（即使 UTF-16 长度超了）', () => {
    const input = '😀'.repeat(MAX_STATE_CHARS);
    expect(input.length).toBeGreaterThan(MAX_STATE_CHARS);
    expect(prepareState(input)).toEqual({ state: input, truncated: false });
  });
});

describe('decideDisposition', () => {
  it('关闭不产生结论（类型层面也不允许）', () => {
    expect(decideDisposition({ kind: 'disabled' })).toBeNull();
  });

  it('跳过 / 未配置 / 失败 各自成态', () => {
    expect(decideDisposition({ kind: 'skipped', reason: 'skip:preset_action' })).toEqual({
      disposition: 'skipped',
      reason: 'skip:preset_action',
    });
    expect(decideDisposition({ kind: 'unconfigured', reason: 'no_config' })).toEqual({
      disposition: 'unconfigured',
      reason: 'no_config',
    });
    expect(decideDisposition({ kind: 'failed', reason: 'timeout' })).toEqual({
      disposition: 'degraded',
      reason: 'timeout',
    });
  });

  it('空结果的三个可区分原因', () => {
    expect(
      decideDisposition({ kind: 'ok', skillCount: 0, focusableCount: 0, selectedCount: 0 }),
    ).toEqual({
      disposition: 'empty',
      reason: 'no_skills',
    });
    expect(
      decideDisposition({ kind: 'ok', skillCount: 2, focusableCount: 0, selectedCount: 0 }),
    ).toEqual({
      disposition: 'empty',
      reason: 'no_focusable_skills',
    });
    expect(
      decideDisposition({ kind: 'ok', skillCount: 2, focusableCount: 2, selectedCount: 0 }),
    ).toEqual({
      disposition: 'empty',
      reason: 'below_threshold',
    });
  });

  it('有入选即 focused', () => {
    expect(
      decideDisposition({ kind: 'ok', skillCount: 2, focusableCount: 2, selectedCount: 1 }),
    ).toEqual({ disposition: 'focused', reason: null });
  });
});

describe('039：LLM 模式原因码与结局映射', () => {
  it('LLM 空结果 / 降级原因码常量与集合', () => {
    expect(EMPTY_REASON.llmNoSkill).toBe('llm_no_skill');
    expect(EMPTY_REASON.llmNoConceptCandidates).toBe('llm_no_concept_candidates');
    expect(EMPTY_REASON.llmNoConcept).toBe('llm_no_concept');
    expect(EMPTY_REASON.llmNoCapability).toBe('llm_no_capability');
    expect([...LLM_EMPTY_REASONS].sort()).toEqual([
      'llm_no_capability',
      'llm_no_concept',
      'llm_no_concept_candidates',
      'llm_no_skill',
    ]);
    expect([...LLM_DEGRADED_REASONS].sort()).toEqual([
      'llm_aborted',
      'llm_bad_json',
      'llm_budget_exhausted',
      'llm_concept_failed',
      'llm_skill_failed',
    ]);
  });

  it('empty / degraded 直接映射到对应 disposition', () => {
    expect(decideDisposition({ kind: 'empty', reason: 'llm_no_skill' })).toEqual({
      disposition: 'empty',
      reason: 'llm_no_skill',
    });
    expect(decideDisposition({ kind: 'degraded', reason: 'llm_bad_json' })).toEqual({
      disposition: 'degraded',
      reason: 'llm_bad_json',
    });
  });
});
