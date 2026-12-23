/**
 * 039 意图聚焦 LLM 模式：step1 / step2 输出解析（严格白名单，不做语义纠正）。
 */
import {
  LLM_FOCUS_MAX_SELECTED_CONCEPTS,
  LLM_FOCUS_MAX_SELECTED_SKILLS,
} from './prompts.js';
import type { FocusedConceptRef } from './types.js';

export type LlmParseResult<T> = { ok: true; data: T } | { ok: false };

/** step2 概念白名单键：`ontologyId \u0000 name` */
export function conceptSelectionKey(ontologyId: string, name: string): string {
  return `${ontologyId}\u0000${name}`;
}

/**
 * 允许模型输出整体包在 Markdown 代码块里（```json ... ```）；
 * 除此之外必须是严格 JSON（尾随字符、多段内容一律失败）。
 */
export function stripJsonFence(raw: string): string {
  let text = raw.trim();
  if (!text.startsWith('```')) return text;
  const firstNewline = text.indexOf('\n');
  if (firstNewline === -1) return text;
  text = text.slice(firstNewline + 1).trim();
  if (text.endsWith('```')) text = text.slice(0, -3).trim();
  return text;
}

function parseObject(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(stripJsonFence(raw));
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * step1：`{"skills": ["技能名"]}`。
 *
 * `{"skills": []}` 是合法空选择（返回空数组）；结构缺失 / 非数组 / 非法 JSON → `ok: false`。
 * 白名单外的名字丢弃（不因个别编造名整体失败）；去重保序，最多 3 个。
 */
export function parseSkillSelection(
  raw: string,
  allowedNames: ReadonlySet<string>,
): LlmParseResult<string[]> {
  const object = parseObject(raw);
  if (!object || !Array.isArray(object.skills)) return { ok: false };
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of object.skills) {
    if (typeof item !== 'string') continue;
    if (!allowedNames.has(item)) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    names.push(item);
    if (names.length >= LLM_FOCUS_MAX_SELECTED_SKILLS) break;
  }
  return { ok: true, data: names };
}

/**
 * step2：`{"concepts": [{"ontology_id": "...", "name": "..."}]}`。
 *
 * 白名单精确匹配 `(ontology_id, name)`；元素结构不完整的条目丢弃；
 * 去重保序，最多 10 个；`{"concepts": []}` 合法（返回空数组）。
 */
export function parseConceptSelection(
  raw: string,
  allowedKeys: ReadonlySet<string>,
): LlmParseResult<FocusedConceptRef[]> {
  const object = parseObject(raw);
  if (!object || !Array.isArray(object.concepts)) return { ok: false };
  const refs: FocusedConceptRef[] = [];
  const seen = new Set<string>();
  for (const item of object.concepts) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const ontologyId = record.ontology_id;
    const name = record.name;
    if (typeof ontologyId !== 'string' || ontologyId === '') continue;
    if (typeof name !== 'string' || name === '') continue;
    const key = conceptSelectionKey(ontologyId, name);
    if (!allowedKeys.has(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ ontologyId, name });
    if (refs.length >= LLM_FOCUS_MAX_SELECTED_CONCEPTS) break;
  }
  return { ok: true, data: refs };
}
