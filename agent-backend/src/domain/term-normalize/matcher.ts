export const MIN_TERM_LENGTH = 2;

/** 部署期跨本体/多 concept 合并术语值时的分隔符（与平台侧 017 同口径） */
export const TERM_VALUE_SEPARATOR = '；';

export interface TermMatch {
  term: string;
  /** 按 `；` 拆分后的候选表述（>=2 时前端需要用户勾选其一） */
  options: string[];
  start: number;
  end: number;
}

export interface NormalizeResult {
  applied: boolean;
  matches: TermMatch[];
}

interface TrieNode {
  children: Map<string, TrieNode>;
  options?: string[];
}

export function normalizeByTerms(
  text: string,
  table: Readonly<Record<string, string>>,
  minLength: number = MIN_TERM_LENGTH,
): NormalizeResult {
  const root = buildTrie(table, minLength);
  // 按码点切分并记录 UTF-16 偏移：中文为主，但 emoji / 生僻字不得把高亮下标算错
  const points = Array.from(text);
  const offsets: number[] = [];
  let cursor = 0;
  for (const point of points) {
    offsets.push(cursor);
    cursor += point.length;
  }
  const endOffset = (index: number): number =>
    index < points.length ? (offsets[index] as number) : text.length;

  const matches: TermMatch[] = [];
  let i = 0;

  while (i < points.length) {
    let node = root;
    let j = i;
    let bestEnd = -1;
    let bestOptions: string[] | undefined;

    while (j < points.length) {
      const next = node.children.get(points[j] as string);
      if (next === undefined) break;
      node = next;
      j += 1;
      if (node.options !== undefined) {
        bestEnd = j;
        bestOptions = node.options;
      }
    }

    if (bestOptions !== undefined) {
      const term = points.slice(i, bestEnd).join('');
      // 仅一个候选且与术语本身相同 → 视为无需替换，但仍按最长匹配吞掉，避免拆成短术语
      if (!(bestOptions.length === 1 && bestOptions[0] === term)) {
        matches.push({
          term,
          options: bestOptions,
          start: offsets[i] as number,
          end: endOffset(bestEnd),
        });
      }
      i = bestEnd;
      continue;
    }

    i += 1;
  }

  return { applied: matches.length > 0, matches };
}

function buildTrie(
  table: Readonly<Record<string, string>>,
  minLength: number,
): TrieNode {
  const root: TrieNode = { children: new Map() };
  for (const [term, value] of Object.entries(table)) {
    const points = Array.from(term);
    if (points.length < minLength || value === '') continue;
    const options = splitOptions(value);
    if (options.length === 0) continue;
    let node = root;
    for (const point of points) {
      let next = node.children.get(point);
      if (next === undefined) {
        next = { children: new Map() };
        node.children.set(point, next);
      }
      node = next;
    }
    node.options = options;
  }
  return root;
}

/** 按 `；` 拆候选值：去首尾空白、去空串、去重，保持原序 */
export function splitOptions(value: string): string[] {
  const options: string[] = [];
  for (const part of value.split(TERM_VALUE_SEPARATOR)) {
    const trimmed = part.trim();
    if (trimmed !== '' && !options.includes(trimmed)) options.push(trimmed);
  }
  return options;
}
