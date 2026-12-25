import { parse as parseYaml } from 'yaml';

export const TERM_MAPPING_FILE = 'term_mapping.json';
/** 部署产物中的合并术语表路径（相对数字人目录，跨全部关联本体合并为一张表） */
export const MERGED_TERM_MAPPING_REL = `ontology/${TERM_MAPPING_FILE}`;

const VALUE_SEPARATOR = '；';

export interface TermMappingResult {
  json: string;
  entries: number;
  /** 降级原因；空数组表示一切正常 */
  warnings: string[];
}

export interface TermTableResult {
  table: Record<string, string>;
  /** 降级原因；空数组表示一切正常 */
  warnings: string[];
}

export function renderTermMapping(table: Readonly<Record<string, string>>): string {
  return `${JSON.stringify(table, null, 2)}\n`;
}

/**
 * 提取单个本体的术语表：`concepts[].terms` 每一项为 key，所属 concept 的 `title` 为 value。
 * 同一 term 命中多个 concept 时 value 按 concepts 原序用 `；` 合并、title 去重。
 */
export function extractTermTable(raw: string): TermTableResult {
  const warnings: string[] = [];
  const concepts = readConcepts(raw, warnings);

  const merged = new Map<string, string[]>();
  let titleless = 0;

  for (const item of concepts) {
    const concept = asRecord(item);
    const title = textOf(concept.title);
    const terms = Array.isArray(concept.terms) ? concept.terms : [];
    if (title === null) {
      if (terms.length > 0) titleless++;
      continue;
    }
    for (const rawTerm of terms) {
      const term = textOf(rawTerm);
      if (term === null) continue;
      const titles = merged.get(term);
      if (titles === undefined) {
        merged.set(term, [title]);
        continue;
      }
      if (!titles.includes(title)) titles.push(title);
    }
  }

  if (titleless > 0) warnings.push(`${titleless} 个 concept 缺 title，其 terms 已跳过`);

  const table: Record<string, string> = {};
  for (const [term, titles] of merged) table[term] = titles.join(VALUE_SEPARATOR);
  return { table, warnings };
}

/** 单个本体的术语字典（保留纯函数入口，供单测与单本体语义复用） */
export function buildTermMapping(raw: string): TermMappingResult {
  const { table, warnings } = extractTermTable(raw);
  return { json: renderTermMapping(table), entries: Object.keys(table).length, warnings };
}

/**
 * 跨本体合并：同名 term 的 value 用 `；` 拼接，按传入表顺序、值首次出现顺序去重。
 * 调用方须先按场景名/本体名排序各表，保证每次部署产物逐字节稳定。
 */
export function mergeTermTables(
  tables: readonly Readonly<Record<string, string>>[],
): Record<string, string> {
  const merged = new Map<string, string[]>();
  for (const table of tables) {
    for (const [term, value] of Object.entries(table)) {
      if (term === '') continue;
      const parts = value
        .split(VALUE_SEPARATOR)
        .map((part) => part.trim())
        .filter((part) => part !== '');
      if (parts.length === 0) continue;
      let values = merged.get(term);
      if (values === undefined) {
        values = [];
        merged.set(term, values);
      }
      for (const part of parts) {
        if (!values.includes(part)) values.push(part);
      }
    }
  }
  const doc: Record<string, string> = {};
  for (const [term, values] of merged) doc[term] = values.join(VALUE_SEPARATOR);
  return doc;
}

/**
 * 取 `concepts` 数组；任何异常都收敛为"空数组 + warning"。
 *
 * 与 `metadata.ts` 的差异：那里解析失败是**拒绝导入**（`VALIDATION_FAILED`），
 * 这里只是派生文件，失败必须放行（FR-006）。
 */
function readConcepts(raw: string, warnings: string[]): unknown[] {
  let data: unknown;
  try {
    data = parseYaml(raw);
  } catch (err) {
    warnings.push(`ontology.yaml 不是合法 YAML：${(err as Error).message}`);
    return [];
  }
  const record = asRecord(data);
  const concepts = record.concepts;
  if (concepts === undefined || concepts === null) return [];
  if (!Array.isArray(concepts)) {
    warnings.push('concepts 不是数组，按空处理');
    return [];
  }
  return concepts;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 文本归一：去首尾空白后为空即 `null`（数字形式的 term/title 不采用，避免把 `1` 当术语） */
function textOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
