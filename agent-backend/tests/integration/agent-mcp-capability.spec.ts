/**
 * 集成测试：MCP 服务能力视图（037）
 *
 * 覆盖：详情接口配置态投影、当前数字人详情与快照一致性、缓存工具说明合并、
 * 非当前数字人无 status、敏感字段不外泄、SSE 推送载荷完整。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';
import type { AppContext } from '../../src/context.js';
import { agentDir } from '../../src/domain/dirs.js';
import type { ChatAgent } from '../../src/infra/agent-factory.js';
import type { McpToolInfo } from '../../src/infra/mcp/mcp-manager.js';
import { buildServer } from '../../src/server';

const root = mkdtempSync(path.join(tmpdir(), 'optagent-mcp-cap-'));
const USER = 'admin';
const AGENT_A = '能力数字人A';
const AGENT_B = '能力数字人B';
const TOKEN = 'super-secret-token';

let app: FastifyInstance;

function writeAgent(name: string): void {
  const dir = agentDir(root, USER, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SOUL.md'), '你是助手。\n', 'utf8');
  writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
  writeFileSync(
    path.join(dir, 'MCP.json'),
    JSON.stringify({
      servers: [
        {
          name: 'jev_agent',
          transport: 'http',
          url: 'http://127.0.0.1:1/mcp',
          headers: { 'X-MCP-Token': TOKEN },
          display_name: ' 排产决策助手 ',
          description: '提供排产推演与查询',
          allowed_tools: ['run_pipeline', 'query_result'],
          tool_labels: { run_pipeline: '启动推演' },
        },
      ],
    }),
    'utf8',
  );
}

function ctx(): AppContext {
  return (app as unknown as { ctx: AppContext }).ctx;
}

function select(name: string) {
  return app.inject({ method: 'POST', url: `/api/agents/${encodeURIComponent(name)}/select` });
}

interface CapabilityView {
  name: string;
  transport: string;
  display_name: string;
  description: string;
  tool_count: number | null;
  tools: Array<{ name: string; label: string; description: string }>;
  status?: string;
}

interface DetailBody {
  agent_name: string;
  mcp_servers: CapabilityView[];
}

interface SnapshotBody {
  agent_name: string | null;
  mcp_servers: CapabilityView[];
}

let cachedCalls = 0;

function installFakeInstance(
  agentName: string,
  status: 'connected' | 'failed' | 'unknown',
  toolsByServer: Record<string, McpToolInfo[] | undefined>,
): void {
  const fake = {
    key: { userId: USER, agentName },
    activeThreads: 0,
    lastActiveAt: Date.now(),
    dispose: () => undefined,
    mcpStatusOf: () => status,
    mcpCachedToolsOf: (server: string) => {
      cachedCalls += 1;
      return toolsByServer[server];
    },
  } as unknown as ChatAgent;
  ctx().pool.put(fake);
}

beforeAll(async () => {
  mkdirSync(path.join(root, 'users', USER), { recursive: true });
  const configPath = path.join(root, 'config.yaml');
  writeFileSync(configPath, 'models:\n  - model: test-model\n    api_key: test-key\n', 'utf8');
  const config = loadConfig({
    env: { PUBLIC_BASE_URL: 'http://backend:3000', OPT_AGENT_ROOT: root },
    configPath,
  });
  app = await buildServer({ config });
  writeAgent(AGENT_A);
  writeAgent(AGENT_B);
});

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

describe('MCP 能力视图 —— 详情与快照', () => {
  it('未选中：快照为空；非当前数字人详情为配置态（无 status、不含敏感字段）', async () => {
    const snap = await app.inject({ method: 'GET', url: '/api/agents/current/mcp' });
    expect(snap.json()).toEqual({ agent_name: null, mcp_servers: [] });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/agents/${encodeURIComponent(AGENT_A)}`,
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json() as DetailBody;
    const server = body.mcp_servers[0]!;
    expect(server).toMatchObject({
      name: 'jev_agent',
      transport: 'http',
      display_name: '排产决策助手',
      description: '提供排产推演与查询',
      tool_count: 2,
    });
    expect(server.tools).toEqual([
      { name: 'run_pipeline', label: '启动推演', description: '' },
      { name: 'query_result', label: 'query_result', description: '' },
    ]);
    expect(server).not.toHaveProperty('status');
    const raw = detail.body;
    for (const leaked of [TOKEN, 'X-MCP-Token', 'headers', 'url', 'command', 'args']) {
      expect(raw).not.toContain(leaked);
    }
  });

  it('已选中但实例未创建：快照 status=unknown 且与配置态字段一致', async () => {
    expect((await select(AGENT_A)).statusCode).toBe(200);
    const snap = (await app.inject({ method: 'GET', url: '/api/agents/current/mcp' })).json() as SnapshotBody;
    expect(snap.agent_name).toBe(AGENT_A);
    const server = snap.mcp_servers[0]!;
    expect(server).toMatchObject({
      name: 'jev_agent',
      status: 'unknown',
      display_name: '排产决策助手',
      description: '提供排产推演与查询',
      tool_count: 2,
    });
    expect(server.tools).toHaveLength(2);
  });

  it('当前数字人实例已在池：详情与快照逐字段一致，并合并连接状态与缓存工具说明', async () => {
    installFakeInstance(AGENT_A, 'connected', {
      jev_agent: [
        { name: 'run_pipeline', description: '启动一次排产推演流程' },
        { name: 'query_result', title: '查询结果', description: ' 查询推演结果 ' },
      ],
    });

    const snapRes = await app.inject({ method: 'GET', url: '/api/agents/current/mcp' });
    const snap = snapRes.json() as SnapshotBody;
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/agents/${encodeURIComponent(AGENT_A)}`,
    });
    const detail = detailRes.json() as DetailBody;

    expect(snap.mcp_servers[0]).toMatchObject({
      status: 'connected',
      display_name: '排产决策助手',
      description: '提供排产推演与查询',
      tool_count: 2,
      tools: [
        { name: 'run_pipeline', label: '启动推演', description: '启动一次排产推演流程' },
        { name: 'query_result', label: '查询结果', description: '查询推演结果' },
      ],
    });
    // 同一当前服务两个入口逐字段一致
    expect(detail.mcp_servers).toEqual(snap.mcp_servers);
    // 快照响应同样不含敏感字段
    for (const leaked of [TOKEN, 'X-MCP-Token', 'headers', 'url']) {
      expect(snapRes.body).not.toContain(leaked);
    }
    expect(cachedCalls).toBeGreaterThan(0);
  });

  it('非当前数字人详情不带 status，仍按配置返回工具清单', async () => {
    const detail = await app.inject({
      method: 'GET',
      url: `/api/agents/${encodeURIComponent(AGENT_B)}`,
    });
    const server = (detail.json() as DetailBody).mcp_servers[0]!;
    expect(server).not.toHaveProperty('status');
    expect(server.display_name).toBe('排产决策助手');
    expect(server.tool_count).toBe(2);
    expect(server.tools[0]?.description).toBe('');
  });

  it('SSE mcp-status 载荷包含完整能力字段', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const controller = new AbortController();
    try {
      const response = await fetch(`${address}/api/agents/current/mcp/events`, {
        signal: controller.signal,
      });
      const reader = response.body!.getReader();
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('读取 SSE 首帧超时')), 3000),
      );
      const chunk = await Promise.race([reader.read(), timeout]);
      const text = new TextDecoder().decode(chunk.value);
      controller.abort();
      expect(text).toContain('event: mcp-status');
      const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
      expect(dataLine).toBeDefined();
      const payload = JSON.parse(dataLine!.slice('data: '.length)) as SnapshotBody;
      const server = payload.mcp_servers[0]!;
      expect(server).toMatchObject({
        name: 'jev_agent',
        status: 'connected',
        display_name: '排产决策助手',
        description: '提供排产推演与查询',
        tool_count: 2,
      });
      expect(server.tools[0]?.description).toBe('启动一次排产推演流程');
      expect(JSON.stringify(payload)).not.toContain(TOKEN);
    } finally {
      controller.abort();
      await app.close();
    }
  });
});
