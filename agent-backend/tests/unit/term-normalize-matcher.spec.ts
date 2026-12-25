import { describe, expect, it } from 'vitest';

import {
  MIN_TERM_LENGTH,
  normalizeByTerms,
  splitOptions,
  TERM_VALUE_SEPARATOR,
} from '../../src/domain/term-normalize/matcher.js';

describe('normalizeByTerms · 匹配口径', () => {
  it('最长优先：命中长术语时不再拆短术语', () => {
    const result = normalizeByTerms('查一下供应商编号', {
      供应商: '供应方',
      供应商编号: '供应方编码',
    });

    expect(result).toEqual({
      applied: true,
      matches: [
        { term: '供应商编号', options: ['供应方编码'], start: 3, end: 8 },
      ],
    });
  });

  it('多处命中按原文顺序返回，且不重叠', () => {
    const result = normalizeByTerms('物料和供应商信息', {
      物料: '原材料',
      供应商信息: '供应商',
    });

    expect(result.matches).toEqual([
      { term: '物料', options: ['原材料'], start: 0, end: 2 },
      { term: '供应商信息', options: ['供应商'], start: 3, end: 8 },
    ]);
  });

  it('多值按 `；` 拆为候选列表（去首尾空白、去重、保持原序）', () => {
    const result = normalizeByTerms('查供应商信息', {
      供应商信息: ' 供应商 ； 供应商编号 ； 供应商 ',
    });

    expect(result.matches).toEqual([
      { term: '供应商信息', options: ['供应商', '供应商编号'], start: 1, end: 6 },
    ]);
  });

  it('候选包含原词与其他值时仍保留为多值（交由用户选择）', () => {
    const result = normalizeByTerms('看供应商', { 供应商: '供应商；供应商档案' });
    expect(result.matches).toEqual([
      { term: '供应商', options: ['供应商', '供应商档案'], start: 1, end: 4 },
    ]);
  });

  it('没有命中 → applied:false，匹配为空', () => {
    const result = normalizeByTerms('今天天气不错', { 物料: '原材料' });
    expect(result).toEqual({ applied: false, matches: [] });
  });
});

describe('normalizeByTerms · 边界', () => {
  it('最短长度 2：单字术语不参与匹配', () => {
    expect(MIN_TERM_LENGTH).toBe(2);
    const result = normalizeByTerms('看下料', { 料: '原材料' });
    expect(result).toEqual({ applied: false, matches: [] });
  });

  it('命中即同值（唯一候选就是原词）→ 不算替换（不弹窗）', () => {
    const result = normalizeByTerms('查看供应商', { 供应商: '供应商' });
    expect(result).toEqual({ applied: false, matches: [] });
  });

  it('空表 / 候选全为空白 → 无匹配', () => {
    expect(normalizeByTerms('随便一句话', {})).toEqual({ applied: false, matches: [] });
    expect(normalizeByTerms('看下物料', { 物料: ' ； ' })).toEqual({
      applied: false,
      matches: [],
    });
  });

  it('下标是 UTF-16 偏移（含 emoji 也不偏）', () => {
    const result = normalizeByTerms('😀物料', { 物料: '原材料' });
    expect(result.matches[0]).toMatchObject({ start: 2, end: 4 });
  });
});

describe('splitOptions', () => {
  it('常量与拆分规则', () => {
    expect(TERM_VALUE_SEPARATOR).toBe('；');
    expect(splitOptions('A；B')).toEqual(['A', 'B']);
    expect(splitOptions(' A ； B ； A ')).toEqual(['A', 'B']);
    expect(splitOptions('')).toEqual([]);
    expect(splitOptions('；；')).toEqual([]);
  });
});
