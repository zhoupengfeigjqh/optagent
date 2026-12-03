import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { threadDir } from '../../src/domain/dirs.js';
import { HistoryStore } from '../../src/domain/history.js';

const USER = 'admin';
const AGENT = 'demo';
const THREAD = 'th1';

let root: string;
let history: HistoryStore;
let warns: string[];

function file(): string {
  return path.join(threadDir(root, USER, AGENT, THREAD), 'history.jsonl');
}

function writeRaw(content: string): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), content, 'utf8');
}

function line(content: string, role: 'user' | 'assistant' = 'user'): string {
  return JSON.stringify({ role, content }) + '\n';
}

const readAll = (): ReturnType<HistoryStore['readAll']> => history.readAll(USER, AGENT, THREAD);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-history-inc-'));
  warns = [];
  history = new HistoryStore(root, { warn: (msg: string) => warns.push(msg) });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * 032：历史读取改为按字节增量解析。
 * 语义（返回全部消息）不变，变的是"每轮只解析新增字节"。
 */
describe('HistoryStore 增量解析（032）', () => {
  it('追加后再次读取包含新旧消息，且不重复', async () => {
    await history.append(USER, AGENT, THREAD, { role: 'user', content: '第一问' });
    expect(readAll().map((m) => m.content)).toEqual(['第一问']);

    await history.append(USER, AGENT, THREAD, { role: 'assistant', content: '第一答' });
    expect(readAll().map((m) => m.content)).toEqual(['第一问', '第一答']);

    await history.append(USER, AGENT, THREAD, { role: 'user', content: '第二问' });
    expect(readAll().map((m) => m.content)).toEqual(['第一问', '第一答', '第二问']);
    expect(warns).toHaveLength(0);
  });

  it('末尾半行（尚未写完）不消费、不计坏行，补完后可读', () => {
    const half = JSON.stringify({ role: 'assistant', content: '半截回答' }).slice(0, 20);
    writeRaw(line('完整一条') + half);

    expect(readAll().map((m) => m.content)).toEqual(['完整一条']);
    expect(warns).toHaveLength(0);

    writeRaw(line('完整一条') + JSON.stringify({ role: 'assistant', content: '半截回答' }) + '\n');
    expect(readAll().map((m) => m.content)).toEqual(['完整一条', '半截回答']);
    expect(warns).toHaveLength(0);
  });

  it('存量文件无尾换行也能解析（不被当成半行丢弃）', () => {
    writeRaw(JSON.stringify({ role: 'user', content: '没有换行结尾' }));

    expect(readAll().map((m) => m.content)).toEqual(['没有换行结尾']);
    expect(warns).toHaveLength(0);
  });

  it('文件被截断（size 回退）后整份重建，不残留旧消息', async () => {
    await history.append(USER, AGENT, THREAD, { role: 'user', content: '一' });
    await history.append(USER, AGENT, THREAD, { role: 'assistant', content: '二' });
    expect(readAll()).toHaveLength(2);

    writeRaw(line('重写后唯一一条'));

    expect(readAll().map((m) => m.content)).toEqual(['重写后唯一一条']);
  });

  it('坏行只告警一次，新增批次各自计一次', () => {
    writeRaw(line('好的一') + '{坏行}\n' + line('好的二'));

    expect(readAll().map((m) => m.content)).toEqual(['好的一', '好的二']);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('坏行跳过 1 条');

    // 再读一次（无新增字节）不应重复告警
    expect(readAll()).toHaveLength(2);
    expect(warns).toHaveLength(1);
  });

  it('整体损坏：备份并重建，返回空', () => {
    writeRaw('{坏}\n{也坏}\n');

    expect(readAll()).toEqual([]);
    const dir = path.dirname(file());
    expect(fs.readdirSync(dir).some((name) => name.startsWith('history.corrupt-'))).toBe(true);
    expect(fs.readFileSync(file(), 'utf8')).toBe('');
    expect(readAll()).toEqual([]);
  });

  it('feedback 反馈行与正文并存时都能读到', async () => {
    await history.append(USER, AGENT, THREAD, { role: 'user', content: '问题', id: 'm1' });
    await history.appendFeedback(USER, AGENT, THREAD, 'm1', 'up');

    expect(readAll()).toHaveLength(1);
    expect(history.readFeedback(USER, AGENT, THREAD).get('m1')).toBe('up');
  });
});

/**
 * 033：按客户端幂等键回查落库结果。
 * user 行与 assistant 行同在收尾时写入，故「有 user 无 assistant」只可能来自上次中断。
 */
describe('HistoryStore.findByClientMessageId（033）', () => {
  it('命中 user 并配对紧随其后的 assistant', async () => {
    await history.append(USER, AGENT, THREAD, {
      role: 'user',
      content: '问题',
      id: 'm1',
      client_message_id: 'c_0001',
    });
    await history.append(USER, AGENT, THREAD, { role: 'assistant', content: '回答', id: 'm2' });

    const hit = history.findByClientMessageId(USER, AGENT, THREAD, 'c_0001');
    expect(hit?.userIndex).toBe(0);
    expect(hit?.user.id).toBe('m1');
    expect(hit?.assistant?.id).toBe('m2');
  });

  it('只有 user（上次中断）：assistant 缺省', async () => {
    await history.append(USER, AGENT, THREAD, {
      role: 'user',
      content: '问题',
      client_message_id: 'c_0002',
    });

    const hit = history.findByClientMessageId(USER, AGENT, THREAD, 'c_0002');
    expect(hit?.userIndex).toBe(0);
    expect(hit?.assistant).toBeUndefined();
  });

  it('同一键出现多次：取最后一条', async () => {
    await history.append(USER, AGENT, THREAD, {
      role: 'user',
      content: '旧',
      client_message_id: 'c_0003',
    });
    await history.append(USER, AGENT, THREAD, { role: 'assistant', content: '旧答' });
    await history.append(USER, AGENT, THREAD, {
      role: 'user',
      content: '新',
      client_message_id: 'c_0003',
    });

    const hit = history.findByClientMessageId(USER, AGENT, THREAD, 'c_0003');
    expect(hit?.userIndex).toBe(2);
    expect(hit?.user.content).toBe('新');
    expect(hit?.assistant).toBeUndefined();
  });

  it('存量行无该字段：读取不报错且查不到', () => {
    writeRaw(line('旧问题') + line('旧回答', 'assistant'));

    expect(readAll()).toHaveLength(2);
    expect(history.findByClientMessageId(USER, AGENT, THREAD, 'c_0004')).toBeNull();
  });
});

describe('hasAny（034 崩溃窗口的定向校验）', () => {
  it('文件不存在 → false', () => {
    expect(history.hasAny(USER, AGENT, THREAD)).toBe(false);
  });

  it('文件存在但为空白 → false（半写/空文件不算有内容）', () => {
    writeRaw('\n  \n');

    expect(history.hasAny(USER, AGENT, THREAD)).toBe(false);
  });

  it('有已落盘的行 → true', async () => {
    await history.append(USER, AGENT, THREAD, { role: 'user', content: '你好' });

    expect(history.hasAny(USER, AGENT, THREAD)).toBe(true);
  });
});
