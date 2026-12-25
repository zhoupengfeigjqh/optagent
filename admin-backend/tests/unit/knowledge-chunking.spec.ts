import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import {
  normalizeChunkRule,
  splitChunks,
  unescapeSeparator,
} from '../../src/domain/knowledge/chunking.js';
import { DEFAULT_CHUNK_RULE, type ChunkRule } from '../../src/domain/knowledge/types.js';

const rule = (overrides: Partial<ChunkRule> = {}): ChunkRule => ({ ...DEFAULT_CHUNK_RULE, ...overrides });
const expectInvalid = (fn: () => unknown): void => {
  expect(fn).toThrow(ApiError);
  try {
    fn();
  } catch (err) {
    expect((err as ApiError).code).toBe(ERROR_CODES.ADM_KB_CHUNK_RULE_INVALID);
  }
};

describe('knowledge/chunking —— 分隔符与规则校验', () => {
  it('字面量 \\n / \\t 还原为真实字符', () => {
    expect(unescapeSeparator('a\\nb\\tc')).toBe('a\nb\tc');
  });

  it('null/undefined 回落默认规则，合法字段逐项透传', () => {
    expect(normalizeChunkRule(null)).toEqual(DEFAULT_CHUNK_RULE);
    expect(normalizeChunkRule(undefined)).toEqual(DEFAULT_CHUNK_RULE);
    expect(
      normalizeChunkRule({ mode: 'custom', max_tokens: '300', overlap: 20, separator: '\\n\\n', min_tokens: 5 }),
    ).toEqual({ mode: 'custom', max_tokens: 300, overlap: 20, separator: '\n\n', min_tokens: 5 });
  });

  it('非对象/非法 mode/非数字/越界一律拒绝', () => {
    expectInvalid(() => normalizeChunkRule('x'));
    expectInvalid(() => normalizeChunkRule([]));
    expectInvalid(() => normalizeChunkRule({ mode: 'bogus' }));
    expectInvalid(() => normalizeChunkRule({ max_tokens: 'abc' }));
    expectInvalid(() => normalizeChunkRule({ max_tokens: 0 }));
    expectInvalid(() => normalizeChunkRule({ max_tokens: 100000 }));
    expectInvalid(() => normalizeChunkRule({ overlap: -1 }));
    expectInvalid(() => normalizeChunkRule({ overlap: 100000 }));
    expectInvalid(() => normalizeChunkRule({ min_tokens: -1 }));
    expectInvalid(() => normalizeChunkRule({ min_tokens: 100000 }));
    expectInvalid(() => normalizeChunkRule({ separator: 123 }));
    expectInvalid(() => normalizeChunkRule({ separator: 'x'.repeat(1000) }));
  });

  it('token 模式 overlap 不得 >= max_tokens；custom 模式分隔符必须非空', () => {
    expectInvalid(() => normalizeChunkRule({ mode: 'token', max_tokens: 100, overlap: 100 }));
    expectInvalid(() => normalizeChunkRule({ mode: 'custom', separator: '' }));
  });
});

describe('knowledge/chunking —— 切片', () => {
  it('空文本/仅 BOM 返回空数组', () => {
    expect(splitChunks('', rule())).toEqual([]);
    expect(splitChunks('\uFEFF  \r\n ', rule())).toEqual([]);
  });

  it('paragraph 模式只按空行分段，单换行保留在段内，过滤过短碎片', () => {
    const text = '第一段第一行。\n第一段第二行。\n\n第二段内容足够长用于测试。\n\n短';
    const chunks = splitChunks(text, rule({ mode: 'paragraph', min_tokens: 3 }));
    expect(chunks.map((c) => c.text)).toEqual([
      '第一段第一行。\n第一段第二行。',
      '第二段内容足够长用于测试。',
    ]);
    expect(chunks.every((c) => c.tokens >= 3)).toBe(true);
  });

  it('paragraph 模式超长段落按 max_tokens 再按句切分', () => {
    const long = '第一句话内容。第二句话内容。第三句话内容。第四句话内容。';
    const chunks = splitChunks(long, rule({ mode: 'paragraph', max_tokens: 8, min_tokens: 0 }));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.tokens <= 16)).toBe(true);
  });

  it('custom 模式按分隔符切，分隔符为空时退回换行', () => {
    expect(splitChunks('A||B||C', rule({ mode: 'custom', separator: '||', min_tokens: 0 })).map((c) => c.text)).toEqual(['A', 'B', 'C']);
    expect(splitChunks('A\nB', rule({ mode: 'custom', separator: '', min_tokens: 0 })).map((c) => c.text)).toEqual(['A', 'B']);
  });

  it('token 模式按句聚合、overlap 产生重叠窗口且保证推进', () => {
    const text = '第一句话内容。第二句话内容。第三句话内容。第四句话内容。';
    const withoutOverlap = splitChunks(text, rule({ mode: 'token', max_tokens: 8, overlap: 0, min_tokens: 0 }));
    const withOverlap = splitChunks(text, rule({ mode: 'token', max_tokens: 8, overlap: 2, min_tokens: 0 }));
    expect(withoutOverlap.length).toBeGreaterThan(1);
    expect(withOverlap.length).toBeGreaterThan(0);
    expect(withOverlap[0]!.text).toContain('第一句话');
  });

  it('所有碎片都被 min_tokens 过滤时返回空数组，不再回退整篇一片', () => {
    expect(splitChunks('短句\n\n短句', rule({ mode: 'paragraph', min_tokens: 9999 }))).toEqual([]);
    expect(splitChunks('短句', rule({ mode: 'token', min_tokens: 9999 }))).toEqual([]);
  });
});
