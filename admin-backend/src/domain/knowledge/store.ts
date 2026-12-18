/**
 * 知识库存储层：知识库 / 文件 / 切片 / 任务的元数据与上传文件落盘。
 *
 * - 元数据走 `PlatformStore`（`.platform-data/knowledge/<库名>/...`）
 * - 原始文件落盘到 `KB_UPLOAD_ROOT/<库名>/<原始文件名>`（默认 `D:\项目\向量数据库POC\upload`）
 *
 * 切片文本 + 标签 + 向量存 `chunks/<fileId>.json`（POC 阶段即"向量库"的本地替身，
 * Milvus 由外部 Python 服务接入后替换）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { ApiError } from '../api-error.js';
import { ERROR_CODES } from '../error-codes.js';
import { paginate, type Paged } from '../paging.js';
import { removeTree } from '../../infra/fs-remove.js';
import type { PlatformStore } from '../../infra/platform-store.js';
import { normalizeChunkRule } from './chunking.js';
import { fileKindOf } from './parse.js';
import {
  DEFAULT_CHUNK_RULE,
  type ChunkRule,
  type KbChunkFile,
  type KbFileRecord,
  type KbTaskRecord,
  type KnowledgeBaseRecord,
  type KnowledgeListItem,
} from './types.js';

export const KNOWLEDGE_DIR = 'knowledge';

const RESERVED_WINDOWS_NAMES =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 文件/知识库名非法字符（Windows 与 POSIX 的并集） */
// eslint-disable-next-line no-control-regex
const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/;

export function assertSafeName(kind: string, value: string, maxLength = 64): void {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed !== value) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${kind}不能为空且首尾不能有空白：${JSON.stringify(value)}`);
  }
  if (value.length > maxLength) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${kind}长度不得超过 ${maxLength} 个字符`);
  }
  if (value === '.' || value === '..' || value.endsWith('.') || value.endsWith(' ')) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${kind}不能是 . / .. 且不能以点或空格结尾`);
  }
  if (ILLEGAL_NAME_CHARS.test(value)) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `${kind}不能包含路径分隔符或非法字符（\\ / : * ? " < > |）：${JSON.stringify(value)}`,
    );
  }
  if (RESERVED_WINDOWS_NAMES.test(value)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${kind}不能使用 Windows 保留名：${value}`);
  }
}

/** 取上传文件名的纯文件名部分（浏览器/curl 可能带上路径） */
export function baseFileName(raw: string): string {
  const parts = raw.split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').trim();
}

export function extOf(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

interface FilesDocument {
  items: KbFileRecord[];
}

interface TasksDocument {
  items: KbTaskRecord[];
}

const MAX_TASK_HISTORY = 50;

export interface KnowledgeStoreOptions {
  uploadRoot: string;
  logger?: Logger;
}

export class KnowledgeStore {
  private readonly uploadRoot: string;
  private readonly logger: Logger | undefined;

  constructor(
    private readonly store: PlatformStore,
    options: KnowledgeStoreOptions,
  ) {
    this.uploadRoot = options.uploadRoot;
    this.logger = options.logger;
  }

  getUploadRoot(): string {
    return this.uploadRoot;
  }

  /* ---------------- 知识库 ---------------- */

  private kbRel(name: string): string {
    return `${KNOWLEDGE_DIR}/${name}`;
  }

  private fileAbs(record: KbFileRecord): string {
    return path.join(this.uploadRoot, ...record.stored_path.split('/'));
  }

  /** 单个知识库的原始文件目录：`<uploadRoot>/<库名>/upload` */
  private uploadDirOf(name: string): string {
    return path.join(this.uploadRoot, name, 'upload');
  }

  absPathOf(record: KbFileRecord): string {
    return this.fileAbs(record);
  }

  findKb(name: string): KnowledgeBaseRecord | null {
    if (name === '' || ILLEGAL_NAME_CHARS.test(name) || name.includes('..')) return null;
    return this.store.readJson<KnowledgeBaseRecord>(`${this.kbRel(name)}/kb.json`);
  }

  requireKb(name: string): KnowledgeBaseRecord {
    const kb = this.findKb(name);
    if (!kb) throw new ApiError(ERROR_CODES.ADM_KB_NOT_FOUND, `知识库不存在：${name}`);
    return kb;
  }

  private kbNames(): string[] {
    const dirs = this.store.listDir(KNOWLEDGE_DIR);
    return dirs.filter((dir) => this.findKb(dir) !== null);
  }

  listKnowledge(): KnowledgeListItem[] {
    return this.kbNames()
      .map((name) => this.listItem(name))
      .filter((item): item is KnowledgeListItem => item !== null)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  listKnowledgePaged(page: number): Paged<KnowledgeListItem> {
    return paginate(this.listKnowledge(), page);
  }

  private listItem(name: string): KnowledgeListItem | null {
    const kb = this.findKb(name);
    if (!kb) return null;
    const files = this.listFiles(name);
    const tasks = this.listTasks(name);
    return {
      ...kb,
      file_count: files.length,
      ready_file_count: files.filter((item) => item.status === 'ready').length,
      chunk_count: files.reduce((sum, item) => sum + item.chunk_count, 0),
      active_task_count: tasks.filter((task) => task.status === 'queued' || task.status === 'running').length,
    };
  }

  createKb(input: { name: string; description?: string; chunk_rule?: unknown }): KnowledgeBaseRecord {
    assertSafeName('知识库名称', input.name);
    if (this.findKb(input.name)) {
      throw new ApiError(ERROR_CODES.ADM_KB_EXISTS, `知识库已存在：${input.name}`);
    }
    const description = (input.description ?? '').trim();
    if (description.length > 500) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '知识库描述不得超过 500 个字符');
    }
    const rule = normalizeChunkRule(input.chunk_rule, DEFAULT_CHUNK_RULE);
    const now = new Date().toISOString();
    const record: KnowledgeBaseRecord = {
      name: input.name,
      description,
      created_at: now,
      updated_at: now,
      chunk_rule: rule,
    };
    this.store.writeJson(`${this.kbRel(input.name)}/kb.json`, record);
    this.store.writeJson(`${this.kbRel(input.name)}/files.json`, { items: [] } satisfies FilesDocument);
    // 上传目录：`<库目录>/upload`（与 kb.json / chunks 同库目录）；建库即建目录，上传前就能在磁盘上看到位置
    fs.mkdirSync(this.uploadDirOf(input.name), { recursive: true });
    this.logger?.info({ event: 'knowledge.created', kb: input.name }, '知识库已创建');
    return record;
  }

  updateKb(name: string, patch: { description?: string; chunk_rule?: unknown }): KnowledgeBaseRecord {
    const kb = this.requireKb(name);
    let description = kb.description;
    if (patch.description !== undefined) {
      description = String(patch.description).trim();
      if (description.length > 500) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '知识库描述不得超过 500 个字符');
      }
    }
    const chunk_rule =
      patch.chunk_rule === undefined ? kb.chunk_rule : normalizeChunkRule(patch.chunk_rule, kb.chunk_rule);
    const next: KnowledgeBaseRecord = {
      ...kb,
      description,
      chunk_rule,
      updated_at: new Date().toISOString(),
    };
    this.store.writeJson(`${this.kbRel(name)}/kb.json`, next);
    this.logger?.info({ event: 'knowledge.updated', kb: name }, '知识库配置已更新');
    return next;
  }

  removeKb(name: string): void {
    this.requireKb(name);
    this.store.remove(this.kbRel(name));
    removeTree(path.join(this.uploadRoot, name));
    this.logger?.info({ event: 'knowledge.removed', kb: name }, '知识库已删除（含上传目录）');
  }

  /* ---------------- 文件 ---------------- */

  listFiles(name: string): KbFileRecord[] {
    this.requireKb(name);
    const doc = this.store.readJson<FilesDocument>(`${this.kbRel(name)}/files.json`);
    return Array.isArray(doc?.items) ? doc.items : [];
  }

  private writeFiles(name: string, items: KbFileRecord[]): void {
    this.store.writeJson(`${this.kbRel(name)}/files.json`, { items } satisfies FilesDocument);
  }

  findFile(name: string, fileId: string): KbFileRecord | null {
    return this.listFiles(name).find((item) => item.id === fileId) ?? null;
  }

  requireFile(name: string, fileId: string): KbFileRecord {
    const file = this.findFile(name, fileId);
    if (!file) throw new ApiError(ERROR_CODES.ADM_KB_FILE_NOT_FOUND, `文件不存在：${fileId}`);
    return file;
  }

  addFile(name: string, input: { originalName: string; buffer: Buffer }): KbFileRecord {
    this.requireKb(name);
    const fileName = baseFileName(input.originalName);
    assertSafeName('文件名', fileName, 200);
    const ext = extOf(fileName);
    const kind = fileKindOf(ext);
    if (kind === null) {
      throw new ApiError(
        ERROR_CODES.ADM_KB_FILE_UNSUPPORTED,
        `不支持的文件格式：${ext === '' ? '（无扩展名）' : `.${ext}`}`,
      );
    }
    const files = this.listFiles(name);
    if (files.some((item) => item.name === fileName)) {
      throw new ApiError(ERROR_CODES.ADM_KB_FILE_EXISTS, `同名文件已存在：${fileName}（请先删除或改名）`);
    }

    const ext2 = ext;
    const targetDir = this.uploadDirOf(name);
    fs.mkdirSync(targetDir, { recursive: true });
    const abs = path.join(targetDir, fileName);
    fs.writeFileSync(abs, input.buffer);

    const now = new Date().toISOString();
    const record: KbFileRecord = {
      id: `f_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`,
      name: fileName,
      ext: ext2,
      kind,
      size: input.buffer.length,
      uploaded_at: now,
      updated_at: now,
      stored_path: `${name}/upload/${fileName}`,
      status: 'uploaded',
      chunk_count: 0,
      note: '',
      rule_override: null,
      processed_at: null,
    };
    this.writeFiles(name, [...files, record]);
    this.logger?.info(
      { event: 'knowledge.file.uploaded', kb: name, file: fileName, size: record.size },
      '文件已上传',
    );
    return record;
  }

  patchFile(name: string, fileId: string, patch: Partial<KbFileRecord>): KbFileRecord {
    const files = this.listFiles(name);
    const index = files.findIndex((item) => item.id === fileId);
    if (index < 0) throw new ApiError(ERROR_CODES.ADM_KB_FILE_NOT_FOUND, `文件不存在：${fileId}`);
    const next: KbFileRecord = {
      ...files[index]!,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    const copy = [...files];
    copy[index] = next;
    this.writeFiles(name, copy);
    return next;
  }

  updateFileRule(name: string, fileId: string, rule: ChunkRule | null): KbFileRecord {
    const normalized = rule === null ? null : normalizeChunkRule(rule, this.requireKb(name).chunk_rule);
    return this.patchFile(name, fileId, { rule_override: normalized });
  }

  removeFile(name: string, fileId: string): void {
    const file = this.requireFile(name, fileId);
    this.writeFiles(
      name,
      this.listFiles(name).filter((item) => item.id !== fileId),
    );
    this.store.remove(`${this.kbRel(name)}/chunks/${fileId}.json`);
    removeTree(this.fileAbs(file));
    this.logger?.info({ event: 'knowledge.file.removed', kb: name, file: file.name }, '文件已删除');
  }

  /* ---------------- 切片 ---------------- */

  readChunks(name: string, fileId: string): KbChunkFile | null {
    return this.store.readJson<KbChunkFile>(`${this.kbRel(name)}/chunks/${fileId}.json`);
  }

  writeChunks(name: string, fileId: string, doc: KbChunkFile): void {
    this.store.writeJson(`${this.kbRel(name)}/chunks/${fileId}.json`, doc);
  }

  /* ---------------- 任务 ---------------- */

  listTasks(name: string): KbTaskRecord[] {
    const doc = this.store.readJson<TasksDocument>(`${this.kbRel(name)}/tasks.json`);
    return Array.isArray(doc?.items) ? doc.items : [];
  }

  saveTasks(name: string, items: KbTaskRecord[]): void {
    this.store.writeJson(`${this.kbRel(name)}/tasks.json`, {
      items: items.slice(0, MAX_TASK_HISTORY),
    } satisfies TasksDocument);
  }

  createTask(name: string, file: KbFileRecord): KbTaskRecord {
    const now = new Date().toISOString();
    const task: KbTaskRecord = {
      id: `t_${randomUUID().slice(0, 8)}`,
      file_id: file.id,
      file_name: file.name,
      status: 'queued',
      created_at: now,
      started_at: null,
      finished_at: null,
      error: '',
      chunk_count: 0,
    };
    this.saveTasks(name, [task, ...this.listTasks(name)]);
    return task;
  }

  patchTask(name: string, taskId: string, patch: Partial<KbTaskRecord>): KbTaskRecord | null {
    const tasks = this.listTasks(name);
    const index = tasks.findIndex((item) => item.id === taskId);
    if (index < 0) return null;
    const next: KbTaskRecord = { ...tasks[index]!, ...patch };
    const copy = [...tasks];
    copy[index] = next;
    this.saveTasks(name, copy);
    return next;
  }
}
