import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { threadDir } from '../../src/domain/dirs.js';
import { HistoryStore } from '../../src/domain/history.js';
import { IntentFocusRunner } from '../../src/domain/intent-focus/runner.js';
import { IntentFocusStore } from '../../src/domain/intent-focus/store.js';
import { RunManager, type AgentRunRequest, type RunAgentLike } from '../../src/domain/run-manager.js';
import { isInputRewriteEnabled, isIntentFocusEnabled } from '../../src/domain/soul.js';
import type { LlmChatRequest, LlmProvider } from '../../src/infra/llm/llm-provider.js';
import { createRewriteLlm } from '../../src/infra/rewrite-llm.js';
import { UsageDb } from '../../src/infra/usage-db.js';
import type { LlmEvent, ModelSelection } from '../../src/types.js';
import {
  AGENT,
  USER,
  ctxOf,
  send,
  setupRewriteEnv,
  writeAgent,
  type RewriteEnv,
} from './support/rewrite-env.js';

const ORIGINAL = '帮我创建一笔原材料采购单';
/** 含改写关键词（词表默认 `上述`）：第二轮起命中才改写 */
const FOLLOW_UP = '请根据上述结果分析';
/** 不含任何关键词：第二轮也不改写 */
const NO_KEYWORD = '查询原材料库存';
const REWRITTEN = '分析上批原材料采购单的到货延迟';

let current: RewriteEnv | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

async function setup(options: Parameters<typeof setupRewriteEnv>[0]): Promise<RewriteEnv> {
  current = await setupRewriteEnv(options);
  return current;
}

function historyRaw(root: string, threadId: string): string {
  const file = path.join(threadDir(root, USER, AGENT, threadId), 'history.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('027 指代改写：端到端（成功路径）', () => {
  it('第二轮命中关键词：改写只用于聚焦，SSE / 正文 / 历史都只有原话', async () => {
    const env = await setup({ rewrite: true });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    const first = await send(env.app, thread.threadId, ORIGINAL);
    expect(first.statusCode).toBe(200);
    const second = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(second.statusCode).toBe(200);
    expect(second.payload).toContain('本轮回答');
    expect(second.payload).not.toContain(REWRITTEN);

    // 首轮不判不改写：全链路只有第二轮那一次改写调用
    expect(env.llmLog.rewritePrompts).toHaveLength(1);
    const material = env.llmLog.rewritePrompts[0]!;
    expect(material).toContain('【最近对话】');
    expect(material).toContain(`用户：${ORIGINAL}`);
    expect(material).toContain('助手：本轮回答');
    expect(material).toContain(`【当前输入】\n${FOLLOW_UP}`);

    // 指代判定已下线：原文永远不会作为"判定素材"进入 Laya
    expect(env.laya.states).not.toContain(FOLLOW_UP);
    expect(env.laya.states[0]).toBe(ORIGINAL);
    expect(env.laya.states.at(-1)).toBe(REWRITTEN);

    const raw = historyRaw(env.root, thread.threadId);
    expect(raw).toContain(ORIGINAL);
    expect(raw).toContain(FOLLOW_UP);
    expect(raw).not.toContain(REWRITTEN);

    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      input: ORIGINAL,
      need_rewrite: null,
      rewrite_keyword: null,
      rewrite_reason: 'first_turn',
    });
    expect(records[1]).toMatchObject({
      input: FOLLOW_UP,
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: REWRITTEN,
      rewrite_truncated: false,
      rewrite_history_turns: 1,
      rewrite_reason: null,
      error: null,
    });
    expect(records[1]!.rewrite_ms).toBeGreaterThanOrEqual(0);
  });

  it('开关关闭：零改写调用、零读历史，记录原因是空（未执行）', async () => {
    const env = await setup({ rewrite: false });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    const res = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(res.statusCode).toBe(200);
    expect(env.llmLog.rewritePrompts).toHaveLength(0);
    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records[1]).toMatchObject({ need_rewrite: null, rewrite_query: '', rewrite_reason: null });
  });

  it('第二轮未命中关键词：不改写、need_rewrite=false、reason=no_keyword', async () => {
    const env = await setup({ rewrite: true });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    const res = await send(env.app, thread.threadId, NO_KEYWORD);

    expect(res.statusCode).toBe(200);
    expect(env.llmLog.rewritePrompts).toHaveLength(0);
    // 未命中 → 评分素材就是原文（不再有"先判一次"的额外调用）
    expect(env.laya.states.at(-1)).toBe(NO_KEYWORD);

    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records[1]).toMatchObject({
      need_rewrite: false,
      rewrite_keyword: null,
      rewrite_query: '',
      rewrite_ms: null,
      rewrite_reason: 'no_keyword',
    });
  });
});

describe('027 指代改写：采用口径与零回归', () => {
  it('改写结果是陈述句 / 指令时正常采用（不强制问句）', async () => {
    const env = await setup({ rewrite: true, llm: { rewriteText: '把上批采购单按交期重排一遍' } });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    const res = await send(env.app, thread.threadId, FOLLOW_UP);

    expect(res.statusCode).toBe(200);
    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records[1]).toMatchObject({
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '把上批采购单按交期重排一遍',
      rewrite_truncated: false,
      rewrite_reason: null,
    });
    expect(env.laya.states).toContain('把上批采购单按交期重排一遍');
  });

  it('改写引用历史里的单号：正常采用（reason 为空）', async () => {
    const env = await setup({
      rewrite: true,
      llm: { rewriteText: '查询 SO-2026-0011 采购单的最新状态' },
    });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, '创建一笔采购单 SO-2026-0011');
    await send(env.app, thread.threadId, FOLLOW_UP);

    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records[1]).toMatchObject({
      need_rewrite: true,
      rewrite_keyword: '上述',
      rewrite_query: '查询 SO-2026-0011 采购单的最新状态',
      rewrite_reason: null,
    });
    // 改写结果真的进了聚焦素材
    expect(env.laya.states).toContain('查询 SO-2026-0011 采购单的最新状态');
  });

  it('改写超 100 码点：截断后采用并置位 rewrite_truncated', async () => {
    const long = '字'.repeat(130);
    const env = await setup({ rewrite: true, llm: { rewriteText: long } });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    await send(env.app, thread.threadId, FOLLOW_UP);

    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(Array.from(records[1]!.rewrite_query)).toHaveLength(100);
    expect(records[1]!.rewrite_truncated).toBe(true);
    expect(records[1]!.rewrite_reason).toBeNull();
  });

  it('词表配成空数组（显式关闭）：命中也不改写，reason=no_keywords', async () => {
    const env = await setup({ rewrite: true, intentFocusLines: ['  rewrite_keywords: []'] });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    await send(env.app, thread.threadId, FOLLOW_UP);

    expect(env.llmLog.rewritePrompts).toHaveLength(0);
    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records[1]).toMatchObject({
      need_rewrite: false,
      rewrite_query: '',
      rewrite_reason: 'no_keywords',
    });
  });

  it('零回归：改写关闭 vs 关键词未命中，两条路径的聚焦产物逐字一致', async () => {
    const offEnv = await setupRewriteEnv({ rewrite: false });
    const missEnv = await setupRewriteEnv({ rewrite: true });
    try {
      const runOnce = async (env: typeof offEnv) => {
        const thread = ctxOf(env.app).threadStore.create(USER, AGENT);
        await send(env.app, thread.threadId, ORIGINAL);
        await send(env.app, thread.threadId, NO_KEYWORD);
        return new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId)[1]!;
      };

      const off = await runOnce(offEnv);
      const missed = await runOnce(missEnv);

      expect(missed.skills).toEqual(off.skills);
      expect(missed.behaviors).toEqual(off.behaviors);
      expect(missed.prompt).toBe(off.prompt);
      expect(missed.prompt_truncated).toBe(off.prompt_truncated);
      expect(missed.truncated).toBe(off.truncated);
      expect(missed.disposition).toBe(off.disposition);
      expect(missed.batches).toBe(off.batches);
    } finally {
      await offEnv.close();
      await missEnv.close();
    }
  });

  it('重新生成同一轮：每轮各自判定与改写，留档三条（不复用上一轮）', async () => {
    const env = await setup({ rewrite: true });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    await send(env.app, thread.threadId, FOLLOW_UP);
    await send(env.app, thread.threadId, FOLLOW_UP);

    expect(env.llmLog.rewritePrompts).toHaveLength(2);
    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records).toHaveLength(3);
    expect(records.slice(1).every((record) => record.need_rewrite === true)).toBe(true);
    expect(records.slice(1).every((record) => record.rewrite_query === REWRITTEN)).toBe(true);
    expect(env.llmLog.rewritePrompts[1]).toContain('【最近对话】');
  });

  it('术语替换关闭时：改写素材就是提交原文（运行期不做第二次替换）', async () => {
    const env = await setup({ rewrite: true });
    const tableDir = path.join(
      env.root,
      'users',
      USER,
      'agents',
      AGENT,
      'ontology',
    );
    fs.mkdirSync(tableDir, { recursive: true });
    fs.writeFileSync(
      path.join(tableDir, 'term_mapping.json'),
      JSON.stringify({ 采购单: '订单' }, null, 2),
      'utf8',
    );
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    await send(env.app, thread.threadId, FOLLOW_UP);

    // 无术语替换 → 命中判定素材后原样送进改写消息
    expect(env.llmLog.rewritePrompts[0]).toContain(`【当前输入】\n${FOLLOW_UP}`);
  });
});

describe('027 指代改写：请求级模型选择', () => {
  it('本轮指定模型时，改写走该模型的 provider（与主对话同源）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-chat-rewrite-model-'));
    const usage = new UsageDb(path.join(root, 'usage.db'));
    try {
      writeAgent(root, { rewrite: true });

      const seen: string[] = [];
      const provider = (label: string): LlmProvider => ({
        async *streamChat(req: LlmChatRequest) {
          if (req.systemPrompt.includes('输入改写助手')) seen.push(label);
          yield { type: 'content_delta', delta: 'x' } as LlmEvent;
          yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } } as LlmEvent;
        },
      });
      const rewriteLlm = createRewriteLlm({
        llm: () => provider('default'),
        providerFor: () => provider('selected'),
      });

      const runner = new IntentFocusRunner({
        root,
        config: {
          baseUrl: 'http://laya:8000',
          model: 'laya-multilingual',
          apiKey: 'k',
          timeoutMs: 10_000,
          skillThreshold: 0.6,
          ontologyBehaviorThreshold: 0.6,
          ontologyFunctionThreshold: 0.6,
          maxSkills: 32,
          maxCapabilities: 96,
          rewriteKeywords: ['上述'],
          rewriteTimeoutMs: 5000,
        },
        client: {
          decide: async (_state, questions) => {
            const scores: Record<string, number> = {};
            for (const qid of Object.keys(questions)) scores[qid] = 0.9;
            return { ok: true, scores, model: 'laya' };
          },
        },
        store: new IntentFocusStore(root),
        isEnabled: () => true,
        isRewriteEnabled: () => true,
        rewriteLlm,
        readHistory: () => [
          { role: 'user', content: '上一轮问题', status: 'completed' },
          { role: 'assistant', content: '上一轮回答', status: 'completed' },
        ],
      });

      const manager = new RunManager({ history: new HistoryStore(root), usage, intentFocus: runner });
      const agent: RunAgentLike = {
        key: { userId: USER, agentName: AGENT },
        activeThreads: 0,
        async *run(_req: AgentRunRequest) {
          yield { type: 'content_delta', delta: 'ok' } as LlmEvent;
        },
      };
      const model: ModelSelection = { model: 'selected-model', apiKey: 'k2' };

      const run = manager.startRun({
        userId: USER,
        threadId: 'th_model',
        agent,
        userMessage: FOLLOW_UP,
        thinking: false,
        model,
      });
      await run.settled;

      expect(seen).toEqual(['selected']);
    } finally {
      usage.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('027 指代改写：SOUL 开关读取（部署后即生效）', () => {
  it('frontmatter 写入 input_rewrite 后，读取侧立即为 true', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-chat-rewrite-soul-'));
    try {
      writeAgent(root, { rewrite: false });
      expect(isIntentFocusEnabled(root, USER, AGENT)).toBe(true);
      expect(isInputRewriteEnabled(root, USER, AGENT)).toBe(false);

      writeAgent(root, { rewrite: true });

      expect(isInputRewriteEnabled(root, USER, AGENT)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * 改写口径回归（FR-044，031）：改写文本**只作聚焦素材**，
 * 不进会话历史 / 消息数组 / `systemExtra` 的聚焦段 / SSE 事件 / 下一步动作卡片
 * （027 契约 C-1）。
 */
describe('027 指代改写：口径回归（FR-044）', () => {
  it('改写文本不进历史 / systemExtra 聚焦段 / SSE / 卡片', async () => {
    const env = await setup({ rewrite: true });
    const thread = ctxOf(env.app).threadStore.create(USER, AGENT);

    await send(env.app, thread.threadId, ORIGINAL);
    const second = await send(env.app, thread.threadId, FOLLOW_UP);
    expect(second.statusCode).toBe(200);
    // 改写确实发生了（否则下面几条断言无意义）
    expect(env.llmLog.rewritePrompts).toHaveLength(1);

    // SSE 事件
    expect(second.payload).not.toContain(REWRITTEN);

    // 会话历史 / 消息数组（摘要与记忆的来源）
    const raw = historyRaw(env.root, thread.threadId);
    expect(raw).not.toContain(REWRITTEN);

    // systemExtra 的聚焦段与卡片通道：留档与下发同源
    const records = new IntentFocusStore(env.root).readAll(USER, AGENT, thread.threadId);
    expect(records).toHaveLength(2);
    for (const record of records) {
      expect(record.prompt).not.toContain(REWRITTEN);
      expect(record.tool_tip_behaviors.map((tip) => tip.title)).not.toContain(REWRITTEN);
    }
    // 改写文本只在留档里可查（排障用），不在任何用户可见通道
    expect(records[1]!.rewrite_query).toBe(REWRITTEN);
  });
});
