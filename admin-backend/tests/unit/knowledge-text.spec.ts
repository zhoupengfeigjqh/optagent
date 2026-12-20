import { describe, expect, it } from 'vitest';

import {
  estimateTokens,
  localKeywords,
  localQuestions,
  localSummary,
  splitSentences,
} from '../../src/domain/knowledge/text.js';

describe('knowledge/text —— token 估算与句子切分', () => {
  it('中文 1 字 ≈ 1 token，英文连续字符算 1 词', () => {
    expect(estimateTokens('中文 abc def')).toBe(4);
    expect(estimateTokens('a,b,c')).toBe(3);
    expect(estimateTokens('')).toBe(0);
  });

  it('中英文句末标点与换行切句，空段落忽略', () => {
    expect(splitSentences('第一句。第二句！第三句?尾句\n换行')).toEqual([
      '第一句。',
      '第二句！',
      '第三句?',
      '尾句',
      '换行',
    ]);
    expect(splitSentences('   ')).toEqual([]);
  });
});

describe('knowledge/text —— 本地关键词/摘要/问题', () => {
  it('重复出现的多字短语优先，被更长重复短语包含的短词丢弃', () => {
    const text = '货叉伸出超时是常见故障。货叉伸出超时需要排查。故障排查步骤见手册。';
    const result = localKeywords(text, 5);
    expect(result).toContain('货叉伸出超时');
    expect(result.length).toBeLessThanOrEqual(5);
  });

  it('纯数字与纯符号不产生关键词，limit 约束生效', () => {
    expect(localKeywords('123 456 789')).toEqual([]);
    expect(localKeywords('!!! ???')).toEqual([]);
    expect(localKeywords('产品手册故障排查操作指南', 2).length).toBeLessThanOrEqual(2);
  });

  it('摘要取首句并按 maxChars 截断，空串返回空', () => {
    expect(localSummary('')).toBe('');
    expect(localSummary('  第一行。\n第二行。')).toBe('第一行。');
    const long = localSummary('这是一个非常非常长的句子用于测试截断行为', 8);
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBe(8);
  });

  it('预定义问题围绕关键词生成，空关键词返回空，limit 生效', () => {
    expect(localQuestions([])).toEqual([]);
    expect(localQuestions([''])).toEqual([]);
    expect(localQuestions(['故障', '排查'], 2)).toHaveLength(2);
    expect(localQuestions(['故障', '排查'])[0]).toContain('故障');
  });
});
