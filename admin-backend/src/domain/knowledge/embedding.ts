/**
 * 本地兜底向量化：把文本映射为固定维度向量的**确定性哈希向量**（feature hashing）。
 *
 * POC 阶段不接 embedding 模型也能让「向量检索 / 混合检索」跑通并有可比的相似度；
 * 正式方案由外部 Python 服务（向量模型 + Milvus）接管，本文件即降级兜底。
 */
import { tokenize } from './text.js';

export const LOCAL_EMBED_DIM = 256;

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** FNV-1a 32 位哈希（无符号） */
export function fnv1a(text: string): number {
  let hash = FNV_OFFSET;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 文本 → 256 维 L2 归一化向量。
 *
 * 词项用 `tokenize`（中文 2-gram + 英文词），词频做 `1 + ln(tf)` 加权，
 * 每个词项的哈希决定落桶与符号（带符号哈希，降低碰撞偏差）。
 */
export function localEmbed(text: string): number[] {
  const vec = new Array<number>(LOCAL_EMBED_DIM).fill(0);
  const tf = new Map<string, number>();
  for (const token of tokenize(text)) tf.set(token, (tf.get(token) ?? 0) + 1);
  if (tf.size === 0) {
    // 无有效词项（如纯符号）：退化为字符级哈希，保证非零向量
    for (const ch of text.trim()) {
      const h = fnv1a(ch);
      const idx = h % LOCAL_EMBED_DIM;
      const sign = (h >>> 31) === 1 ? -1 : 1;
      vec[idx] = (vec[idx] ?? 0) + sign;
    }
  } else {
    for (const [token, count] of tf) {
      const h = fnv1a(token);
      const idx = h % LOCAL_EMBED_DIM;
      const sign = (h >>> 31) === 1 ? -1 : 1;
      vec[idx] = (vec[idx] ?? 0) + sign * (1 + Math.log(count));
    }
  }

  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  return vec.map((v) => Math.round((v / norm) * 1e6) / 1e6);
}

/** 余弦相似度（维度不等时按较短维度截断；零向量返回 0） */
export function cosine(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
