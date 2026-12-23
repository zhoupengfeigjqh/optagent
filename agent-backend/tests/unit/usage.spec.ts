import { describe, expect, it } from 'vitest';
import { addUsage, isZeroUsage, UsageAccumulator, ZERO_USAGE } from '../../src/domain/usage.js';

describe('usage 合计工具', () => {
  it('addUsage 相加两份用量且不改入参', () => {
    const a = { inputTokens: 10, outputTokens: 2 };
    const b = { inputTokens: 5, outputTokens: 7 };
    expect(addUsage(a, b)).toEqual({ inputTokens: 15, outputTokens: 9 });
    expect(a).toEqual({ inputTokens: 10, outputTokens: 2 });
    expect(b).toEqual({ inputTokens: 5, outputTokens: 7 });
  });

  it('缺省 / 异常值按 0 处理，不产生 NaN', () => {
    expect(addUsage(ZERO_USAGE, undefined)).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(addUsage(ZERO_USAGE, { inputTokens: Number.NaN, outputTokens: -3 })).toEqual({
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it('isZeroUsage 识别零值与缺失', () => {
    expect(isZeroUsage(ZERO_USAGE)).toBe(true);
    expect(isZeroUsage(undefined)).toBe(true);
    expect(isZeroUsage({ inputTokens: 1, outputTokens: 0 })).toBe(false);
  });

  it('UsageAccumulator 累加多来源，add 可直接当回调使用', () => {
    const acc = new UsageAccumulator();
    const add = acc.add;
    add?.({ inputTokens: 100, outputTokens: 20 });
    add?.({ inputTokens: 30, outputTokens: 5 });
    expect(acc.snapshot()).toEqual({ inputTokens: 130, outputTokens: 25 });
  });
});
