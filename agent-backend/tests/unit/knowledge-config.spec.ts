import { describe, expect, it } from 'vitest';
import { AgentConfigError } from '../../src/domain/agent-instance.js';
import { describeKnowledgeTool, parseKnowledgeConfig } from '../../src/domain/knowledge-config.js';

const THRESHOLDS = { summary_threshold: 0.6, text_threshold: 0.4 };

describe('parseKnowledgeConfig', () => {
  it('合法解析（bases/mode/top_k/summary_threshold/text_threshold）', () => {
    expect(parseKnowledgeConfig({ bases: ['a', 'b'], mode: 'vector', top_k: 5, ...THRESHOLDS })).toEqual({
      bases: ['a', 'b'],
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    });
  });

  it('召回数上界 30 与阈值边界 0/1 合法', () => {
    const parsed = parseKnowledgeConfig({
      bases: ['a'],
      mode: 'hybrid',
      top_k: 30,
      summary_threshold: 0,
      text_threshold: 1,
    });
    expect(parsed.top_k).toBe(30);
    expect(parsed.summary_threshold).toBe(0);
    expect(parsed.text_threshold).toBe(1);
  });

  it('空 bases 允许（运行层视为未挂载）', () => {
    expect(parseKnowledgeConfig({ bases: [], mode: 'vector', top_k: 5, ...THRESHOLDS }).bases).toEqual([]);
  });

  it('字段缺失/类型错误/重复/阈值非法抛 AgentConfigError', () => {
    const invalids: unknown[] = [
      null,
      [],
      'x',
      { bases: 'a', mode: 'vector', top_k: 5, ...THRESHOLDS },
      { bases: ['a'], mode: 'bad', top_k: 5, ...THRESHOLDS },
      { bases: ['a'], mode: 'vector', top_k: 31, ...THRESHOLDS },
      { bases: ['a'], mode: 'vector', top_k: 1.5, ...THRESHOLDS },
      { bases: ['a', 'a'], mode: 'vector', top_k: 5, ...THRESHOLDS },
      { bases: ['a'], mode: 'vector', top_k: 5 },
      { bases: ['a'], mode: 'vector', top_k: 5, summary_threshold: 0.5 },
      { bases: ['a'], mode: 'vector', top_k: 5, summary_threshold: -0.1, text_threshold: 0.5 },
      { bases: ['a'], mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 1.1 },
      { bases: ['a'], mode: 'vector', top_k: 5, summary_threshold: '0.5', text_threshold: 0.5 },
      { bases: ['a'], mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: Number.NaN },
    ];
    for (const raw of invalids) {
      expect(() => parseKnowledgeConfig(raw)).toThrow(AgentConfigError);
    }
  });

  it('bases 超过 20 抛 AgentConfigError', () => {
    const many = Array.from({ length: 21 }, (_, i) => `k${i}`);
    expect(() => parseKnowledgeConfig({ bases: many, mode: 'vector', top_k: 5, ...THRESHOLDS })).toThrow(
      AgentConfigError,
    );
  });
});

describe('describeKnowledgeTool', () => {
  it('描述含所选库名', () => {
    expect(
      describeKnowledgeTool({ bases: ['产品手册'], mode: 'vector', top_k: 5, ...THRESHOLDS }),
    ).toContain('产品手册');
  });
});
