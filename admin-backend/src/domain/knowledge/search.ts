/**
 * 三种检索（`FR-M4`）：关键词（BM25）/ 向量（摘要优先、切片兜底）/ 混合（RRF 融合）。
 *
 * 全部在本地内存索引上计算（POC 兜底引擎）；外部向量服务接入后由 `vector-service.ts`
 * 转发，本文件同时是降级时的实现。
 */
import { cosine, localEmbed } from './embedding.js';
import { tokenize } from './text.js';
import type { KbChunk, KbSearchHit, KbSearchMode, KbSearchResult } from './types.js';

export interface IndexedChunk {
  file_id: string;
  file_name: string;
  chunk: KbChunk;
}

export interface KnowledgeIndex {
  docs: IndexedChunk[];
  /** 每篇切片的词频表 */
  termFreqs: Array<Map<string, number>>;
  lengths: number[];
  avgLength: number;
  /** 文档频率 */
  docFreq: Map<string, number>;
}

const BM25_K1 = 1.5;
const BM25_B = 0.75;
/** RRF 常数（经典取值 60） */
export const RRF_K = 60;

export function buildIndex(
  entries: Array<{ file_id: string; file_name: string; chunks: KbChunk[] }>,
): KnowledgeIndex {
  const docs: IndexedChunk[] = [];
  for (const entry of entries) {
    for (const chunk of entry.chunks) {
      docs.push({ file_id: entry.file_id, file_name: entry.file_name, chunk });
    }
  }

  const termFreqs: Array<Map<string, number>> = [];
  const lengths: number[] = [];
  const docFreq = new Map<string, number>();
  let totalLength = 0;

  for (const doc of docs) {
    const tokens = tokenize(doc.chunk.text);
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    termFreqs.push(tf);
    lengths.push(tokens.length);
    totalLength += tokens.length;
    for (const token of tf.keys()) docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
  }

  return {
    docs,
    termFreqs,
    lengths,
    avgLength: docs.length === 0 ? 0 : totalLength / docs.length,
    docFreq,
  };
}

function makeHit(doc: IndexedChunk, score: number): KbSearchHit {
  const chunk = doc.chunk;
  return {
    file_id: doc.file_id,
    file_name: doc.file_name,
    chunk_index: chunk.index,
    text: chunk.text,
    summary: chunk.summary,
    keywords: chunk.keywords,
    questions: chunk.questions,
    score,
  };
}

export interface KeywordRankItem {
  doc: IndexedChunk;
  score: number;
}

/** 关键词检索：BM25 打分，只保留得分 > 0 的切片，按分降序 */
export function keywordRank(index: KnowledgeIndex, query: string): KeywordRankItem[] {
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0 || index.docs.length === 0) return [];
  const n = index.docs.length;

  const scored: KeywordRankItem[] = [];
  index.docs.forEach((doc, i) => {
    const tf = index.termFreqs[i]!;
    const dl = index.lengths[i]!;
    let score = 0;
    for (const token of queryTokens) {
      const f = tf.get(token) ?? 0;
      if (f === 0) continue;
      const df = index.docFreq.get(token) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += idf * ((f * (BM25_K1 + 1)) / (f + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / (index.avgLength || 1))));
    }
    if (score > 0) scored.push({ doc, score });
  });

  return scored.sort((a, b) => b.score - a.score || a.doc.chunk.index - b.doc.chunk.index);
}

export interface VectorRankItem {
  doc: IndexedChunk;
  score: number;
  path: 'summary' | 'chunk';
}

export interface VectorThresholds {
  summary: number;
  text: number;
}

/**
 * 向量检索：切片有摘要 → 与摘要向量比、按摘要阈值过滤；无摘要 → 与切片向量比、按切片阈值过滤。
 * 摘要命中后返回的仍是切片正文（`text`）。
 */
export function vectorRank(
  index: KnowledgeIndex,
  query: string,
  thresholds: VectorThresholds,
): VectorRankItem[] {
  if (index.docs.length === 0) return [];
  const queryVector = localEmbed(query);
  const scored: VectorRankItem[] = [];

  for (const doc of index.docs) {
    const chunk = doc.chunk;
    const hasSummary = chunk.summary !== '' && chunk.summary_vector.length > 0;
    const target = hasSummary ? chunk.summary_vector : chunk.vector;
    const threshold = hasSummary ? thresholds.summary : thresholds.text;
    const score = Math.round(cosine(queryVector, target) * 1e4) / 1e4;
    if (score >= threshold && score > 0) {
      scored.push({ doc, score, path: hasSummary ? 'summary' : 'chunk' });
    }
  }

  return scored.sort((a, b) => b.score - a.score || a.doc.chunk.index - b.doc.chunk.index);
}

export interface SearchRequest {
  query: string;
  mode: KbSearchMode;
  topK: number;
  thresholds: VectorThresholds;
}

export interface LocalSearchOutcome {
  hits: KbSearchHit[];
  total_chunks: number;
}

function keywordPath(index: KnowledgeIndex, query: string, topK: number): KbSearchHit[] {
  return keywordRank(index, query)
    .slice(0, topK)
    .map((item) => {
      const hit = makeHit(item.doc, Math.round(item.score * 1e4) / 1e4);
      hit.keyword_score = Math.round(item.score * 1e4) / 1e4;
      return hit;
    });
}

function vectorPath(index: KnowledgeIndex, query: string, topK: number, thresholds: VectorThresholds): KbSearchHit[] {
  return vectorRank(index, query, thresholds)
    .slice(0, topK)
    .map((item) => {
      const hit = makeHit(item.doc, item.score);
      hit.vector_score = item.score;
      hit.vector_path = item.path;
      return hit;
    });
}

/** 本地引擎执行一次检索（不含耗时与降级标记，由调用方补） */
export function localSearch(index: KnowledgeIndex, request: SearchRequest): LocalSearchOutcome {
  const total = index.docs.length;
  const topK = Math.max(1, Math.min(50, request.topK));

  if (request.mode === 'keyword') {
    return { hits: keywordPath(index, request.query, topK), total_chunks: total };
  }
  if (request.mode === 'vector') {
    return { hits: vectorPath(index, request.query, topK, request.thresholds), total_chunks: total };
  }

  // hybrid：两路各取候选集，RRF 融合
  const candidateN = Math.max(topK * 3, 20);
  const keywordItems = keywordRank(index, request.query).slice(0, candidateN);
  const vectorItems = vectorRank(index, request.query, request.thresholds).slice(0, candidateN);

  const fused = new Map<string, { hit: KbSearchHit; rrf: number }>();
  const keyOf = (doc: IndexedChunk): string => `${doc.file_id}#${doc.chunk.index}`;

  keywordItems.forEach((item, i) => {
    const key = keyOf(item.doc);
    const entry = fused.get(key) ?? { hit: makeHit(item.doc, 0), rrf: 0 };
    entry.rrf += 1 / (RRF_K + i + 1);
    entry.hit.keyword_score = Math.round(item.score * 1e4) / 1e4;
    entry.hit.score = entry.rrf;
    fused.set(key, entry);
  });

  vectorItems.forEach((item, i) => {
    const key = keyOf(item.doc);
    const entry = fused.get(key) ?? { hit: makeHit(item.doc, 0), rrf: 0 };
    entry.rrf += 1 / (RRF_K + i + 1);
    entry.hit.vector_score = item.score;
    entry.hit.vector_path = item.path;
    entry.hit.score = entry.rrf;
    fused.set(key, entry);
  });

  const hits = [...fused.values()]
    .map((entry) => ({ ...entry.hit, score: Math.round(entry.rrf * 1e6) / 1e6 }))
    .sort((a, b) => b.score - a.score || a.chunk_index - b.chunk_index)
    .slice(0, topK);

  return { hits, total_chunks: total };
}

export function toSearchResult(
  request: SearchRequest,
  outcome: LocalSearchOutcome,
  meta: { engine: 'local' | 'external'; degraded: boolean; elapsedMs: number; note?: string },
): KbSearchResult {
  return {
    mode: request.mode,
    query: request.query,
    engine: meta.engine,
    degraded: meta.degraded,
    total_chunks: outcome.total_chunks,
    elapsed_ms: meta.elapsedMs,
    hits: outcome.hits,
    note: meta.note ?? '',
  };
}
