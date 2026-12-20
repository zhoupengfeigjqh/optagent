import { SignJWT } from 'jose';
import type { Logger } from 'pino';
import type { KnowledgeSearchMode } from '../types.js';
import { KNOWLEDGE_SEARCH_TIMEOUT_MS } from '../domain/knowledge-config.js';

const INTERNAL_ISSUER = 'optagent-agent-backend';
const INTERNAL_AUDIENCE = 'optagent-admin-internal';
const INTERNAL_SUBJECT = 'agent-backend';

export interface KnowledgeSearchHit {
  kb_name: string;
  file_id: string;
  file_name: string;
  chunk_index: number;
  text: string;
  summary: string;
  keywords: string[];
  questions: string[];
  score: number;
}

export interface KnowledgeSearchSuccess {
  note: string;
  total_chunks: number;
  elapsed_ms: number;
  hits: KnowledgeSearchHit[];
}

export interface KnowledgeSearchRequest {
  query: string;
  kb_names: string[];
  mode: KnowledgeSearchMode;
  top_k: number;
  summary_threshold: number;
  text_threshold: number;
  xRequestId?: string;
}

export class KnowledgeSearchError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'KnowledgeSearchError';
  }
}

export interface KnowledgeClientOptions {
  adminBackendUrl: string;
  authSecret?: string;
  logger?: Logger;
}

function keyOf(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

async function signServiceToken(secret: string): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  return new SignJWT({ jti: crypto.randomUUID() })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(INTERNAL_ISSUER)
    .setAudience(INTERNAL_AUDIENCE)
    .setSubject(INTERNAL_SUBJECT)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + 60)
    .sign(keyOf(secret));
}

export class KnowledgeClient {
  constructor(private readonly opts: KnowledgeClientOptions) {}

  async search(req: KnowledgeSearchRequest): Promise<KnowledgeSearchSuccess> {
    if (!this.opts.authSecret) {
      throw new KnowledgeSearchError('KNOWLEDGE_SEARCH_FAILED', '未配置内部服务凭据，无法检索知识库');
    }

    let response: Response;
    try {
      response = await fetch(`${this.opts.adminBackendUrl}/internal/knowledge/search`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${await signServiceToken(this.opts.authSecret)}`,
          ...(req.xRequestId ? { 'X-Request-Id': req.xRequestId } : {}),
        },
        body: JSON.stringify({
          query: req.query,
          kb_names: req.kb_names,
          mode: req.mode,
          top_k: req.top_k,
          summary_threshold: req.summary_threshold,
          text_threshold: req.text_threshold,
        }),
        signal: AbortSignal.timeout(KNOWLEDGE_SEARCH_TIMEOUT_MS),
      });
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'TimeoutError';
      throw new KnowledgeSearchError(
        aborted ? 'KNOWLEDGE_SEARCH_TIMEOUT' : 'KNOWLEDGE_SEARCH_FAILED',
        aborted ? '知识库检索超时，请稍后重试' : `知识库检索请求失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!response.ok) {
      const code = await readErrorCode(response);
      throw new KnowledgeSearchError(
        code ?? 'KNOWLEDGE_SEARCH_FAILED',
        await readErrorMessage(response),
      );
    }

    try {
      const payload = (await response.json()) as Record<string, unknown>;
      return normalizeSuccess(payload);
    } catch {
      throw new KnowledgeSearchError('KNOWLEDGE_SEARCH_FAILED', '知识库检索响应不是合法 JSON');
    }
  }
}

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { error?: { code?: unknown } };
    return typeof payload.error?.code === 'string' ? payload.error.code : null;
  } catch {
    return null;
  }
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { error?: { message?: unknown } };
    if (typeof payload.error?.message === 'string') return payload.error.message;
    return `知识库检索失败（HTTP ${response.status}）`;
  } catch {
    return `知识库检索失败（HTTP ${response.status}）`;
  }
}

function normalizeSuccess(payload: Record<string, unknown>): KnowledgeSearchSuccess {
  const rawHits = Array.isArray(payload.hits) ? payload.hits : [];
  const hits: KnowledgeSearchHit[] = rawHits.flatMap((raw) => {
    if (raw === null || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    return [
      {
        kb_name: typeof item.kb_name === 'string' ? item.kb_name : '',
        file_id: typeof item.file_id === 'string' ? item.file_id : '',
        file_name: typeof item.file_name === 'string' ? item.file_name : '',
        chunk_index: typeof item.chunk_index === 'number' ? item.chunk_index : 0,
        text: typeof item.text === 'string' ? item.text : '',
        summary: typeof item.summary === 'string' ? item.summary : '',
        keywords: Array.isArray(item.keywords) ? item.keywords.filter((v): v is string => typeof v === 'string') : [],
        questions: Array.isArray(item.questions) ? item.questions.filter((v): v is string => typeof v === 'string') : [],
        score: typeof item.score === 'number' ? item.score : 0,
      },
    ];
  });
  return {
    note: typeof payload.note === 'string' ? payload.note : '',
    total_chunks: typeof payload.total_chunks === 'number' ? payload.total_chunks : 0,
    elapsed_ms: typeof payload.elapsed_ms === 'number' ? payload.elapsed_ms : 0,
    hits,
  };
}
