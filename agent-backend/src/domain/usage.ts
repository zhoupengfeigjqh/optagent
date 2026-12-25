import type { UsageInfo } from '../types.js';

/** 零用量（不共享可变对象，调用方可安全改写） */
export const ZERO_USAGE: UsageInfo = Object.freeze({ inputTokens: 0, outputTokens: 0 });

/** 非有限值 / 缺失一律按 0，避免上游异常字段污染合计 */
function sanitize(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 两份用量相加（不修改入参） */
export function addUsage(a: UsageInfo, b: UsageInfo | null | undefined): UsageInfo {
  return {
    inputTokens: sanitize(a.inputTokens) + sanitize(b?.inputTokens),
    outputTokens: sanitize(a.outputTokens) + sanitize(b?.outputTokens),
  };
}

export function isZeroUsage(usage: UsageInfo | null | undefined): boolean {
  return sanitize(usage?.inputTokens) === 0 && sanitize(usage?.outputTokens) === 0;
}

/**
 * 一轮对话的用量合计器：主对话、改写、意图聚焦、规划共用同一份。
 *
 * `add` 可直接作为回调传入各 LLM 适配器的 `onUsage`（箭头属性保证 this 绑定稳定）。
 */
export class UsageAccumulator {
  private inputTokens = 0;
  private outputTokens = 0;

  readonly add = (usage: UsageInfo | null | undefined): void => {
    this.inputTokens += sanitize(usage?.inputTokens);
    this.outputTokens += sanitize(usage?.outputTokens);
  };

  snapshot(): UsageInfo {
    return { inputTokens: this.inputTokens, outputTokens: this.outputTokens };
  }
}
