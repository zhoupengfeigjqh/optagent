import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import {
  emptySoulDesign,
  fromLegacySoul,
  isSoulDesign,
  normalizeSoulDesign,
  readStoredIntentFocusMode,
  renderSoulMd,
} from '../../src/domain/config-center/soul-design.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';

const OPTIONS = {
  mcpTools: new Map<string, ReadonlySet<string>>([
    ['erp', new Set(['query_order'])],
    ['ocr', new Set(['ocr_extract'])],
  ]),
};

function validRaw(): Record<string, unknown> {
  return {
    intro: '订单交付助理',
    welcome: '你好，我是交付助理',
    starters: [
      {
        prompt: '帮我梳理昨天订单的交付风险',
        tools: [{ kind: 'builtin', name: 'read_file' }],
      },
    ],
    mission: '你是交付助理。',
    capability_tags: ['订单排程'],
    forbidden: ['不得编造订单号'],
    prompt_extra: '回答先给结论。',
  };
}

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ApiError);
  expect((caught as ApiError).code).toBe(code);
}

describe('intent_focus_mode —— 意图聚焦模式（039）', () => {
  it('缺省口径：键缺失 → non_llm；新建 / 存量升级同样落 non_llm', () => {
    expect(normalizeSoulDesign(validRaw(), OPTIONS).intent_focus_mode).toBe('non_llm');
    expect(emptySoulDesign().intent_focus_mode).toBe('non_llm');
    expect(fromLegacySoul('你是助手').intent_focus_mode).toBe('non_llm');
  });

  it('合法枚举原样通过', () => {
    expect(
      normalizeSoulDesign({ ...validRaw(), intent_focus_mode: 'non_llm' }, OPTIONS)
        .intent_focus_mode,
    ).toBe('non_llm');
    expect(
      normalizeSoulDesign({ ...validRaw(), intent_focus_mode: 'llm' }, OPTIONS).intent_focus_mode,
    ).toBe('llm');
  });

  it('非法值拒绝式校验 → VALIDATION_FAILED（不隐式转换）', () => {
    for (const value of [null, 'LLM', '', 1, true, {}, ['llm'], 'non-llm']) {
      expectCode(
        () => normalizeSoulDesign({ ...validRaw(), intent_focus_mode: value }, OPTIONS),
        ERROR_CODES.VALIDATION_FAILED,
      );
    }
  });

  it('物化四组合：仅「开启且 llm」写键；关闭 / non_llm / 缺省不写键', () => {
    const render = (raw: Record<string, unknown>) => renderSoulMd(normalizeSoulDesign(raw, OPTIONS));

    const onLlm = render({ ...validRaw(), intent_focus: true, intent_focus_mode: 'llm' });
    expect(onLlm).toContain('intent_focus: true');
    expect(onLlm).toContain('intent_focus_mode: llm');

    const onNonLlm = render({ ...validRaw(), intent_focus: true, intent_focus_mode: 'non_llm' });
    expect(onNonLlm).toContain('intent_focus: true');
    expect(onNonLlm).not.toContain('intent_focus_mode');

    const onMissing = render({ ...validRaw(), intent_focus: true });
    expect(onMissing).toBe(onNonLlm);

    const offLlm = render({ ...validRaw(), intent_focus: false, intent_focus_mode: 'llm' });
    expect(offLlm).not.toContain('intent_focus');
    expect(offLlm).toBe(render(validRaw()));
  });

  it('关闭时设计态保留 llm，再次开启即恢复物化', () => {
    const soul = normalizeSoulDesign(
      { ...validRaw(), intent_focus: false, intent_focus_mode: 'llm' },
      OPTIONS,
    );
    expect(soul.intent_focus_mode).toBe('llm');
    expect(renderSoulMd(soul)).not.toContain('intent_focus_mode');

    const reopened = normalizeSoulDesign(
      { ...validRaw(), intent_focus: true, intent_focus_mode: soul.intent_focus_mode },
      OPTIONS,
    );
    expect(renderSoulMd(reopened)).toContain('intent_focus_mode: llm');
  });

  it('存量产物兼容：非 llm 值绕过校验直接渲染仍不写键', () => {
    const legacy = { ...emptySoulDesign(), mission: '你是助手', intent_focus: true };
    expect(renderSoulMd(legacy)).not.toContain('intent_focus_mode');

    const badValue = { ...legacy, intent_focus_mode: 'LLM' as never };
    expect(renderSoulMd(badValue)).not.toContain('intent_focus_mode');
  });

  it('读取归一：缺键 / 非法值 → non_llm；llm 原样', () => {
    expect(readStoredIntentFocusMode(undefined)).toBe('non_llm');
    expect(readStoredIntentFocusMode('LLM')).toBe('non_llm');
    expect(readStoredIntentFocusMode(1)).toBe('non_llm');
    expect(readStoredIntentFocusMode('llm')).toBe('llm');
  });

  it('isSoulDesign：模式键在 / 不在都不影响「已结构化」判定', () => {
    expect(isSoulDesign({ mission: '你是助手', intent_focus_mode: 'llm' })).toBe(true);
    expect(isSoulDesign({ mission: '你是助手' })).toBe(true);
  });
});
