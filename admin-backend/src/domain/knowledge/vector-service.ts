/**
 * 外部知识库向量服务客户端（`VECTOR_SERVICE_URL` → optagent/knowledge-service）。
 *
 * 契约（详见 specs/038-agent-knowledge-mount/contracts/knowledge-service-rest.md）：
 *   POST `{基址}/search`  检索  { kb_name, query, mode, top_k, thresholds: { summary, text } }
 *                      → { hits: KbSearchHit[], total_chunks?, note? }
 *   POST `{基址}/ingest`  切片入库  { kb_name, file_id, file_name, chunks: [{ index, text, tokens, summary, keywords, questions }] }
 *                      → { inserted }
 *   POST `{基址}/delete`  删除向量  { kb_name, file_id? } → { deleted }
 *
 * 知识库不提供本地检索兜底：`/search` 失败（非 2xx / 超时 / 网络异常 / 响应非法）直接抛
 * `ADM_KB_VECTOR_SERVICE_UNAVAILABLE`（503）；`/ingest` 失败则让切片任务失败并提示重试
 * （避免"界面已切片、实际查不到"的静默不一致）；`/delete` 是尽力而为（失败只记日志，不阻塞本地删除）。
 */
import type { Logger } from 'pino';
import { ApiError } from '../api-error.js';
import { ERROR_CODES } from '../error-codes.js';
import type { KbSearchHit, KbSearchMode } from './types.js';

interface ExternalSearchRequest {
  kb_name: string;
  /** 多知识库并集检索（非空时忽略 `kb_name`，传并集筛选） */
  kb_names?: string[];
  query: string;
  mode: KbSearchMode;
  top_k: number;
  thresholds: { summary: number; text: number };
}

interface ExternalSearchOutcome {
  hits: KbSearchHit[];
  total_chunks: number | null;
  note: string;
}

export interface VectorServiceOptions {
  url: string;
  timeoutMs: number;
  logger?: Logger;
}

interface ExternalIngestChunk {
  index: number;
  text: string;
  tokens: number;
  summary: string;
  keywords: string[];
  questions: string[];
}

interface ExternalIngestRequest {
  kb_name: string;
  file_id: string;
  file_name: string;
  chunks: ExternalIngestChunk[];
}

interface ExternalIngestOutcome {
  ok: boolean;
  inserted: number;
  error: string;
}

interface ExternalDeleteRequest {
  kb_name: string;
  file_id?: string;
}

function toNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** 取非 2xx 响应的错误说明（FastAPI 的 `{detail: "..."}` 优先，其次原始文本前 200 字） */
async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (text === '') return '';
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (typeof parsed.detail === 'string') return parsed.detail.slice(0, 300);
      if (Array.isArray(parsed.detail)) return JSON.stringify(parsed.detail).slice(0, 300);
    } catch {
      /* 非 JSON 响应：走原始文本 */
    }
    return text.slice(0, 300);
  } catch {
    return '';
  }
}

/** 把外部服务的 hit 归一成内部结构（字段缺失给缺省值，不信任外部返回形状） */
function normalizeHit(raw: unknown, fallbackKbName: string): KbSearchHit | null {
  if (raw === null || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const text = typeof item.text === 'string' ? item.text : '';
  if (text === '') return null;
  const hit: KbSearchHit = {
    kb_name: typeof item.kb_name === 'string' ? item.kb_name : fallbackKbName,
    file_id: typeof item.file_id === 'string' ? item.file_id : '',
    file_name: typeof item.file_name === 'string' ? item.file_name : '',
    chunk_index: toNumber(item.chunk_index, 0),
    text,
    summary: typeof item.summary === 'string' ? item.summary : '',
    keywords: toStringArray(item.keywords),
    questions: toStringArray(item.questions),
    score: toNumber(item.score, 0),
  };
  if (typeof item.keyword_score === 'number') hit.keyword_score = item.keyword_score;
  if (typeof item.vector_score === 'number') hit.vector_score = item.vector_score;
  if (item.vector_path === 'summary' || item.vector_path === 'chunk') {
    hit.vector_path = item.vector_path;
  }
  return hit;
}

/** 调外部检索服务；失败（非 2xx / 超时 / 网络异常 / 响应非法）抛 `ADM_KB_VECTOR_SERVICE_UNAVAILABLE` */
export async function externalSearch(
  request: ExternalSearchRequest,
  options: VectorServiceOptions,
): Promise<ExternalSearchOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetch(joinUrl(options.url, '/search'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const detail = await readErrorDetail(response);
      options.logger?.warn(
        { event: 'knowledge.vector_service.http_error', status: response.status, detail },
        '外部检索服务返回非 2xx',
      );
      throw new ApiError(
        ERROR_CODES.ADM_KB_VECTOR_SERVICE_UNAVAILABLE,
        `外部检索服务不可用（HTTP ${response.status}${detail === '' ? '' : `：${detail}`}）`,
      );
    }
    const payload = (await response.json()) as Record<string, unknown>;
    const rawHits = Array.isArray(payload.hits) ? payload.hits : [];
    const hits = rawHits
      .map((item) => normalizeHit(item, request.kb_name))
      .filter((item): item is KbSearchHit => item !== null);
    return {
      hits,
      total_chunks: typeof payload.total_chunks === 'number' ? payload.total_chunks : null,
      note: typeof payload.note === 'string' ? payload.note : '',
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const message = errorMessage(err);
    options.logger?.warn(
      { event: 'knowledge.vector_service.failed', err: message },
      '外部检索服务调用失败',
    );
    throw new ApiError(
      ERROR_CODES.ADM_KB_VECTOR_SERVICE_UNAVAILABLE,
      `外部检索服务不可用（${message}）`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** 切片完成后推送到向量库（`POST /ingest`）；失败返回 ok=false 与原因 */
export async function ingestExternal(
  request: ExternalIngestRequest,
  options: VectorServiceOptions,
): Promise<ExternalIngestOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetch(joinUrl(options.url, '/ingest'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const detail = await readErrorDetail(response);
      const message = `HTTP ${response.status}${detail === '' ? '' : `：${detail}`}`;
      options.logger?.warn(
        { event: 'knowledge.vector_service.ingest_failed', kb: request.kb_name, file_id: request.file_id, status: response.status, detail },
        '外部向量库入库失败',
      );
      return { ok: false, inserted: 0, error: message };
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const inserted = typeof payload.inserted === 'number' ? payload.inserted : request.chunks.length;
    options.logger?.info(
      { event: 'knowledge.vector_service.ingested', kb: request.kb_name, file_id: request.file_id, inserted },
      '切片已写入外部向量库',
    );
    return { ok: true, inserted, error: '' };
  } catch (err) {
    const message = errorMessage(err);
    options.logger?.warn(
      { event: 'knowledge.vector_service.ingest_failed', kb: request.kb_name, file_id: request.file_id, err: message },
      '外部向量库入库调用失败',
    );
    return { ok: false, inserted: 0, error: message };
  } finally {
    clearTimeout(timer);
  }
}

/** 删除文件 / 整个知识库的向量（`POST /delete`，尽力而为：失败只记日志不抛错） */
export async function deleteExternal(
  request: ExternalDeleteRequest,
  options: VectorServiceOptions,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetch(joinUrl(options.url, '/delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      options.logger?.warn(
        { event: 'knowledge.vector_service.delete_failed', kb: request.kb_name, file_id: request.file_id, status: response.status },
        '外部向量库删除失败（本地已删除，向量可能残留）',
      );
      return false;
    }
    return true;
  } catch (err) {
    options.logger?.warn(
      { event: 'knowledge.vector_service.delete_failed', kb: request.kb_name, file_id: request.file_id, err: errorMessage(err) },
      '外部向量库删除调用失败（本地已删除，向量可能残留）',
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
}
