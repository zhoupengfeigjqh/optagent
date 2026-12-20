import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { ApiError } from '../domain/api-error.js';
import { ERROR_CODES } from '../domain/error-codes.js';
import { verifyServiceToken } from '../domain/auth/internal-service-auth.js';
import { MAX_KNOWLEDGE_TOP_K } from '../domain/config-center/agent-knowledge.js';
import { parseKnowledgeThresholds } from '../domain/knowledge/search-params.js';
import type { KbSearchMode } from '../domain/knowledge/types.js';

const SEARCH_MODES: readonly KbSearchMode[] = ['keyword', 'vector', 'hybrid'];
const MAX_KB_NAMES = 20;
const MAX_KB_NAME_LENGTH = 64;
const MAX_QUERY_LENGTH = 1000;

function parseKbNames(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_KB_NAMES) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `kb_names 须为 1..${MAX_KB_NAMES} 个知识库名`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'kb_names 含非字符串项');
    }
    const name = item.trim();
    if (name === '' || name.length > MAX_KB_NAME_LENGTH) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `kb_names 每项须为 1..${MAX_KB_NAME_LENGTH} 字符`);
    }
    if (out.includes(name)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'kb_names 含重复项');
    }
    out.push(name);
  }
  return out;
}

function parseMode(raw: unknown): KbSearchMode {
  if (typeof raw !== 'string' || !(SEARCH_MODES as readonly string[]).includes(raw)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `mode 须为 ${SEARCH_MODES.join(' | ')} 之一`);
  }
  return raw as KbSearchMode;
}

function parseTopK(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_KNOWLEDGE_TOP_K) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `top_k 须为 1..${MAX_KNOWLEDGE_TOP_K} 的整数`);
  }
  return raw;
}

export function registerInternalKnowledgeRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/internal/knowledge/search', async (req) => {
    const auth = req.headers.authorization;
    const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    if (token === '' || !(await verifyServiceToken(token, ctx.config.authSecret))) {
      throw new ApiError(ERROR_CODES.ADM_UNAUTHENTICATED, '内部服务凭据无效');
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query === '' || query.length > MAX_QUERY_LENGTH) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `query 须为 1..${MAX_QUERY_LENGTH} 字符`);
    }
    const kbNames = parseKbNames(body.kb_names);
    const mode = parseMode(body.mode);
    const topK = parseTopK(body.top_k);
    const thresholds = parseKnowledgeThresholds(body);

    const startedAt = Date.now();
    const result = await ctx.knowledge.searchMultiKb(kbNames, {
      query,
      mode,
      top_k: topK,
      ...thresholds,
    });

    const xRequestId =
      typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined;
    ctx.loggers.logger.info(
      {
        event: 'knowledge.agent_search',
        req_id: req.id,
        ...(xRequestId ? { x_request_id: xRequestId } : {}),
        kb_count: kbNames.length,
        mode,
        top_k: topK,
        summary_threshold: thresholds.summary_threshold,
        text_threshold: thresholds.text_threshold,
        hit_count: result.hits.length,
        duration_ms: Date.now() - startedAt,
        status: 'ok',
      },
      '智能体知识检索完成',
    );
    return result;
  });
}
