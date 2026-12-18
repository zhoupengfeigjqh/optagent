/**
 * 知识库业务服务：切片任务编排（异步队列）+ 命中测试检索。
 *
 * 队列为进程内 FIFO、串行消费（`FR-A1` 要求同步服务支持排队）；任务状态持久化在
 * `tasks.json`，服务重启后 `recover()` 会把未开始的排队任务重新入队。
 */
import fs from 'node:fs';
import type { Logger } from 'pino';
import { ApiError } from '../api-error.js';
import { ERROR_CODES } from '../error-codes.js';
import { splitChunks } from './chunking.js';
import { localEmbed } from './embedding.js';
import { labelChunk, type ChunkLabels } from './labels.js';
import { extractText, ParseRequiredError } from './parse.js';
import { buildIndex, localSearch, toSearchResult, type KnowledgeIndex } from './search.js';
import type { KnowledgeStore } from './store.js';
import { deleteExternal, externalSearch, ingestExternal } from './vector-service.js';
import type {
  KbChunk,
  KbChunkFile,
  KbFileRecord,
  KbSearchMode,
  KbSearchResult,
  KbTaskRecord,
} from './types.js';

export interface KnowledgeServiceOptions {
  store: KnowledgeStore;
  vectorServiceUrl: string | null;
  vectorServiceTimeoutMs: number;
  /** 切片后推送向量入库（`/ingest`）的超时；CPU 批量 embedding 较慢 */
  kbIngestTimeoutMs: number;
  parseServiceUrl: string | null;
  parseServiceTimeoutMs: number;
  llm: {
    apiUrl: string | null;
    apiKey: string | null;
    model: string;
    timeoutMs: number;
  };
  thresholds: { summary: number; text: number };
  logger?: Logger;
}

export interface ServiceStatus {
  /** 外部检索/向量服务是否已配置 */
  vector_service_configured: boolean;
  /** 外部解析服务（PDF/图片 OCR）是否已配置 */
  parse_service_configured: boolean;
  /** LLM 标签生成是否已配置 */
  llm_configured: boolean;
  vector_service_url: string;
  upload_root: string;
}

interface QueueItem {
  kbName: string;
  taskId: string;
  fileId: string;
}

const LLM_LABEL_CONCURRENCY = 4;
const SEARCH_MODES: readonly KbSearchMode[] = ['keyword', 'vector', 'hybrid'];

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export class KnowledgeService {
  readonly store: KnowledgeStore;
  private readonly options: KnowledgeServiceOptions;
  private readonly logger: Logger | undefined;
  private readonly queue: QueueItem[] = [];
  private pumping = false;

  constructor(options: KnowledgeServiceOptions) {
    this.options = options;
    this.store = options.store;
    this.logger = options.logger;
  }

  status(): ServiceStatus {
    return {
      vector_service_configured: this.options.vectorServiceUrl !== null,
      parse_service_configured: this.options.parseServiceUrl !== null,
      llm_configured: this.options.llm.apiUrl !== null,
      vector_service_url: this.options.vectorServiceUrl ?? '',
      upload_root: this.store.getUploadRoot(),
    };
  }

  /* ---------------- 删除（本地 + 外部向量库同步） ---------------- */

  /** 删除文件：先删本地（元数据 / 切片 / 原始文件），再尽力通知外部向量库删对应切片 */
  async removeFile(kbName: string, fileId: string): Promise<void> {
    this.store.removeFile(kbName, fileId);
    if (this.options.vectorServiceUrl !== null) {
      await deleteExternal(
        { kb_name: kbName, file_id: fileId },
        {
          url: this.options.vectorServiceUrl,
          timeoutMs: this.options.vectorServiceTimeoutMs,
          ...(this.logger ? { logger: this.logger } : {}),
        },
      );
    }
  }

  /** 删除知识库：同上，通知外部向量库按 kb_name 清空该库全部切片 */
  async removeKb(kbName: string): Promise<void> {
    this.store.removeKb(kbName);
    if (this.options.vectorServiceUrl !== null) {
      await deleteExternal(
        { kb_name: kbName },
        {
          url: this.options.vectorServiceUrl,
          timeoutMs: this.options.vectorServiceTimeoutMs,
          ...(this.logger ? { logger: this.logger } : {}),
        },
      );
    }
  }

  /* ---------------- 切片任务 ---------------- */

  /** 启动某个文件的切片（异步）：立即返回任务记录，后台队列串行处理 */
  sliceFile(kbName: string, fileId: string): KbTaskRecord {
    this.store.requireKb(kbName);
    const file = this.store.requireFile(kbName, fileId);
    const active = this.store
      .listTasks(kbName)
      .find((task) => task.file_id === fileId && (task.status === 'queued' || task.status === 'running'));
    if (active) return active;

    const task = this.store.createTask(kbName, file);
    this.store.patchFile(kbName, fileId, { status: 'queued', note: '已进入切片队列', processed_at: null });
    this.queue.push({ kbName, taskId: task.id, fileId });
    this.logger?.info({ event: 'knowledge.task.queued', kb: kbName, file: file.name }, '切片任务已入队');
    void this.pump();
    return task;
  }

  /** 服务启动时调用：重新入队排队任务；把"运行中被中断"的任务标为失败 */
  recover(): void {
    const names = this.store.listKnowledge().map((item) => item.name);
    for (const kbName of names) {
      for (const task of this.store.listTasks(kbName)) {
        if (task.status === 'queued') {
          this.queue.push({ kbName, taskId: task.id, fileId: task.file_id });
        } else if (task.status === 'running') {
          const message = '服务重启导致任务中断，请重新启动切片';
          this.store.patchTask(kbName, task.id, {
            status: 'failed',
            finished_at: new Date().toISOString(),
            error: message,
          });
          const file = this.store.findFile(kbName, task.file_id);
          if (file?.status === 'processing') {
            this.store.patchFile(kbName, task.file_id, { status: 'uploaded', note: message });
          }
        }
      }
    }
    if (this.queue.length > 0) void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const item = this.queue.shift();
        if (!item) break;
        await this.runTask(item);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async runTask(item: QueueItem): Promise<void> {
    const { kbName, taskId, fileId } = item;
    const startedAt = new Date().toISOString();
    this.store.patchTask(kbName, taskId, { status: 'running', started_at: startedAt });
    this.store.patchFile(kbName, fileId, { status: 'processing', note: '正在切片与生成标签…' });

    try {
      const file = this.store.requireFile(kbName, fileId);
      const kb = this.store.requireKb(kbName);
      const text = await extractText(fs.readFileSync(this.store.absPathOf(file)), file.name, file.ext, file.kind, {
        parseServiceUrl: this.options.parseServiceUrl,
        parseServiceTimeoutMs: this.options.parseServiceTimeoutMs,
      });
      if (text.trim() === '') {
        throw new Error('未能从文件中解析出文本内容（可能为空文件或纯图片）');
      }

      const rule = file.rule_override ?? kb.chunk_rule;
      const rawChunks = splitChunks(text, rule);
      if (rawChunks.length === 0) throw new Error('按当前切片规则未产出任何切片，请调整规则后重试');

      const labelState: { by: 'llm' | 'local'; warning: string } = { by: 'local', warning: '' };
      const chunks: KbChunk[] = await mapLimit(rawChunks, LLM_LABEL_CONCURRENCY, async (raw, index) => {
        const outcome = await labelChunk(raw.text, {
          apiUrl: this.options.llm.apiUrl,
          apiKey: this.options.llm.apiKey,
          model: this.options.llm.model,
          timeoutMs: this.options.llm.timeoutMs,
          ...(this.logger ? { logger: this.logger } : {}),
        });
        if (outcome.by === 'llm') labelState.by = 'llm';
        if (outcome.warning && labelState.warning === '') labelState.warning = outcome.warning;
        const labels: ChunkLabels = outcome.labels;
        return {
          index: index + 1,
          text: raw.text,
          tokens: raw.tokens,
          keywords: labels.keywords,
          summary: labels.summary,
          questions: labels.questions,
          vector: localEmbed(raw.text),
          summary_vector: labels.summary === '' ? [] : localEmbed(labels.summary),
        };
      });

      const doc: KbChunkFile = {
        file_id: file.id,
        file_name: file.name,
        chunks,
        embedding: 'local',
        labeled_by: labelState.by,
        generated_at: new Date().toISOString(),
      };

      const noteParts = [`切片 ${chunks.length} 片`, `标签：${labelState.by === 'llm' ? 'LLM' : '本地规则'}`];
      if (labelState.warning !== '') noteParts.push(labelState.warning);

      // 配了外部向量服务：先把切片推入 Milvus（/ingest），成功后再落本地切片记录；
      // 失败则整个任务失败，避免「界面显示已切片、实际 Milvus 里查不到」的静默不一致。
      if (this.options.vectorServiceUrl !== null) {
        const ingested = await ingestExternal(
          {
            kb_name: kbName,
            file_id: file.id,
            file_name: file.name,
            chunks: chunks.map((chunk) => ({
              index: chunk.index,
              text: chunk.text,
              tokens: chunk.tokens,
              summary: chunk.summary,
              keywords: chunk.keywords,
              questions: chunk.questions,
            })),
          },
          {
            url: this.options.vectorServiceUrl,
            timeoutMs: this.options.kbIngestTimeoutMs,
            ...(this.logger ? { logger: this.logger } : {}),
          },
        );
        if (!ingested.ok) {
          throw new Error(
            `切片完成但写入向量服务（/ingest）失败：${ingested.error}。请确认 knowledge-service 可用后重新启动切片`,
          );
        }
        noteParts.push(`向量库：已入库 ${ingested.inserted} 条`);
      }

      this.store.writeChunks(kbName, fileId, doc);

      const note = noteParts.join(' · ');
      this.store.patchFile(kbName, fileId, {
        status: 'ready',
        chunk_count: chunks.length,
        note,
        processed_at: doc.generated_at,
      });
      this.store.patchTask(kbName, taskId, {
        status: 'done',
        finished_at: new Date().toISOString(),
        chunk_count: chunks.length,
      });
      this.logger?.info(
        { event: 'knowledge.task.done', kb: kbName, file: file.name, chunks: chunks.length, labeled_by: labelState.by },
        '切片任务完成',
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const parseRequired = err instanceof ParseRequiredError;
      this.store.patchFile(kbName, fileId, {
        status: parseRequired ? 'parse_required' : 'failed',
        chunk_count: 0,
        note: message,
      });
      this.store.patchTask(kbName, taskId, {
        status: 'failed',
        finished_at: new Date().toISOString(),
        error: message,
      });
      this.logger?.warn(
        { event: 'knowledge.task.failed', kb: kbName, file_id: fileId, err: message },
        '切片任务失败',
      );
    }
  }

  /* ---------------- 命中测试 ---------------- */

  private buildKbIndex(kbName: string): { index: KnowledgeIndex; files: KbFileRecord[] } {
    const files = this.store.listFiles(kbName);
    const entries: Array<{ file_id: string; file_name: string; chunks: KbChunk[] }> = [];
    for (const file of files) {
      if (file.status !== 'ready' || file.chunk_count === 0) continue;
      const doc = this.store.readChunks(kbName, file.id);
      if (doc && doc.chunks.length > 0) {
        entries.push({ file_id: file.id, file_name: file.name, chunks: doc.chunks });
      }
    }
    return { index: buildIndex(entries), files };
  }

  async search(kbName: string, input: { query?: unknown; mode?: unknown; top_k?: unknown }): Promise<KbSearchResult> {
    this.store.requireKb(kbName);
    const query = typeof input.query === 'string' ? input.query.trim() : '';
    if (query === '') throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '请输入测试字符（查询内容不能为空）');
    if (query.length > 1000) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '查询内容不得超过 1000 字');

    const modeRaw = input.mode === undefined || input.mode === null ? 'hybrid' : input.mode;
    if (typeof modeRaw !== 'string' || !SEARCH_MODES.includes(modeRaw as KbSearchMode)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `检索方式非法：${JSON.stringify(modeRaw)}`);
    }
    const mode = modeRaw as KbSearchMode;

    const topKRaw = input.top_k === undefined || input.top_k === null ? 5 : Number(input.top_k);
    if (!Number.isFinite(topKRaw)) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, 'top_k 必须是数字');
    const topK = Math.max(1, Math.min(20, Math.trunc(topKRaw)));

    const startedAt = Date.now();
    const { index, files } = this.buildKbIndex(kbName);
    const request = {
      query,
      mode,
      topK,
      thresholds: {
        summary: this.options.thresholds.summary,
        text: this.options.thresholds.text,
      },
    };

    if (this.options.vectorServiceUrl !== null) {
      const external = await externalSearch(
        { kb_name: kbName, query, mode, top_k: topK, thresholds: request.thresholds },
        {
          url: this.options.vectorServiceUrl,
          timeoutMs: this.options.vectorServiceTimeoutMs,
          ...(this.logger ? { logger: this.logger } : {}),
        },
      );
      if (external !== null) {
        return {
          mode,
          query,
          engine: 'external',
          degraded: false,
          total_chunks: external.total_chunks ?? index.docs.length,
          elapsed_ms: Date.now() - startedAt,
          hits: external.hits.slice(0, topK),
          note: external.note,
        };
      }
    }

    const outcome = localSearch(index, request);
    const readyFiles = files.filter((file) => file.status === 'ready').length;
    const note =
      index.docs.length === 0
        ? '知识库尚未完成切片：请先在「文件列表」中启动切片'
        : this.options.vectorServiceUrl !== null
          ? '外部检索服务不可用，已降级到本地兜底引擎'
          : `已切片文件 ${readyFiles} 个 · 切片 ${index.docs.length} 片`;

    return toSearchResult(request, outcome, {
      engine: 'local',
      degraded: this.options.vectorServiceUrl !== null,
      elapsedMs: Date.now() - startedAt,
      note,
    });
  }
}
