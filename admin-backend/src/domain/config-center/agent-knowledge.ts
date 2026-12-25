/**
 * 数字人设计态的知识库字段：保存期严格校验、读取期容错收敛。
 *
 * 与 `agent-design.ts` 拆开，避免设计态主文件超过 500 行（宪章原则二）。
 */
import { ApiError } from '../api-error.js';
import { ERROR_CODES } from '../error-codes.js';
import {
  KB_SEARCH_TOP_K_MAX,
  KB_SEARCH_TOP_K_MIN,
  KB_THRESHOLD_DEFAULT,
  parseThresholdValue,
  readThresholdOrDefault,
} from '../knowledge/search-params.js';
import type { KbSearchMode } from '../knowledge/types.js';

export interface KnowledgeSearchConfig {
  mode: KbSearchMode;
  top_k: number;
  summary_threshold: number;
  text_threshold: number;
}

export const MAX_KNOWLEDGE_BASES = 20;
export const MAX_KNOWLEDGE_TOP_K = KB_SEARCH_TOP_K_MAX;

const KNOWLEDGE_SEARCH_MODES: readonly KbSearchMode[] = ['keyword', 'vector', 'hybrid'];

/** 保存期校验：空数组表示未挂载，非空数组元素为非空字符串、无重复，数量 0..20 */
export function normalizeKnowledgeBases(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'knowledge_bases 须为字符串数组');
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'knowledge_bases 含空值或非字符串项');
    }
    if (out.includes(item)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `knowledge_bases 含重复项：${item}`);
    }
    out.push(item);
  }
  if (out.length > MAX_KNOWLEDGE_BASES) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `knowledge_bases 最多 ${MAX_KNOWLEDGE_BASES} 个`);
  }
  return out;
}

/** 保存期校验：非法枚举/非整数/越界一律拒绝 */
export function normalizeKnowledgeSearch(raw: unknown): KnowledgeSearchConfig {
  if (raw === undefined || raw === null) {
    return {
      mode: 'vector',
      top_k: 5,
      summary_threshold: KB_THRESHOLD_DEFAULT,
      text_threshold: KB_THRESHOLD_DEFAULT,
    };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'knowledge_search 须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode === undefined || obj.mode === null ? 'vector' : obj.mode;
  if (typeof mode !== 'string' || !(KNOWLEDGE_SEARCH_MODES as readonly string[]).includes(mode)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `knowledge_search.mode 非法：${JSON.stringify(mode)}`);
  }
  const topK = obj.top_k === undefined || obj.top_k === null ? 5 : obj.top_k;
  if (
    typeof topK !== 'number' ||
    !Number.isInteger(topK) ||
    topK < KB_SEARCH_TOP_K_MIN ||
    topK > MAX_KNOWLEDGE_TOP_K
  ) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `knowledge_search.top_k 须为 ${KB_SEARCH_TOP_K_MIN}..${MAX_KNOWLEDGE_TOP_K} 的整数`,
    );
  }
  const summaryThreshold =
    obj.summary_threshold === undefined || obj.summary_threshold === null
      ? KB_THRESHOLD_DEFAULT
      : parseThresholdValue(obj.summary_threshold, 'knowledge_search.summary_threshold');
  const textThreshold =
    obj.text_threshold === undefined || obj.text_threshold === null
      ? KB_THRESHOLD_DEFAULT
      : parseThresholdValue(obj.text_threshold, 'knowledge_search.text_threshold');
  return {
    mode: mode as KbSearchMode,
    top_k: topK,
    summary_threshold: summaryThreshold,
    text_threshold: textThreshold,
  };
}

/** 读取期容错收敛：缺失/非法值归一为合法缺省（不抛错，保证设计页可打开） */
export function readKnowledgeSearchDefault(raw: unknown): KnowledgeSearchConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      mode: 'vector',
      top_k: 5,
      summary_threshold: KB_THRESHOLD_DEFAULT,
      text_threshold: KB_THRESHOLD_DEFAULT,
    };
  }
  const obj = raw as Record<string, unknown>;
  const mode =
    typeof obj.mode === 'string' && (KNOWLEDGE_SEARCH_MODES as readonly string[]).includes(obj.mode)
      ? (obj.mode as KbSearchMode)
      : 'vector';
  const topKRaw = typeof obj.top_k === 'number' && Number.isFinite(obj.top_k) ? obj.top_k : 5;
  const topK = Math.max(KB_SEARCH_TOP_K_MIN, Math.min(MAX_KNOWLEDGE_TOP_K, Math.trunc(topKRaw)));
  return {
    mode,
    top_k: topK,
    summary_threshold: readThresholdOrDefault(obj.summary_threshold),
    text_threshold: readThresholdOrDefault(obj.text_threshold),
  };
}

/** 读取期：知识库挂载字段的容错归一（空值/重复/超量收敛，不抛错） */
export interface KnowledgeDocFields {
  knowledge_bases?: string[];
  knowledge_search?: KnowledgeSearchConfig;
}

export function withKnowledgeDefaults<T extends KnowledgeDocFields>(doc: T): T {
  const bases = Array.isArray(doc.knowledge_bases)
    ? doc.knowledge_bases
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .filter((item, index, all) => all.indexOf(item) === index)
        .slice(0, MAX_KNOWLEDGE_BASES)
    : [];
  const search = readKnowledgeSearchDefault(doc.knowledge_search);
  if (
    bases.length === doc.knowledge_bases?.length &&
    search.mode === doc.knowledge_search?.mode &&
    search.top_k === doc.knowledge_search?.top_k &&
    search.summary_threshold === doc.knowledge_search?.summary_threshold &&
    search.text_threshold === doc.knowledge_search?.text_threshold
  ) {
    return doc;
  }
  return { ...doc, knowledge_bases: bases, knowledge_search: search };
}
