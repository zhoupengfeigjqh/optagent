/**
 * 知识库文本处理：分词（BM25 检索用）、token 估算、本地标签抽取（无 LLM 时的兜底）。
 *
 * 全部是纯函数，便于单测；不依赖第三方分词库（POC 零额外依赖）。
 */

const CJK = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const ASCII_WORD = /[A-Za-z0-9_]/;

/** 常见虚词/停用词（只用于本地关键词抽取，不用于 BM25 分词） */
const STOPWORDS = new Set<string>([
  '的', '了', '和', '是', '在', '有', '与', '及', '或', '为', '对', '等', '中', '上', '下',
  '我们', '你们', '他们', '这个', '那个', '一个', '以及', '进行', '可以', '需要', '通过',
  '如果', '但是', '因为', '所以', '就是', '没有', '什么', '怎么', '如何', '这些', '那些',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'be', 'by',
  'with', 'that', 'this', 'it', 'as', 'at', 'from', 'was', 'were', 'will', 'not',
]);

/** 中文单字停用词（本地关键词抽取时做子串过滤） */
const STOP_CHARS = new Set<string>(['的', '了', '和', '是', '在', '有', '与', '及', '或', '为', '对', '等', '中', '上', '下']);

/**
 * 动词/虚字：本地关键词抽取时用于剔除"跨词边界"的假词（如"检查散热"切出的"查散"）。
 * 词频 ≥ 2 的候选不受此限制（重复出现的多半是固定搭配）。
 */
const FUNCTION_CHARS = new Set<string>([
  '的', '了', '和', '是', '在', '有', '与', '及', '或', '为', '对', '于', '等', '中', '上', '下',
  '时', '应', '先', '再', '需', '可', '并', '把', '被', '将', '后', '前', '要', '会', '能', '不',
  '无', '未', '已', '查', '测', '检', '看', '做', '用', '使', '按', '从', '到', '这', '那',
  '否', '若', '如', '则', '均', '须', '且', '很', '更', '最', '得', '地', '着',
]);

/**
 * BM25 分词：中文按连续汉字切 2-gram（单字成词则取 1-gram），英文/数字按词切并小写。
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  let kind: 'cjk' | 'ascii' | '' = '';

  const flush = (): void => {
    if (buf === '') return;
    if (kind === 'ascii') {
      out.push(buf.toLowerCase());
    } else if (buf.length === 1) {
      out.push(buf);
    } else {
      for (let i = 0; i + 1 < buf.length; i += 1) out.push(buf.slice(i, i + 2));
    }
    buf = '';
    kind = '';
  };

  for (const ch of text) {
    if (CJK.test(ch)) {
      if (kind !== 'cjk') flush();
      kind = 'cjk';
      buf += ch;
    } else if (ASCII_WORD.test(ch)) {
      if (kind !== 'ascii') flush();
      kind = 'ascii';
      buf += ch;
    } else {
      flush();
    }
  }
  flush();
  return out;
}

/** token 估算：中文 1 字 ≈ 1 token，英文/数字 1 词 ≈ 1 token */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let words = 0;
  let inWord = false;
  for (const ch of text) {
    if (CJK.test(ch)) {
      cjk += 1;
      inWord = false;
    } else if (ASCII_WORD.test(ch)) {
      if (!inWord) {
        words += 1;
        inWord = true;
      }
    } else {
      inWord = false;
    }
  }
  return cjk + words;
}

/** 句子切分（中英文句末标点 + 换行） */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    buf += ch;
    if ('。！？!?;\n'.includes(ch)) {
      const trimmed = buf.trim();
      if (trimmed !== '') out.push(trimmed);
      buf = '';
    }
  }
  const tail = buf.trim();
  if (tail !== '') out.push(tail);
  return out;
}

/**
 * 本地关键词抽取：重复出现的多字短语优先（比 2-gram 更像"术语"），
 * 再用 2-gram 词频补足；停用词、纯数字、跨词边界的假词都过滤掉。
 */
export function localKeywords(text: string, limit = 5): string[] {
  // 1) 重复出现的短语（3~8 字，出现 ≥2 次）：如"货叉伸出超时"
  const runs = text.match(/[\u4e00-\u9fff]+/g) ?? [];
  const phraseCount = new Map<string, number>();
  for (const run of runs) {
    for (let n = 3; n <= 8; n += 1) {
      for (let i = 0; i + n <= run.length; i += 1) {
        const gram = run.slice(i, i + n);
        phraseCount.set(gram, (phraseCount.get(gram) ?? 0) + 1);
      }
    }
  }
  const repeatedPhrases = [...phraseCount.entries()]
    .filter(([phrase, count]) => count >= 2 && ![...phrase].some((ch) => STOP_CHARS.has(ch)))
    // 被更长的重复短语包含的丢掉（"货叉伸" ⊂ "货叉伸出超时"）
    .filter(([phrase, count]) =>
      ![...phraseCount.entries()].some(
        ([other, otherCount]) =>
          other.length > phrase.length && otherCount >= count && other.includes(phrase),
      ),
    )
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .map(([phrase]) => phrase)
    .slice(0, 3);

  const counts = new Map<string, number>();
  const bump = (token: string): void => {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  };

  // 中文 2-gram（过滤含停用单字或整体为停用词的）
  let buf = '';
  const flushCjk = (): void => {
    if (buf.length >= 2) {
      for (let i = 0; i + 1 < buf.length; i += 1) {
        const gram = buf.slice(i, i + 2);
        if (STOPWORDS.has(gram) || STOP_CHARS.has(gram[0]!) || STOP_CHARS.has(gram[1]!)) continue;
        bump(gram);
      }
    }
    buf = '';
  };
  let word = '';
  const flushWord = (): void => {
    const lower = word.toLowerCase();
    if (lower.length >= 2 && !STOPWORDS.has(lower)) bump(lower);
    word = '';
  };
  for (const ch of text) {
    if (CJK.test(ch)) {
      flushWord();
      buf += ch;
    } else if (ASCII_WORD.test(ch)) {
      flushCjk();
      word += ch;
    } else {
      flushCjk();
      flushWord();
    }
  }
  flushCjk();
  flushWord();

  const ranked = [...counts.entries()]
    .filter(([token, count]) => {
      if (/^[0-9]+$/.test(token)) return false; // 纯数字不适合当关键词
      if (count > 1) return true;
      // 只出现一次且含动词/虚字：多为跨词边界的假词（"检查散热" → "查散"）
      return !FUNCTION_CHARS.has(token[0]!) && !FUNCTION_CHARS.has(token[1] ?? '');
    })
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .map(([token]) => token);

  // 去冗余：已被选中的关键词包含的新词跳过（如已有"故障"，不再选"障处"）
  const picked: string[] = [...repeatedPhrases];
  for (const token of ranked) {
    if (picked.length >= limit) break;
    if (picked.some((p) => p.includes(token) || token.includes(p))) continue;
    picked.push(token);
  }
  return picked;
}

/** 本地摘要：取首个句子并截断到 `maxChars` 字符以内 */
export function localSummary(text: string, maxChars = 50): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact === '') return '';
  const first = splitSentences(compact)[0] ?? compact;
  const normalized = first.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** 本地预定义问题：围绕关键词按固定句式生成 3~5 个问题 */
export function localQuestions(keywords: string[], limit = 4): string[] {
  const k = keywords.filter((item) => item !== '');
  if (k.length === 0) return [];
  const templates: Array<(a: string, b: string) => string> = [
    (a) => `${a}的定义是什么？`,
    (a, b) => `${a}与${b}之间有什么关系？`,
    (a) => `如何处理${a}相关的问题？`,
    (a) => `${a}有哪些关键要点或注意事项？`,
    (a) => `出现${a}异常时应如何排查？`,
  ];
  const out: string[] = [];
  for (let i = 0; i < templates.length && out.length < limit; i += 1) {
    const a = k[i % k.length]!;
    const b = k[(i + 1) % k.length]!;
    out.push(templates[i]!(a, b));
  }
  return out;
}
