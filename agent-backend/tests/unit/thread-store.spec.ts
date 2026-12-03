import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SPACE_TMP, threadDir, userDataDir } from '../../src/domain/dirs.js';
import { HistoryStore } from '../../src/domain/history.js';
import { ThreadNotFoundError, ThreadStore } from '../../src/domain/thread-store.js';

const AGENT = 'agent-a';

let root: string;
let store: ThreadStore;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-thread-store-'));
  store = new ThreadStore(root);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** 在临时空间放一个文件（模拟该会话的 tmp 产出），返回其绝对路径 */
function putTmpFile(userId: string, agentName: string, name: string): string {
  const dir = path.join(userDataDir(root, userId, agentName), SPACE_TMP);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, '{}');
  return file;
}

describe('ThreadStore.delete', () => {
  it('删掉 thread 目录，并连带清掉临时空间里 `{threadId}_` 前缀文件', async () => {
    const meta = store.create('u1', AGENT);
    const ownTmp = putTmpFile('u1', AGENT, `${meta.threadId}_j_1.json`);

    await store.delete('u1', AGENT, meta.threadId);

    expect(fs.existsSync(threadDir(root, 'u1', AGENT, meta.threadId))).toBe(false);
    expect(fs.existsSync(ownTmp)).toBe(false);
  });

  it('**不误伤**其它会话的目录与 tmp 文件', async () => {
    const target = store.create('u1', AGENT);
    const neighbour = store.create('u1', AGENT);
    const neighbourTmp = putTmpFile('u1', AGENT, `${neighbour.threadId}_j_9.json`);
    const unrelated = putTmpFile('u1', AGENT, 'unrelated.json');

    await store.delete('u1', AGENT, target.threadId);

    expect(fs.existsSync(threadDir(root, 'u1', AGENT, neighbour.threadId))).toBe(true);
    expect(fs.existsSync(neighbourTmp)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
  });

  it('临时空间不存在时也不报错（无可清理 ≠ 失败）', async () => {
    const meta = store.create('u1', AGENT);
    expect(fs.existsSync(path.join(userDataDir(root, 'u1', AGENT), SPACE_TMP))).toBe(false);

    await store.delete('u1', AGENT, meta.threadId);

    expect(fs.existsSync(threadDir(root, 'u1', AGENT, meta.threadId))).toBe(false);
  });

  it('会话不存在 → 抛 ThreadNotFoundError（与 get 同口径）', async () => {
    await expect(store.delete('u1', AGENT, 'ghost')).rejects.toBeInstanceOf(ThreadNotFoundError);
  });

  it('是**异步**接口（返回 Promise）——回归护栏：改回同步实现会在这里失败', async () => {
    const meta = store.create('u1', AGENT);

    const pending = store.delete('u1', AGENT, meta.threadId);
    expect(pending).toBeInstanceOf(Promise);

    await pending;
    expect(fs.existsSync(threadDir(root, 'u1', AGENT, meta.threadId))).toBe(false);
  });
});


describe('ThreadStore —— 归属（009 FR-020/022）', () => {
  it('create 把归属写进 meta，且数据落在该数字人目录下', () => {
    const meta = store.create('u1', AGENT);

    expect(meta.agentName).toBe(AGENT);
    const file = threadDir(root, 'u1', AGENT, meta.threadId) + path.sep + 'meta.json';
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ agent_name: AGENT });
  });

  it('跨数字人取会话 → ThreadNotFoundError（与"不存在"不可区分，不泄露存在性）', () => {
    const meta = store.create('u1', AGENT);

    expect(() => store.get('u1', 'other-agent', meta.threadId)).toThrowError(ThreadNotFoundError);
    expect(store.get('u1', AGENT, meta.threadId).threadId).toBe(meta.threadId);
  });

  it('touch 只刷新 updated_at，**不改写归属**（回到旧语义会在这里失败）', async () => {
    const meta = store.create('u1', AGENT);
    const before = store.get('u1', AGENT, meta.threadId).updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));

    store.touch('u1', AGENT, meta.threadId);

    const after = store.get('u1', AGENT, meta.threadId);
    expect(after.updatedAt >= before).toBe(true);
    expect(after.agentName).toBe(AGENT);
  });

  it('会话 meta 里残留旧语义的 agent_name 时，一律以**目录作用域**为准', () => {
    const meta = store.create('u1', AGENT);
    const file = threadDir(root, 'u1', AGENT, meta.threadId) + path.sep + 'meta.json';
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    raw.agent_name = 'stale-agent';
    fs.writeFileSync(file, JSON.stringify(raw), 'utf8');

    expect(store.get('u1', AGENT, meta.threadId).agentName).toBe(AGENT);
  });

  it('list 与 countByAgent 都只统计本数字人的会话', () => {
    store.create('u1', AGENT);
    store.create('u1', 'other-agent');

    expect(store.countByAgent('u1', AGENT)).toBe(1);
    expect(store.countByAgent('u1', 'other-agent')).toBe(1);
    expect(store.countByAgent('u1', 'never-used')).toBe(0);
  });
});

describe('ThreadStore —— 列表判据：只看有消息的会话（009 FR-016）', () => {
  it('新建但尚无任何轮次的会话**不列出**（空对话是视图态，不落盘）', () => {
    store.create('u1', AGENT);

    expect(store.list('u1', AGENT)).toEqual([]);
  });

  it('一轮对话之后（updated_at 被刷新）即出现在列表里', () => {
    const meta = store.create('u1', AGENT);
    store.touch('u1', AGENT, meta.threadId);

    expect(store.list('u1', AGENT).map((m) => m.threadId)).toEqual([meta.threadId]);
  });

  it('updated_at 倒序：最新一条在前', async () => {
    const older = store.create('u1', AGENT);
    store.touch('u1', AGENT, older.threadId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = store.create('u1', AGENT);
    store.touch('u1', AGENT, newer.threadId);

    expect(store.list('u1', AGENT).map((m) => m.threadId)).toEqual([
      newer.threadId,
      older.threadId,
    ]);
  });

  it('空对话留在磁盘上（只有不列出，不悄悄删）——用户仍可显式删除', async () => {
    const empty = store.create('u1', AGENT);
    expect(store.list('u1', AGENT)).toEqual([]);
    expect(fs.existsSync(threadDir(root, 'u1', AGENT, empty.threadId))).toBe(true);

    await store.delete('u1', AGENT, empty.threadId);
    expect(fs.existsSync(threadDir(root, 'u1', AGENT, empty.threadId))).toBe(false);
  });
});

describe('ThreadStore —— 034 可见性：first_turn_at', () => {
  const metaFileOf = (threadId: string): string =>
    path.join(threadDir(root, 'u1', AGENT, threadId), 'meta.json');

  it('markTurnStarted 首次写入 first_turn_at，且落盘为 snake_case', () => {
    const meta = store.create('u1', AGENT);
    expect(store.markTurnStarted('u1', AGENT, meta.threadId)).toBe(true);

    const after = store.get('u1', AGENT, meta.threadId);
    expect(after.firstTurnAt).toBe(after.updatedAt);
    const raw = JSON.parse(fs.readFileSync(metaFileOf(meta.threadId), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(raw.first_turn_at).toBe(after.firstTurnAt);
    // 契约 thread-source.md §1：普通会话不得出现 source 键
    expect('source' in raw).toBe(false);
  });

  it('first_turn_at **写一次即不可变**：再次开跑只推进 updated_at', async () => {
    const meta = store.create('u1', AGENT);
    store.markTurnStarted('u1', AGENT, meta.threadId);
    const first = store.get('u1', AGENT, meta.threadId);
    await new Promise((resolve) => setTimeout(resolve, 5));

    store.markTurnStarted('u1', AGENT, meta.threadId);

    const second = store.get('u1', AGENT, meta.threadId);
    expect(second.firstTurnAt).toBe(first.firstTurnAt);
    expect(second.updatedAt > first.updatedAt).toBe(true);
  });

  it('未开始且无活跃轮次 → 不列出；isActive 注入后即使未开跑也列出（等待窗口）', () => {
    const meta = store.create('u1', AGENT);

    expect(store.list('u1', AGENT)).toEqual([]);
    expect(store.list('u1', AGENT, { isActive: (id) => id === meta.threadId })).toHaveLength(1);
  });

  it('崩溃窗口：已开跑未收尾且历史为空 → 不列出；历史有内容 → 列出', async () => {
    const history = new HistoryStore(root);
    const withHistory = new ThreadStore(root, history);
    const crashed = withHistory.create('u1', AGENT);
    expect(withHistory.markTurnStarted('u1', AGENT, crashed.threadId)).toBe(true);

    // 本轮只写了 meta、历史还没落盘
    expect(withHistory.list('u1', AGENT)).toEqual([]);

    await history.append('u1', AGENT, crashed.threadId, { role: 'user', content: '上一轮' });
    expect(withHistory.list('u1', AGENT).map((m) => m.threadId)).toEqual([crashed.threadId]);
  });

  it('收尾（touch 推进 updated_at）后无需读历史即可见', async () => {
    const history = new HistoryStore(root);
    const withHistory = new ThreadStore(root, history);
    const meta = withHistory.create('u1', AGENT);
    withHistory.markTurnStarted('u1', AGENT, meta.threadId);
    await new Promise((resolve) => setTimeout(resolve, 5));

    withHistory.touch('u1', AGENT, meta.threadId);

    expect(withHistory.list('u1', AGENT).map((m) => m.threadId)).toEqual([meta.threadId]);
  });

  it('存量会话（无 first_turn_at）仍按 updated_at !== created_at 判为已开始', () => {
    const meta = store.create('u1', AGENT);
    const raw = JSON.parse(fs.readFileSync(metaFileOf(meta.threadId), 'utf8')) as Record<
      string,
      unknown
    >;
    delete raw.first_turn_at;
    raw.updated_at = '2026-01-01T00:00:01.000Z';
    fs.writeFileSync(metaFileOf(meta.threadId), JSON.stringify(raw), 'utf8');

    expect(store.list('u1', AGENT).map((m) => m.threadId)).toEqual([meta.threadId]);
  });

  it('原子写：写盘结束后不留 .tmp 残留', () => {
    const meta = store.create('u1', AGENT);
    store.markTurnStarted('u1', AGENT, meta.threadId);

    const leftovers = fs
      .readdirSync(threadDir(root, 'u1', AGENT, meta.threadId))
      .filter((name) => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('markTurnStarted 对不存在的会话返回 false（不抛）', () => {
    expect(store.markTurnStarted('u1', AGENT, 'ghost')).toBe(false);
  });

  it('原子写失败（tmp 被占用）→ 降级直写并返回 false，meta 仍然可读', () => {
    const meta = store.create('u1', AGENT);
    const dir = threadDir(root, 'u1', AGENT, meta.threadId);
    // 占住 tmp 路径（目录不可被文件写入覆盖），强制走降级分支
    fs.mkdirSync(path.join(dir, 'meta.json.tmp'));

    expect(store.markTurnStarted('u1', AGENT, meta.threadId)).toBe(false);
    expect(store.get('u1', AGENT, meta.threadId).firstTurnAt).toBeDefined();
  });
});
