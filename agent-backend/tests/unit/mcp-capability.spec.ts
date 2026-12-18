import { describe, expect, it } from 'vitest';
import {
  MCP_TOOL_DESCRIPTION_MAX_CHARS,
  toMcpCapabilityView,
  toMcpSnapshotItem,
  type DiscoveredMcpTool,
} from '../../src/domain/mcp-capability.js';
import type { McpServerConfig } from '../../src/types.js';

function config(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    name: 'jev_agent',
    transport: 'http',
    url: 'http://internal:8000/mcp',
    headers: { 'X-MCP-Token': 'secret-token' },
    command: 'python',
    args: ['-u', 'srv.py'],
    displayName: ' 排产决策助手 ',
    description: ' 提供排产推演与查询 ',
    ...overrides,
  };
}

function assertInvariant(view: ReturnType<typeof toMcpCapabilityView>): void {
  if (view.tool_count === null) expect(view.tools).toEqual([]);
  else expect(view.tools).toHaveLength(view.tool_count);
}

describe('toMcpCapabilityView —— 白名单非空', () => {
  it('按白名单去重保序生成工具骨架，label 优先级 tool_labels → title → name，说明取自发现工具', () => {
    const discovered: DiscoveredMcpTool[] = [
      { name: 'run_pipeline', title: '服务端标题（不覆盖平台配置）', description: ' 启动一次推演 ' },
      { name: 'query_result', title: '查询结果（服务端）', description: '' },
      { name: 'extra_tool', title: '未在白名单', description: '不应出现' },
    ];
    const view = toMcpCapabilityView(
      config({
        allowedTools: ['run_pipeline', 'query_result', 'missing_tool', 'run_pipeline'],
        toolLabels: { run_pipeline: ' 启动推演 ', query_result: '' },
      }),
      discovered,
    );

    expect(view.display_name).toBe('排产决策助手');
    expect(view.description).toBe('提供排产推演与查询');
    expect(view.tool_count).toBe(3);
    expect(view.tools).toEqual([
      { name: 'run_pipeline', label: '启动推演', description: '启动一次推演' },
      { name: 'query_result', label: '查询结果（服务端）', description: '' },
      { name: 'missing_tool', label: 'missing_tool', description: '' },
    ]);
    assertInvariant(view);
    expect(view.tools.some((t) => t.name === 'extra_tool')).toBe(false);
  });

  it('无已发现工具缓存时仍按白名单展示（label 取自 tool_labels 或原名，说明为空）', () => {
    const view = toMcpCapabilityView(
      config({ allowedTools: ['t1', 't2'], toolLabels: { t2: '第二个工具' } }),
    );
    expect(view.tool_count).toBe(2);
    expect(view.tools).toEqual([
      { name: 't1', label: 't1', description: '' },
      { name: 't2', label: '第二个工具', description: '' },
    ]);
    assertInvariant(view);
  });

  it('工具说明超长裁剪到 240 字并追加省略号', () => {
    const long = '字'.repeat(MCP_TOOL_DESCRIPTION_MAX_CHARS + 20);
    const view = toMcpCapabilityView(
      config({ allowedTools: ['t1'] }),
      [{ name: 't1', description: `  ${long}  ` }],
    );
    expect(view.tools[0]?.description).toHaveLength(MCP_TOOL_DESCRIPTION_MAX_CHARS + 1);
    expect(view.tools[0]?.description.endsWith('…')).toBe(true);
    expect([...(view.tools[0]?.description ?? '')].slice(0, -1).join('')).toBe(
      '字'.repeat(MCP_TOOL_DESCRIPTION_MAX_CHARS),
    );
  });
});

describe('toMcpCapabilityView —— 白名单为空', () => {
  it('有已发现工具缓存时按发现清单展示并计数据', () => {
    const view = toMcpCapabilityView(config({ allowedTools: undefined }), [
      { name: 'a', title: '甲', description: '说明甲' },
      { name: 'b', description: '说明乙' },
      { name: 'a', title: '重复项应去重' },
    ]);
    expect(view.tool_count).toBe(2);
    expect(view.tools).toEqual([
      { name: 'a', label: '甲', description: '说明甲' },
      { name: 'b', label: 'b', description: '说明乙' },
    ]);
    assertInvariant(view);
  });

  it('已发现工具为空数组 → tool_count 为 0（不是未知）', () => {
    const view = toMcpCapabilityView(config({ allowedTools: [] }), []);
    expect(view.tool_count).toBe(0);
    expect(view.tools).toEqual([]);
    assertInvariant(view);
  });

  it('无缓存（undefined）→ tool_count 为 null 且 tools 为空', () => {
    const view = toMcpCapabilityView(config({ allowedTools: [] }), undefined);
    expect(view.tool_count).toBeNull();
    expect(view.tools).toEqual([]);
    assertInvariant(view);
  });
});

describe('toMcpCapabilityView / toMcpSnapshotItem —— 安全与回退', () => {
  it('缺失中文名/介绍时返回空串（不返回 undefined）', () => {
    const view = toMcpCapabilityView(
      config({ displayName: undefined, description: '  ', allowedTools: ['t1'] }),
    );
    expect(view.display_name).toBe('');
    expect(view.description).toBe('');
  });

  it('投影结果绝不包含 headers / url / command / args 等敏感配置', () => {
    const view = toMcpSnapshotItem(config({ allowedTools: ['t1'] }), 'connected', [
      { name: 't1', description: 'ok' },
    ]);
    const serialized = JSON.stringify(view);
    for (const leaked of ['secret-token', 'X-MCP-Token', 'http://internal:8000/mcp', 'python', 'srv.py']) {
      expect(serialized).not.toContain(leaked);
    }
    expect(Object.keys(view).sort()).toEqual(
      ['description', 'display_name', 'name', 'status', 'tool_count', 'tools', 'transport'].sort(),
    );
  });

  it('快照项在能力视图基础上附加 status，其余字段一致', () => {
    const view = toMcpCapabilityView(config({ allowedTools: ['t1'] }), [
      { name: 't1', description: 'ok' },
    ]);
    const item = toMcpSnapshotItem(config({ allowedTools: ['t1'] }), 'failed', [
      { name: 't1', description: 'ok' },
    ]);
    expect(item).toEqual({ ...view, status: 'failed' });
  });
});
