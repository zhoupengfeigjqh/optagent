/**
 * 澄清的结构化日志事件（2026-12-01）。
 *
 * 六态齐备：发起 / 选择 / 跳过 / 超时 / 中断 / 失败。
 * 失败 MUST NOT 静默吞掉——澄清失败意味着本轮少了一层聚焦，必须留痕。
 */
export type ClarificationLogEvent =
  | 'intent_focus.clarification.requested'
  | 'intent_focus.clarification.selected'
  | 'intent_focus.clarification.skipped'
  | 'intent_focus.clarification.expired'
  | 'intent_focus.clarification.aborted'
  | 'intent_focus.clarification.failed';

export type ClarificationLogOutcome = 'selected' | 'skipped' | 'expired' | 'aborted' | 'failed';

export const CLARIFICATION_LOG_EVENTS: Record<ClarificationLogOutcome, ClarificationLogEvent> = {
  selected: 'intent_focus.clarification.selected',
  skipped: 'intent_focus.clarification.skipped',
  expired: 'intent_focus.clarification.expired',
  aborted: 'intent_focus.clarification.aborted',
  failed: 'intent_focus.clarification.failed',
};

export const CLARIFICATION_LOG_REQUESTED: ClarificationLogEvent =
  'intent_focus.clarification.requested';