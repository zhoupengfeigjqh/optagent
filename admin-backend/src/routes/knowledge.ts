/**
 * 知识库管理路由（2026-12-15，POC）。
 *
 * 路径前缀 `/api/admin/knowledge`，与现有管理端接口同一套约定：
 * 成功直接返回资源对象，失败抛 `ApiError`（错误码见 `domain/error-codes.ts`）。
 */
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { ApiError } from '../domain/api-error.js';
import { markAudit } from '../domain/audit.js';
import { ERROR_CODES } from '../domain/error-codes.js';
import { normalizePage } from '../domain/paging.js';
import type { KbFileRecord, KbTaskRecord } from '../domain/knowledge/types.js';

export function registerKnowledgeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const kb = ctx.knowledge;
  const store = kb.store;

  /* ---------- 知识库 ---------- */

  app.get('/api/admin/knowledge', async (req) => {
    const query = (req.query ?? {}) as { page?: unknown };
    const page = normalizePage(query.page);
    return store.listKnowledgePaged(page);
  });

  app.get('/api/admin/knowledge/service-status', async () => kb.status());

  app.post('/api/admin/knowledge', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name === '') throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '知识库名称必填');
    const created = store.createKb({
      name,
      description: typeof body.description === 'string' ? body.description : '',
      chunk_rule: body.chunk_rule,
    });
    markAudit(req, { target: created.name });
    return reply.status(201).send(created);
  });

  app.get('/api/admin/knowledge/:name', async (req) => {
    const { name } = req.params as { name: string };
    const record = store.requireKb(name);
    const files = store.listFiles(name);
    return {
      ...record,
      file_count: files.length,
      chunk_count: files.reduce((sum, item) => sum + item.chunk_count, 0),
      tasks: store.listTasks(name).slice(0, 10),
    };
  });

  app.put('/api/admin/knowledge/:name', async (req) => {
    const { name } = req.params as { name: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: { description?: string; chunk_rule?: unknown } = {};
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'description 必须是字符串');
      }
      patch.description = body.description;
    }
    if (body.chunk_rule !== undefined) patch.chunk_rule = body.chunk_rule;
    const updated = store.updateKb(name, patch);
    markAudit(req, { target: name });
    return updated;
  });

  app.delete('/api/admin/knowledge/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    await kb.removeKb(name);
    markAudit(req, { target: name });
    return reply.status(204).send();
  });

  /* ---------- 文件 ---------- */

  app.get('/api/admin/knowledge/:name/files', async (req) => {
    const { name } = req.params as { name: string };
    store.requireKb(name);
    const items = store.listFiles(name);
    return { items, total: items.length };
  });

  app.post('/api/admin/knowledge/:name/files', async (req, reply) => {
    const { name } = req.params as { name: string };
    store.requireKb(name);
    let buffer: Buffer | null = null;
    let fileName = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (buffer === null) {
          buffer = await part.toBuffer();
          fileName = part.filename ?? '';
        } else {
          // 丢弃多余的文件流，避免连接挂起
          await part.toBuffer();
        }
      }
    }
    if (buffer === null) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '缺少上传文件字段 file');
    }
    const record = store.addFile(name, { originalName: fileName, buffer });
    markAudit(req, { target: record.name, extra: { kb: name, size: record.size } });
    return reply.status(201).send(record);
  });

  app.get('/api/admin/knowledge/:name/files/:fileId', async (req) => {
    const { name, fileId } = req.params as { name: string; fileId: string };
    const record = store.requireFile(name, fileId);
    const kbRecord = store.requireKb(name);
    const chunkDoc = store.readChunks(name, fileId);
    return {
      file: record,
      effective_rule: record.rule_override ?? kbRecord.chunk_rule,
      rule_source: record.rule_override === null ? 'kb' : 'file',
      chunks: chunkDoc?.chunks ?? [],
      embedding: chunkDoc?.embedding ?? null,
      labeled_by: chunkDoc?.labeled_by ?? null,
      generated_at: chunkDoc?.generated_at ?? null,
    };
  });

  app.put('/api/admin/knowledge/:name/files/:fileId', async (req) => {
    const { name, fileId } = req.params as { name: string; fileId: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!('rule_override' in body)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '缺少 rule_override 字段（传 null 表示跟随知识库默认）');
    }
    const rule = body.rule_override;
    if (rule !== null && (typeof rule !== 'object' || Array.isArray(rule))) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'rule_override 必须是对象或 null');
    }
    const updated = store.updateFileRule(name, fileId, rule as never);
    markAudit(req, { target: updated.name, extra: { kb: name } });
    return updated;
  });

  app.post('/api/admin/knowledge/:name/files/:fileId/slice', async (req, reply) => {
    const { name, fileId } = req.params as { name: string; fileId: string };
    const task = kb.sliceFile(name, fileId);
    markAudit(req, { target: fileId, extra: { kb: name } });
    return reply.status(202).send(task);
  });

  app.delete('/api/admin/knowledge/:name/files/:fileId', async (req, reply) => {
    const { name, fileId } = req.params as { name: string; fileId: string };
    await kb.removeFile(name, fileId);
    markAudit(req, { target: fileId, extra: { kb: name } });
    return reply.status(204).send();
  });

  /* ---------- 任务 ---------- */

  app.get('/api/admin/knowledge/:name/tasks', async (req) => {
    const { name } = req.params as { name: string };
    store.requireKb(name);
    const items: KbTaskRecord[] = store.listTasks(name);
    return { items, total: items.length };
  });

  /* ---------- 命中测试 ---------- */

  app.post('/api/admin/knowledge/:name/search', async (req) => {
    const { name } = req.params as { name: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    return kb.search(name, body);
  });

  /* ---------- 单文件切片状态（供前端轮询的轻量入口） ---------- */

  app.get('/api/admin/knowledge/:name/files/:fileId/status', async (req) => {
    const { name, fileId } = req.params as { name: string; fileId: string };
    const file: KbFileRecord = store.requireFile(name, fileId);
    const task = store
      .listTasks(name)
      .filter((item) => item.file_id === fileId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    return {
      status: file.status,
      chunk_count: file.chunk_count,
      note: file.note,
      task: task ?? null,
    };
  });
}
