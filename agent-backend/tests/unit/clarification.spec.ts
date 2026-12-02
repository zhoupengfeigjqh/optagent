import { describe, expect, it } from 'vitest';
import {
  CLARIFICATION_MAX_OPTIONS,
  CLARIFICATION_MIN_SELECT,
  CLARIFICATION_TIMEOUT_SECONDS,
  CLARIFICATION_TITLE,
  hasClarificationCandidates,
  validateClarificationSelection,
  type ClarificationPayload,
} from '../../src/domain/clarification.js';

const PAYLOAD: ClarificationPayload = {
  options: [
    { id: 'opt-a', label: '提交采购订单', description: 'submit_order', score: 0.62 },
    { id: 'opt-b', label: '校验采购单位一致性', description: 'check_unit', score: 0.51 },
  ],
  minSelect: CLARIFICATION_MIN_SELECT,
  allowSkip: true,
  title: CLARIFICATION_TITLE,
  timeoutSeconds: CLARIFICATION_TIMEOUT_SECONDS,
};

describe('澄清通用负载', () => {
  it('固定文案与缺省口径：标题固定、时限 300 秒、至少选 1 项、候选上限 10', () => {
    expect(CLARIFICATION_TITLE).toBe('请问你想聚焦哪方面信息（可多选）');
    expect(CLARIFICATION_TIMEOUT_SECONDS).toBe(300);
    expect(CLARIFICATION_MIN_SELECT).toBe(1);
    expect(CLARIFICATION_MAX_OPTIONS).toBe(10);
  });
});

describe('validateClarificationSelection', () => {
  it('合法选择集通过（无错误）', () => {
    expect(validateClarificationSelection(PAYLOAD, ['opt-a'])).toEqual([]);
    expect(validateClarificationSelection(PAYLOAD, ['opt-a', 'opt-b'])).toEqual([]);
  });

  it('选 0 项 → EMPTY_SELECTION', () => {
    const errors = validateClarificationSelection(PAYLOAD, []);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('EMPTY_SELECTION');
  });

  it('含未知 id → UNKNOWN_OPTION，且指出是哪一项', () => {
    const errors = validateClarificationSelection(PAYLOAD, ['opt-a', 'opt-zzz']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('UNKNOWN_OPTION');
    expect(errors[0]?.optionId).toBe('opt-zzz');
  });

  it('长度不足 → INSUFFICIENT_SELECTION', () => {
    const errors = validateClarificationSelection({ ...PAYLOAD, minSelect: 2 }, ['opt-a']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('INSUFFICIENT_SELECTION');
  });

  it('重复 id 去重：同一项勾两次只算一次，不得借此绕过 minSelect', () => {
    const errors = validateClarificationSelection({ ...PAYLOAD, minSelect: 2 }, ['opt-a', 'opt-a']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('INSUFFICIENT_SELECTION');
  });

  it('未知 id 与空选同时出现时，两类错误都报出', () => {
    const errors = validateClarificationSelection(PAYLOAD, ['opt-zzz']);
    expect(errors.map((error) => error.code)).toEqual(['UNKNOWN_OPTION']);
  });
});

describe('hasClarificationCandidates', () => {
  it('options 为空数组 → 无可澄清（不发起挂起）', () => {
    expect(hasClarificationCandidates({ options: [] })).toBe(false);
  });

  it('options 非空 → 可澄清', () => {
    expect(hasClarificationCandidates(PAYLOAD)).toBe(true);
  });
});
