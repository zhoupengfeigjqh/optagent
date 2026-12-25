/**
 * 切片规则（`FR-M1`）：定量切片 / 段落切片 / 自定义分隔符切片。
 *
 * 规则校验集中在本文件（`normalizeChunkRule`），库级默认与单文件覆盖共用同一套校验。
 */
import { ApiError } from '../api-error.js';
import { ERROR_CODES } from '../error-codes.js';
import { estimateTokens, splitSentences } from './text.js';
import { CHUNK_RULE_LIMITS, DEFAULT_CHUNK_RULE, type ChunkRule, type KbChunkMode } from './types.js';

const MODES: readonly KbChunkMode[] = ['token', 'paragraph', 'custom'];

function invalid(message: string): ApiError {
  return new ApiError(ERROR_CODES.ADM_KB_CHUNK_RULE_INVALID, message);
}

function toInt(value: unknown, field: string): number {
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) throw invalid(`${field} 必须是数字`);
  return Math.trunc(num);
}

/** 界面输入的分隔符允许写字面量 `\n` / `\t`，这里还原为真实字符 */
export function unescapeSeparator(raw: string): string {
  return raw.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

/** 校验并归一化切片规则；缺省字段回落默认值 */
export function normalizeChunkRule(input: unknown, fallback: ChunkRule = DEFAULT_CHUNK_RULE): ChunkRule {
  if (input === null || input === undefined) return { ...fallback };
  if (typeof input !== 'object' || Array.isArray(input)) throw invalid('切片规则必须是对象');
  const raw = input as Record<string, unknown>;

  const modeRaw = raw.mode ?? fallback.mode;
  if (typeof modeRaw !== 'string' || !MODES.includes(modeRaw as KbChunkMode)) {
    throw invalid(`切片方式非法：${JSON.stringify(modeRaw)}（仅支持 token / paragraph / custom）`);
  }
  const mode = modeRaw as KbChunkMode;

  const maxTokens = toInt(raw.max_tokens ?? fallback.max_tokens, 'max_tokens');
  if (maxTokens < 1 || maxTokens > CHUNK_RULE_LIMITS.maxTokens) {
    throw invalid(`max_tokens 须在 1~${CHUNK_RULE_LIMITS.maxTokens} 之间（当前 ${maxTokens}）`);
  }
  const overlap = toInt(raw.overlap ?? fallback.overlap, 'overlap');
  if (overlap < 0 || overlap > CHUNK_RULE_LIMITS.maxOverlap) {
    throw invalid(`overlap 须在 0~${CHUNK_RULE_LIMITS.maxOverlap} 之间（当前 ${overlap}）`);
  }
  if (mode === 'token' && overlap >= maxTokens) {
    throw invalid(`overlap（${overlap}）必须小于 max_tokens（${maxTokens}），否则切片无法推进`);
  }
  const minTokens = toInt(raw.min_tokens ?? fallback.min_tokens, 'min_tokens');
  if (minTokens < 0 || minTokens > maxTokens) {
    throw invalid(`min_tokens 须在 0~max_tokens（${maxTokens}）之间（当前 ${minTokens}）`);
  }

  const separatorRaw = raw.separator ?? fallback.separator;
  if (typeof separatorRaw !== 'string') throw invalid('separator 必须是字符串');
  if (separatorRaw.length > CHUNK_RULE_LIMITS.maxSeparatorLength) {
    throw invalid(`separator 长度不得超过 ${CHUNK_RULE_LIMITS.maxSeparatorLength} 个字符`);
  }
  const separator = unescapeSeparator(separatorRaw);
  if (mode === 'custom' && separator === '') {
    throw invalid('自定义切片必须提供非空分隔符');
  }

  return { mode, max_tokens: maxTokens, overlap, separator, min_tokens: minTokens };
}

interface RawChunk {
  text: string;
  tokens: number;
}

function normalizeSource(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function finalize(pieces: string[], rule: ChunkRule): RawChunk[] {
  const out: RawChunk[] = [];
  for (const piece of pieces) {
    const text = piece.trim();
    if (text === '') continue;
    const tokens = estimateTokens(text);
    if (tokens < rule.min_tokens) continue;
    out.push({ text, tokens });
  }
  return out;
}

/** 段落模式：只按空行分段；单个超长段落按 max_tokens 再按句拆（不重叠） */
function splitParagraphs(text: string, rule: ChunkRule): string[] {
  const out: string[] = [];
  for (const part of text.split(/\n\s*\n/)) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    if (estimateTokens(trimmed) > rule.max_tokens) {
      out.push(...splitByToken(trimmed, { ...rule, overlap: 0 }));
    } else {
      out.push(trimmed);
    }
  }
  return out;
}

function splitByToken(text: string, rule: ChunkRule): string[] {
  const pieces = splitSentences(text);
  if (pieces.length === 0) return [];
  const out: string[] = [];
  let i = 0;
  while (i < pieces.length) {
    const buf: string[] = [];
    let count = 0;
    let j = i;
    // 至少吞 1 句，保证推进；单句超长时独占一片（不硬切，避免破坏语义）
    while (j < pieces.length && (count < rule.max_tokens || j === i)) {
      const piece = pieces[j]!;
      buf.push(piece);
      count += estimateTokens(piece);
      j += 1;
    }
    out.push(buf.join(''));
    if (j >= pieces.length) break;

    if (rule.overlap <= 0) {
      i = j;
      continue;
    }
    // 回退若干句作为重叠窗口；至少前进 1 句避免死循环
    let back = j;
    let ov = 0;
    while (back > i + 1 && ov < rule.overlap) {
      back -= 1;
      ov += estimateTokens(pieces[back]!);
    }
    i = back > i ? back : j;
  }
  return out;
}

/** 按规则切片。返回的切片文本已 trim，过短碎片被过滤；全部被过滤时返回空数组 */
export function splitChunks(text: string, rule: ChunkRule): RawChunk[] {
  const source = normalizeSource(text);
  if (source.trim() === '') return [];

  if (rule.mode === 'paragraph') {
    return finalize(splitParagraphs(source, rule), rule);
  }
  if (rule.mode === 'custom') {
    const separator = rule.separator === '' ? '\n' : rule.separator;
    return finalize(source.split(separator), rule);
  }
  return finalize(splitByToken(source, rule), rule);
}
