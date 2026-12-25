import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INTENT_FOCUS_MODE,
  INTENT_FOCUS_MODES,
  normalizeIntentFocusMode,
} from '../../src/domain/focus-mode.js';

describe('focus-mode：意图聚焦模式枚举与归一', () => {
  it('枚举只含 non_llm 与 llm，缺省为 non_llm', () => {
    expect([...INTENT_FOCUS_MODES]).toEqual(['non_llm', 'llm']);
    expect(DEFAULT_INTENT_FOCUS_MODE).toBe('non_llm');
  });

  it('合法值原样返回', () => {
    expect(normalizeIntentFocusMode('non_llm')).toBe('non_llm');
    expect(normalizeIntentFocusMode('llm')).toBe('llm');
  });

  it('缺键 / 非法值一律收敛为 non_llm（fail-safe）', () => {
    const cases: unknown[] = [
      undefined,
      null,
      '',
      'LLM',
      'non-llm',
      ' llm ',
      1,
      true,
      {},
      ['llm'],
    ];
    for (const raw of cases) {
      expect(normalizeIntentFocusMode(raw)).toBe('non_llm');
    }
  });
});
