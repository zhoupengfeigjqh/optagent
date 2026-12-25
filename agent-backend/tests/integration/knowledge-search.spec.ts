/**
 * 集成测试：运行期知识库内置工具（T029，US2）
 *
 * 覆盖：挂载 KNOWLEDGE.json 的数字人装配 knowledge_search（范围/方式/条数固定），
 * 未挂载数字人无该工具且无配置不可伪造调用，仅改 KNOWLEDGE.json 即换代重建，
 * 工具按固定配置调用内部端点、失败返回可读错误不中断对话。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../src/config';
import type { AppContext } from '../../src/context.js';
import { agentDir } from '../../src/domain/dirs.js';
import { describeKnowledgeTool } from '../../src/domain/knowledge-config.js';
import type { ChatAgent } from '../../src/infra/agent-factory.js';
import type { LlmProvider } from '../../src/infra/llm/llm-provider.js';
import { KnowledgeClient } from '../../src/infra/knowledge-client.js';
import { createKnowledgeTool } from '../../src/infra/knowledge-tool.js';
import { buildServer } from '../../src/server';
import type { LlmEvent } from '../../src/types.js';

const root = mkdtempSync(path.join(tmpdir(), 'optagent-knowledge-search-'));
const USER = 'admin';
const AGENT = '知识数字人';
const SECRET = 'test-secret-0123456789';
const dir = agentDir(root, USER, AGENT);

let app: FastifyInstance;
let ctx: AppContext;

const stubLlm: LlmProvider = {
  async *streamChat() {
    yield { type: 'content_delta', delta: '已收到问题' } as LlmEvent;
    yield { type: 'done', usage: { inputTokens: 1, outputTokens: 1 } } as LlmEvent;
  },
};

function writeKnowledge(
  bases: string[],
  mode = 'hybrid',
  top_k = 3,
  summary_threshold = 0.6,
  text_threshold = 0.4,
): void {
  writeFileSync(
    path.join(dir, 'KNOWLEDGE.json'),
    JSON.stringify({ bases, mode, top_k, summary_threshold, text_threshold }),
    'utf8',
  );
}

function removeKnowledge(): void {
  rmSync(path.join(dir, 'KNOWLEDGE.json'), { force: true });
}

function agent(): Promise<ChatAgent> {
  return ctx.getOrCreateAgent({ userId: USER, agentName: AGENT });
}

async function runAndCapture(a: ChatAgent): Promise<Array<{ name: string; description: string }>> {
  const runtime = { availableTools: [] as Array<{ name: string; description: string }> };
  for await (const _ of a.run({
    threadId: `thread-${Math.random().toString(36).slice(2)}`,
    messages: [{ role: 'user', content: '查一下知识库' }],
    thinking: false,
    signal: new AbortController().signal,
    runtime,
  })) {
    // 消费完毕以触发工具装配
  }
  return runtime.availableTools;
}

beforeAll(async () => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SOUL.md'), '你是知识助手。\n', 'utf8');
  writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
  writeFileSync(path.join(dir, 'MCP.json'), JSON.stringify({ servers: [] }), 'utf8');
  const configPath = path.join(root, 'config.yaml');
  writeFileSync(configPath, 'models:\n  - model: test-model\n    api_key: test-key\n', 'utf8');
  const config = loadConfig({
    env: {
      PUBLIC_BASE_URL: 'http://backend:3000',
      OPT_AGENT_ROOT: root,
      ADMIN_BACKEND_URL: 'http://127.0.0.1:1',
      AUTH_SECRET: SECRET,
    },
    configPath,
  });
  app = await buildServer({ config, llmProvider: stubLlm });
  ctx = (app as unknown as { ctx: AppContext }).ctx;
  await app.inject({ method: 'POST', url: `/api/agents/${encodeURIComponent(AGENT)}/select` });
});

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  removeKnowledge();
});

describe('工具装配', () => {
  it('未挂载 KNOWLEDGE.json：config.knowledge 为空且工具清单无 knowledge_search', async () => {
    const a = await agent();
    expect(a.config.knowledge).toBeUndefined();
    const tools = await runAndCapture(a);
    expect(tools.some((tool) => tool.name === 'knowledge_search')).toBe(false);
  });

  it('挂载后：工具清单含 knowledge_search，说明含所选库名与配置', async () => {
    writeKnowledge(['甲库', '乙库'], 'hybrid', 3);
    const a = await agent();
    expect(a.config.knowledge).toEqual({
      bases: ['甲库', '乙库'],
      mode: 'hybrid',
      top_k: 3,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    });
    const tools = await runAndCapture(a);
    expect(tools.some((tool) => tool.name === 'knowledge_search')).toBe(true);
    const description = describeKnowledgeTool(a.config.knowledge!);
    expect(description).toContain('甲库');
    expect(description).toContain('乙库');

    const tool = createKnowledgeTool(
      a.config.knowledge!,
      new KnowledgeClient({ adminBackendUrl: 'http://127.0.0.1:1' }),
      { userId: USER, agentName: AGENT, threadId: 't-schema' },
      { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    );
    expect((tool.parameters as { required?: string[] }).required).toEqual(['query']);
    expect((tool.parameters as { additionalProperties?: boolean }).additionalProperties).toBe(false);
  });

  it('仅改 KNOWLEDGE.json 即换代重建，实例按新配置生效（含阈值）', async () => {
    writeKnowledge(['甲库'], 'vector', 5, 0.5, 0.5);
    const before = await agent();
    expect(before.config.knowledge).toEqual({
      bases: ['甲库'],
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    });

    writeKnowledge(['乙库'], 'keyword', 9, 0.2, 0.8);
    const after = await agent();
    expect(after).not.toBe(before);
    expect(after.config.knowledge).toEqual({
      bases: ['乙库'],
      mode: 'keyword',
      top_k: 9,
      summary_threshold: 0.2,
      text_threshold: 0.8,
    });
    const tools = await runAndCapture(after);
    expect(tools.some((tool) => tool.name === 'knowledge_search')).toBe(true);
    expect(describeKnowledgeTool(after.config.knowledge!)).toContain('乙库');
  });
});

describe('按固定配置调用内部端点', () => {
  it('请求体固定 query/kb_names/mode/top_k/summary_threshold/text_threshold，携带 Bearer 与 X-Request-Id', async () => {
    const capture: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        capture.push({ url, init });
        return new Response(
          JSON.stringify({
            note: '',
            total_chunks: 1,
            elapsed_ms: 3,
            hits: [
              { kb_name: '甲库', file_id: 'f', file_name: 'a.txt', chunk_index: 1, text: '命中正文', score: 0.9 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const config = {
      bases: ['甲库', '乙库'],
      mode: 'hybrid' as const,
      top_k: 3,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    };
    const tool = createKnowledgeTool(
      config,
      new KnowledgeClient({ adminBackendUrl: 'http://admin.test', authSecret: SECRET }),
      { userId: USER, agentName: AGENT, threadId: 't-1', xRequestId: 'req-1' },
      { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    );
    const result = await tool.execute('call-1', { query: '苹果' });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(JSON.parse(text).hits[0].kb_name).toBe('甲库');

    expect(capture).toHaveLength(1);
    expect(capture[0]!.url).toBe('http://admin.test/internal/knowledge/search');
    const headers = capture[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^Bearer /);
    expect(headers['X-Request-Id']).toBe('req-1');
    const sent = JSON.parse(String(capture[0]!.init.body));
    expect(sent).toMatchObject({
      query: '苹果',
      kb_names: ['甲库', '乙库'],
      mode: 'hybrid',
      top_k: 3,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    });
    expect(sent).not.toHaveProperty('kb_name');
  });

  it('端点失败时工具返回可读错误结果而非抛出（对话不中断）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'ADM_UNAUTHENTICATED', message: '未授权' } }), { status: 401 })),
    );
    const tool = createKnowledgeTool(
      { bases: ['甲库'], mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 },
      new KnowledgeClient({ adminBackendUrl: 'http://admin.test', authSecret: SECRET }),
      { userId: USER, agentName: AGENT, threadId: 't-2' },
      { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    );
    const result = await tool.execute('call-2', { query: '苹果' });
    expect((result.details as Record<string, unknown>).toolError).toMatchObject({ code: 'ADM_UNAUTHENTICATED' });
  });
});
