import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentInstanceFactory } from '../../src/infra/agent-factory.js';
import type { McpClientLike } from '../../src/infra/mcp/mcp-manager.js';

const roots: string[] = [];

function createAgentDir(root: string, agentName: string): void {
  const dir = path.join(root, 'users', 'admin', 'agents', agentName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SOUL.md'), '你是助手。\n', 'utf8');
  writeFileSync(
    path.join(dir, 'MCP.json'),
    JSON.stringify({
      servers: [
        {
          name: 'bom-service',
          transport: 'http',
          url: 'http://127.0.0.1:1/mcp',
          allowed_tools: ['bom_merge'],
        },
      ],
    }),
    'utf8',
  );
}

function stubLogger(): Logger {
  const logger = {
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  };
  return logger as unknown as Logger;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('AgentInstanceFactory —— 连接后自动发现工具清单（037）', () => {
  it('MCP 建连成功即触发 tools/list，服务端 title/说明进入缓存并经 onMcpStatus 补推快照', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'optagent-mcp-prefetch-'));
    roots.push(root);
    createAgentDir(root, 'BOM数字人');

    const tools = [
      { name: 'bom_merge', title: '合并 BOM', description: '提交 BOM 后台合并' },
    ];
    const listTools = vi.fn(async () => ({ tools }));
    const client: McpClientLike = {
      listTools,
      callTool: async () => 'ok',
      close: async () => {},
      onClose: () => {},
      ping: async () => ({}),
    };
    const onMcpStatus = vi.fn();
    const factory = new AgentInstanceFactory({
      root,
      llm: () => {
        throw new Error('本用例不调用模型');
      },
      logger: stubLogger(),
      mcpTimeoutMs: 1000,
      publicBaseUrl: 'http://backend:3000',
      fileSignSecret: 'test-secret',
      onMcpStatus,
      createMcpClient: async () => client,
    });

    const agent = await factory.create({ userId: 'admin', agentName: 'BOM数字人' });
    await vi.waitFor(() => expect(listTools).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(agent.mcpCachedToolsOf?.('bom-service')).toEqual(tools),
    );
    expect(agent.mcpStatusOf('bom-service')).toBe('connected');
    // 连接变化推送一次 + 工具发现补推一次（缓存写入后的 onToolsDiscovered）
    expect(onMcpStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
    await agent.dispose?.();
  });
});
