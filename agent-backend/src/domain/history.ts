import fs from 'node:fs';
import path from 'node:path';
import type { FeedbackValue, HistoryMessage } from '../types.js';
import { disposeChain } from './chain.js';
import { threadDir } from './dirs.js';

export interface HistoryLogger {
  warn(msg: string): void;
}

type ParsedLine =
  | { kind: 'message'; message: HistoryMessage }
  | { kind: 'feedback'; messageId: string; value: FeedbackValue };

/** 增量解析缓存的上限（按会话数）：防止长跑进程持有过多历史对象 */
const PARSE_CACHE_MAX = 100;

interface ParseCacheEntry {
  /** 已解析到的字节偏移，**一定落在行边界**（末尾未凑齐整行的部分不消费） */
  offset: number;
  parsed: ParsedLine[];
  /**
   * 上次读到的一致状态。追加只会让 size 与 mtime **同时增大**，
   * 因此「换 inode（被 rename 替换）/ 变短 / mtime 倒退」才说明文件被**替换**而不是被追加。
   * 只看 size 会漏掉"等长原地重写"（例如从备份拷回一份同样大小的历史）。
   */
  ino: number;
  mtimeMs: number;
}

export class HistoryStore {
  private readonly chains = new Map<string, Promise<void>>();
  /** 032：按文件增量解析。只解析新增字节，不再每轮 `split` + `JSON.parse` 整个文件 */
  private readonly parseCache = new Map<string, ParseCacheEntry>();

  constructor(
    private readonly root: string,
    private readonly logger?: HistoryLogger,
  ) {}

  private filePath(userId: string, agentName: string, threadId: string): string {
    return path.join(threadDir(this.root, userId, agentName, threadId), 'history.jsonl');
  }

  append(userId: string, agentName: string, threadId: string, msg: HistoryMessage): Promise<void> {
    return this.enqueue(userId, agentName, threadId, JSON.stringify(msg));
  }

  appendFeedback(
    userId: string,
    agentName: string,
    threadId: string,
    messageId: string,
    value: FeedbackValue,
  ): Promise<void> {
    const line = JSON.stringify({
      type: 'feedback',
      message_id: messageId,
      value,
      ts: new Date().toISOString(),
    });
    return this.enqueue(userId, agentName, threadId, line);
  }

  private enqueue(
    userId: string,
    agentName: string,
    threadId: string,
    line: string,
  ): Promise<void> {
    const key = `${userId}/${agentName}/${threadId}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(() => this.doAppend(userId, agentName, threadId, line));
    this.chains.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }

  /**
   * 释放该会话的串行链内存（2026-10-27）：删会话时调用，等链排空后删键。
   * 语义与安全性见 `disposeChain` 的注释（期间有新写入则保留不动）。
   */
  disposeThread(userId: string, agentName: string, threadId: string): Promise<void> {
    // 032：解析缓存同样要释放，否则删会话只是删了磁盘文件、内存里还留着整份历史
    this.parseCache.delete(this.filePath(userId, agentName, threadId));
    return disposeChain(this.chains, `${userId}/${agentName}/${threadId}`);
  }

  private async doAppend(
    userId: string,
    agentName: string,
    threadId: string,
    line: string,
  ): Promise<void> {
    const file = this.filePath(userId, agentName, threadId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await fs.promises.appendFile(file, line + '\n', 'utf8');
  }

  private readLines(userId: string, agentName: string, threadId: string): ParsedLine[] {
    const file = this.filePath(userId, agentName, threadId);
    if (!fs.existsSync(file)) {
      this.parseCache.delete(file);
      return [];
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      this.parseCache.delete(file);
      return [];
    }
    const size = stat.size;

    let entry = this.parseCache.get(file);
    // 文件被截断或整体替换时必须整份重来，否则偏移对不上
    if (
      entry === undefined ||
      size < entry.offset ||
      stat.ino !== entry.ino ||
      stat.mtimeMs < entry.mtimeMs
    ) {
      entry = { offset: 0, parsed: [], ino: stat.ino, mtimeMs: stat.mtimeMs };
      this.rememberCache(file, entry);
    }
    if (size === entry.offset) {
      entry.mtimeMs = stat.mtimeMs;
      return entry.parsed;
    }

    const chunk = this.readFrom(file, entry.offset, size - entry.offset);
    if (chunk === null) return entry.parsed;

    const lastNl = chunk.lastIndexOf('\n');
    let bad = 0;
    let consumedLines = 0;
    const ingest = (line: string): void => {
      if (line.trim().length === 0) return;
      consumedLines++;
      const p = parseLine(line);
      if (p) entry.parsed.push(p);
      else bad++;
    };

    if (lastNl >= 0) {
      for (const line of chunk.slice(0, lastNl).split('\n')) ingest(line);
      entry.offset += Buffer.byteLength(chunk.slice(0, lastNl + 1), 'utf8');
    } else {
      // 没有换行：整块可能是「最后一次 append 尚未写完」，也可能是无尾换行的存量文件。
      // 只有能解析成合法行时才消费，否则留到下一轮（绝不把半行当坏行处理）。
      const single = parseLine(chunk);
      if (single !== undefined) {
        entry.parsed.push(single);
        entry.offset = size;
        consumedLines = 1;
      }
    }

    if (bad > 0) {
      this.logger?.warn(
        `history 坏行跳过 ${bad} 条（user=${userId} agent=${agentName} thread=${threadId}）`,
      );
    }
    if (consumedLines > 0 && entry.parsed.length === 0) {
      const backup = path.join(path.dirname(file), `history.corrupt-${Date.now()}.jsonl`);
      fs.renameSync(file, backup);
      fs.writeFileSync(file, '', 'utf8');
      this.parseCache.delete(file);
      this.logger?.warn(
        `history 整体损坏，已备份至 ${backup} 并重建（user=${userId} agent=${agentName} thread=${threadId}）`,
      );
      return [];
    }
    // 消费完这一批才把 mtime 推进到本次观察值：否则下次会把"自己的追加"误判成替换
    entry.mtimeMs = stat.mtimeMs;
    return entry.parsed;
  }

  private readFrom(file: string, offset: number, length: number): string | null {
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const read = fs.readSync(fd, buffer, 0, length, offset);
      return buffer.subarray(0, read).toString('utf8');
    } catch {
      return null;
    } finally {
      fs.closeSync(fd);
    }
  }

  private rememberCache(file: string, entry: ParseCacheEntry): void {
    this.parseCache.set(file, entry);
    if (this.parseCache.size > PARSE_CACHE_MAX) {
      const oldest = this.parseCache.keys().next();
      if (!oldest.done) this.parseCache.delete(oldest.value);
    }
  }

  readAll(userId: string, agentName: string, threadId: string): HistoryMessage[] {
    return this.readLines(userId, agentName, threadId)
      .filter((p): p is Extract<ParsedLine, { kind: 'message' }> => p.kind === 'message')
      .map((p) => p.message);
  }

  /**
   * 034：会话是否已有历史内容（文件存在且非空白）。
   *
   * 只服务于崩溃窗口的定向校验，因此不做完整解析：有内容即说明该会话确实产生过记录。
   */
  hasAny(userId: string, agentName: string, threadId: string): boolean {
    try {
      return fs.readFileSync(this.filePath(userId, agentName, threadId), 'utf8').trim().length > 0;
    } catch {
      return false;
    }
  }

  readSnapshot(
    userId: string,
    agentName: string,
    threadId: string,
  ): { messages: HistoryMessage[]; feedback: Map<string, 'up' | 'down'> } {
    const messages: HistoryMessage[] = [];
    const feedback = new Map<string, 'up' | 'down'>();
    for (const p of this.readLines(userId, agentName, threadId)) {
      if (p.kind === 'message') {
        messages.push(p.message);
      } else if (p.value === null) {
        feedback.delete(p.messageId);
      } else {
        feedback.set(p.messageId, p.value);
      }
    }
    return { messages, feedback };
  }

  readRecent(userId: string, agentName: string, threadId: string, n: number): HistoryMessage[] {
    return this.readAll(userId, agentName, threadId).slice(-n);
  }

  /**
   * 033：按幂等键找最后一次「同一意图」的落库结果。
   *
   * 034 写入先行后，轮次进行中也能查到该轮的 user 行（assistant 尚缺）——这正是
   * `maybeReplayHit` 判"未定稿"与 `findReusableUserRow` 判"可复用"的依据。
   */
  findByClientMessageId(
    userId: string,
    agentName: string,
    threadId: string,
    clientMessageId: string,
  ): { userIndex: number; user: HistoryMessage; assistant?: HistoryMessage } | null {
    const messages = this.readAll(userId, agentName, threadId);
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message === undefined || message.role !== 'user') continue;
      if (message.client_message_id !== clientMessageId) continue;
      const next = messages[i + 1];
      return {
        userIndex: i,
        user: message,
        ...(next !== undefined && next.role === 'assistant' ? { assistant: next } : {}),
      };
    }
    return null;
  }

  readFeedback(userId: string, agentName: string, threadId: string): Map<string, 'up' | 'down'> {
    const map = new Map<string, 'up' | 'down'>();
    for (const p of this.readLines(userId, agentName, threadId)) {
      if (p.kind !== 'feedback') continue;
      if (p.value === null) map.delete(p.messageId);
      else map.set(p.messageId, p.value);
    }
    return map;
  }
}

function parseLine(line: string): ParsedLine | undefined {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }

  if (obj.type === 'feedback') {
    const messageId = obj.message_id;
    const value = obj.value;
    if (typeof messageId === 'string' && (value === 'up' || value === 'down' || value === null)) {
      return { kind: 'feedback', messageId, value };
    }
    return undefined;
  }

  if ((obj.role !== 'user' && obj.role !== 'assistant') || typeof obj.content !== 'string') {
    return undefined;
  }
  const msg: HistoryMessage = { role: obj.role, content: obj.content };
  if (typeof obj.id === 'string') msg.id = obj.id;
  if (typeof obj.ts === 'string') msg.ts = obj.ts;
  if (obj.status === 'completed' || obj.status === 'failed') msg.status = obj.status;
  if (isUsage(obj.usage))
    msg.usage = { input_tokens: obj.usage.input_tokens, output_tokens: obj.usage.output_tokens };
  if (typeof obj.duration_ms === 'number') msg.duration_ms = obj.duration_ms;
  if (typeof obj.agent_name === 'string') msg.agent_name = obj.agent_name;
  if (Array.isArray(obj.attachments)) {
    const atts = obj.attachments.filter(
      (a): a is { dir: string; filename: string } =>
        typeof a === 'object' &&
        a !== null &&
        typeof (a as { dir?: unknown }).dir === 'string' &&
        typeof (a as { filename?: unknown }).filename === 'string',
    );
    if (atts.length > 0) msg.attachments = atts;
  }
  if (isErrorMeta(obj.error)) msg.error = { code: obj.error.code, message: obj.error.message };
  if (typeof obj.skill === 'string' && obj.skill !== '') msg.skill = obj.skill;
  if (typeof obj.client_message_id === 'string') msg.client_message_id = obj.client_message_id;
  return { kind: 'message', message: msg };
}

function isUsage(u: unknown): u is { input_tokens: number; output_tokens: number } {
  return (
    typeof u === 'object' &&
    u !== null &&
    typeof (u as { input_tokens?: unknown }).input_tokens === 'number' &&
    typeof (u as { output_tokens?: unknown }).output_tokens === 'number'
  );
}

function isErrorMeta(e: unknown): e is { code: string; message: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { code?: unknown }).code === 'string' &&
    typeof (e as { message?: unknown }).message === 'string'
  );
}
