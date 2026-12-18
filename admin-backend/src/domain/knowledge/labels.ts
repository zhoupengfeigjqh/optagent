/**
 * 切片标签（`FR-M2`）：关键词 / 摘要 / 预定义问题。
 *
 * LLM 优先（OpenAI 兼容 `/chat/completions`），未配置或调用失败时回落本地规则
 * （`localLabels`），保证切片任务不会因为没配模型而整体失败。
 */
import type { Logger } from 'pino';
import { localKeywords, localQuestions, localSummary } from './text.js';

export interface ChunkLabels {
  keywords: string[];
  summary: string;
  questions: string[];
}

export interface LabelerOptions {
  apiUrl: string | null;
  apiKey: string | null;
  model: string;
  timeoutMs: number;
  logger?: Logger;
}

export interface LabelOutcome {
  labels: ChunkLabels;
  by: 'llm' | 'local';
  /** LLM 调用失败时的原因（用于前端/日志提示） */
  warning?: string;
}

const KEYWORD_MAX = 5;
const SUMMARY_MAX = 50;
const QUESTION_MAX = 5;

export function localLabels(text: string): ChunkLabels {
  const keywords = localKeywords(text, KEYWORD_MAX);
  return {
    keywords,
    summary: localSummary(text, SUMMARY_MAX),
    questions: localQuestions(keywords, 4),
  };
}

function buildPrompt(text: string): string {
  return [
    '你是物流设备运维知识库的文本标注助手。请阅读下面的切片文本，输出严格的 JSON（不要解释、不要代码块）。',
    'JSON 结构：{"keywords": string[], "summary": string, "questions": string[]}',
    '要求：',
    `1. keywords：3-${KEYWORD_MAX} 个最能代表内容的关键词或术语（名词短语，不要整句）；`,
    `2. summary：不超过 ${SUMMARY_MAX} 字的中文摘要；`,
    `3. questions：3-${QUESTION_MAX} 个围绕该内容的用户可能会问的问题（完整问句）。`,
    '',
    '切片文本：',
    '"""',
    text,
    '"""',
  ].join('\n');
}

function asStringArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed);
    }
    if (out.length >= limit) break;
  }
  return out;
}

function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1]!.trim() : trimmed;
}

/** 解析 LLM 返回；字段缺失或类型不符时返回 null（调用方回落本地） */
export function parseLabelJson(content: string): ChunkLabels | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(content));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;
  const keywords = asStringArray(raw.keywords, KEYWORD_MAX);
  const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, SUMMARY_MAX) : '';
  const questions = asStringArray(raw.questions, QUESTION_MAX);
  if (keywords.length === 0 && summary === '' && questions.length === 0) return null;
  return { keywords, summary, questions };
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

async function callLlm(
  text: string,
  options: LabelerOptions,
): Promise<ChunkLabels | null> {
  const url = options.apiUrl;
  if (url === null || url === '') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.apiKey !== null && options.apiKey !== '') {
      headers.Authorization = `Bearer ${options.apiKey}`;
    }
    const response = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: options.model,
        temperature: 0.2,
        stream: false,
        messages: [
          { role: 'system', content: '你只输出 JSON 对象，不输出任何解释。' },
          { role: 'user', content: buildPrompt(text) },
        ],
      }),
    });
    if (!response.ok) {
      options.logger?.warn(
        { event: 'knowledge.label.llm_http_error', status: response.status },
        'LLM 标签生成返回非 2xx，回落本地规则',
      );
      return null;
    }
    const payload = (await response.json()) as ChatCompletionResponse;
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') return null;
    return parseLabelJson(content);
  } finally {
    clearTimeout(timer);
  }
}

/** 对单个切片打标签：LLM 优先，失败/未配置回落本地规则 */
export async function labelChunk(text: string, options: LabelerOptions): Promise<LabelOutcome> {
  if (options.apiUrl === null || options.apiUrl === '') {
    return { labels: localLabels(text), by: 'local' };
  }
  try {
    const llm = await callLlm(text, options);
    if (llm !== null) {
      const fallback = localLabels(text);
      return {
        labels: {
          keywords: llm.keywords.length > 0 ? llm.keywords : fallback.keywords,
          summary: llm.summary !== '' ? llm.summary : fallback.summary,
          questions: llm.questions.length > 0 ? llm.questions : fallback.questions,
        },
        by: 'llm',
      };
    }
    return {
      labels: localLabels(text),
      by: 'local',
      warning: 'LLM 返回内容无法解析，已回落本地规则',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    options.logger?.warn(
      { event: 'knowledge.label.llm_failed', err: message },
      'LLM 标签生成失败，回落本地规则',
    );
    return { labels: localLabels(text), by: 'local', warning: `LLM 调用失败：${message}` };
  }
}
