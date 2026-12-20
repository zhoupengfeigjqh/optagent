import { ApiError } from '../api-error.js';
import { ERROR_CODES } from '../error-codes.js';

export const KB_SEARCH_TOP_K_MIN = 1;
export const KB_SEARCH_TOP_K_MAX = 30;
export const KB_THRESHOLD_MIN = 0;
export const KB_THRESHOLD_MAX = 1;
export const KB_THRESHOLD_DEFAULT = 0.5;

export interface KnowledgeThresholds {
  summary_threshold: number;
  text_threshold: number;
}

export function parseThresholdValue(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < KB_THRESHOLD_MIN || raw > KB_THRESHOLD_MAX) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${field} 须为 ${KB_THRESHOLD_MIN}..${KB_THRESHOLD_MAX} 的数字`);
  }
  return raw;
}

export function readThresholdOrDefault(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return KB_THRESHOLD_DEFAULT;
  return Math.max(KB_THRESHOLD_MIN, Math.min(KB_THRESHOLD_MAX, raw));
}

export function parseKnowledgeThresholds(input: {
  summary_threshold?: unknown;
  text_threshold?: unknown;
}): KnowledgeThresholds {
  return {
    summary_threshold: parseThresholdValue(input.summary_threshold, 'summary_threshold'),
    text_threshold: parseThresholdValue(input.text_threshold, 'text_threshold'),
  };
}

export function toExternalThresholds(t: KnowledgeThresholds): { summary: number; text: number } {
  return { summary: t.summary_threshold, text: t.text_threshold };
}
