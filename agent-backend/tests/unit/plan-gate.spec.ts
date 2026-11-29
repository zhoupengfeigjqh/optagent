/**
 * 规划资格（028，2026-11-29）：纯规则，无 Laya 判定与分数阈值。
 */
import { describe, expect, it } from 'vitest';

import { planCapabilityBlocks } from '../../src/domain/intent-focus/plan-gate.js';

describe('planCapabilityBlocks（规划资格）', () => {
  it('显式 false（本体 skill 或本体行为/函数缺失）→ 跳过规划', () => {
    expect(planCapabilityBlocks(false)).toBe(true);
  });

  it('true 或缺席（未接入该规则的调用方）→ 不阻断', () => {
    expect(planCapabilityBlocks(true)).toBe(false);
    expect(planCapabilityBlocks(undefined)).toBe(false);
  });
});
