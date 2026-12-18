/**
 * MCP 服务能力视图投影（037）：把「配置（白名单/工具显示名/中文名/介绍）+
 * 运行期缓存（已发现工具）+ 连接状态」投影为前端能力全景弹窗所需的统一安全视图。
 *
 * 唯一实现：详情接口与快照接口/SSE 共用本模块，保证两处入口逐字段一致。
 * 纯函数、无 IO、无网络；返回对象显式白名单构造，绝不展开原始配置（headers/url 等不外泄）。
 */
import type { McpConnectionStatus, McpServerConfig } from '../types.js';

/** 运行期已发现工具的最小结构（与 `McpToolInfo` 结构兼容，不反向依赖 infra 层） */
export interface DiscoveredMcpTool {
  name: string;
  title?: string;
  description?: string;
}

export interface McpToolCapabilityView {
  name: string;
  label: string;
  description: string;
}

export interface McpServerCapabilityView {
  name: string;
  transport: 'stdio' | 'http';
  display_name: string;
  description: string;
  tool_count: number | null;
  tools: McpToolCapabilityView[];
}

export interface McpServerSnapshotView extends McpServerCapabilityView {
  status: McpConnectionStatus;
}

/** 工具说明展示长度上限（超出截断并追加省略号，控制接口/SSE 载荷） */
export const MCP_TOOL_DESCRIPTION_MAX_CHARS = 240;

function nonEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveDescription(discovered: DiscoveredMcpTool | undefined): string {
  const text = nonEmpty(discovered?.description);
  if (text === '') return '';
  const chars = [...text];
  return chars.length > MCP_TOOL_DESCRIPTION_MAX_CHARS
    ? `${chars.slice(0, MCP_TOOL_DESCRIPTION_MAX_CHARS).join('')}…`
    : text;
}

function indexDiscoveredByName(
  discovered: readonly DiscoveredMcpTool[] | undefined,
): Map<string, DiscoveredMcpTool> | undefined {
  if (discovered === undefined) return undefined;
  const map = new Map<string, DiscoveredMcpTool>();
  for (const tool of discovered) {
    const name = nonEmpty(tool.name);
    if (name === '' || map.has(name)) continue;
    map.set(name, tool);
  }
  return map;
}

function toToolView(
  name: string,
  toolLabels: Record<string, string> | undefined,
  discovered: DiscoveredMcpTool | undefined,
): McpToolCapabilityView {
  const label = nonEmpty(toolLabels?.[name]) || nonEmpty(discovered?.title) || name;
  return { name, label, description: resolveDescription(discovered) };
}

/**
 * 投影为配置态/完整能力视图（不含连接状态）。
 *
 * - 白名单非空：白名单去重保序即工具骨架（未发现的工具仍展示名字与标签）。
 * - 白名单为空：若有已发现工具缓存（含空数组）则按其展示；无缓存（`undefined`）则工具数未知（`null`）。
 * - 不变量：`tool_count === null ? tools.length === 0 : tools.length === tool_count`。
 */
export function toMcpCapabilityView(
  config: McpServerConfig,
  discovered?: readonly DiscoveredMcpTool[],
): McpServerCapabilityView {
  const discoveredByName = indexDiscoveredByName(discovered);
  const discoveredList = discovered === undefined ? undefined : [...discoveredByName!.keys()];
  const allowlist: string[] = [];
  for (const raw of config.allowedTools ?? []) {
    const name = nonEmpty(raw);
    if (name !== '' && !allowlist.includes(name)) allowlist.push(name);
  }

  let tools: McpToolCapabilityView[];
  let toolCount: number | null;
  if (allowlist.length > 0) {
    tools = allowlist.map((name) => toToolView(name, config.toolLabels, discoveredByName?.get(name)));
    toolCount = tools.length;
  } else if (discoveredList !== undefined) {
    tools = discoveredList.map((name) =>
      toToolView(name, config.toolLabels, discoveredByName?.get(name)),
    );
    toolCount = tools.length;
  } else {
    tools = [];
    toolCount = null;
  }

  return {
    name: config.name,
    transport: config.transport,
    display_name: nonEmpty(config.displayName),
    description: nonEmpty(config.description),
    tool_count: toolCount,
    tools,
  };
}

/** 投影为快照项（能力视图 + 连接状态）；用于 `current/mcp`、`warm`、SSE 与当前数字人详情。 */
export function toMcpSnapshotItem(
  config: McpServerConfig,
  status: McpConnectionStatus,
  discovered?: readonly DiscoveredMcpTool[],
): McpServerSnapshotView {
  return { ...toMcpCapabilityView(config, discovered), status };
}
