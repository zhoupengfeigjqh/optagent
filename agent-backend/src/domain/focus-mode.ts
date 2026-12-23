/**
 * 意图聚焦模式（039）：数字人粒度二选一，非 LLM（Laya）或 LLM 语义聚焦。
 *
 * 唯一来源：设计态 `soul.intent_focus_mode`、SOUL frontmatter、运行期读取与
 * 记录/日志顶层字段同名同义。
 */
export type IntentFocusMode = 'non_llm' | 'llm';

export const INTENT_FOCUS_MODES: readonly IntentFocusMode[] = Object.freeze([
  'non_llm',
  'llm',
]);

export const DEFAULT_INTENT_FOCUS_MODE: IntentFocusMode = 'non_llm';

/**
 * 运行期归一（收敛式、fail-safe）：仅严格 `'llm'` 判为 LLM 模式，
 * 其余（缺键 / 非字符串 / 其它值）一律按 `non_llm`，避免笔误触发 LLM 调用。
 */
export function normalizeIntentFocusMode(raw: unknown): IntentFocusMode {
  return raw === 'llm' ? 'llm' : 'non_llm';
}
