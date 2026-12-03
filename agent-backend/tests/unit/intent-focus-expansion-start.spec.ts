/**
 * 单元测试：发散起点集合的顺序（036 FR-009）。
 *
 * 起点顺序决定下游发散结果顺序，进而影响卡片候选顺序；这里锁死
 * 「判定命中 → rule 起点 → user 起点」，避免后人只改筛选条件而打乱拼接。
 */
import { describe, expect, it } from 'vitest';
import { expansionStartBehaviors } from '../../src/domain/intent-focus/expansion-stage.js';
import type { CapabilityDecision, FocusCapability, FocusLayers } from '../../src/domain/intent-focus/types.js';

const ONT = 'ont-1';

function decision(name: string): CapabilityDecision {
  return {
    name,
    title: `${name} 标题`,
    ontologyId: ONT,
    ontologyName: '本体',
    concept: 'C0',
    score: 0.9,
    index: 0,
  };
}

function capability(overrides: Partial<FocusCapability>): FocusCapability {
  return {
    name: 'X',
    title: '能力',
    kind: 'behavior',
    opType: 'command',
    ontologyId: ONT,
    domainKey: ONT,
    score: null,
    objectNames: ['C1'],
    origin: 'judged',
    ...overrides,
  };
}

function layers(capabilities: FocusCapability[]): FocusLayers {
  return { domains: [], objects: [], capabilities };
}

describe('expansionStartBehaviors 顺序', () => {
  it('判定命中 → rule 起点 → user 起点', () => {
    const starts = expansionStartBehaviors(
      [decision('Direct'), decision('Direct2')],
      layers([
        capability({ name: 'Clarified', origin: 'user' }),
        capability({ name: 'Rule', origin: 'rule' }),
        capability({ name: 'JudgedOnly', origin: 'judged' }),
      ]),
    );
    expect(starts.map((entry) => entry.name)).toEqual(['Direct', 'Direct2', 'Rule', 'Clarified']);
  });

  it('仅 rule / user 来源作为额外起点，judged 能力不重复计入', () => {
    const starts = expansionStartBehaviors(
      [decision('Direct')],
      layers([capability({ name: 'JudgedOnly', origin: 'judged' })]),
    );
    expect(starts).toHaveLength(1);
  });

  it('无关联对象的能力不作为起点', () => {
    const starts = expansionStartBehaviors(
      [],
      layers([
        capability({ name: 'Rule', origin: 'rule', objectNames: [] }),
        capability({ name: 'Clarified', origin: 'user', objectNames: [] }),
      ]),
    );
    expect(starts).toEqual([]);
  });

  it('函数类澄清不进入行为起点（走 functions 通道）', () => {
    const starts = expansionStartBehaviors(
      [],
      layers([capability({ name: 'Fn', kind: 'function', origin: 'user' })]),
    );
    expect(starts).toEqual([]);
  });
});
