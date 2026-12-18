/**
 * MCP 能力视图归一（037）：把后端能力视图归一为弹窗渲染模型。
 * 纯函数、无副作用；对缺失字段做兜底以兼容尚未升级的 backend。
 */
import type { McpServerRef, McpServiceStatus } from '../api/types'
import {
  MCP_CAPABILITY_COPY,
  MCP_STATUS_LABEL,
  MCP_STATUS_NO_SNAPSHOT_LABEL,
  MCP_STATUS_NO_SNAPSHOT_TONE,
  MCP_STATUS_TONE,
  capabilityDialogTitle,
  capabilityOpenLabel,
  type McpStatusTone,
} from '../constants/mcp'

export interface McpCapabilityToolView {
  /** 列表 key（工具名，缺省时用索引兜底） */
  key: string
  /** 工具中文展示名（空则回退原始名） */
  label: string
  /** 工具说明（空则回退「暂无说明」） */
  description: string
  /** 工具标识胶囊（原始工具名） */
  code: string
}

export interface McpCapabilityViewModel {
  /** 中文名（缺省回退英文服务名） */
  displayName: string
  /** 英文服务名 */
  name: string
  /** 中文介绍（缺省回退「暂无介绍」） */
  intro: string
  /** 弹窗标题：`{displayName} 能力全景` */
  dialogTitle: string
  /** 接入方式展示文案：`HTTP` / `stdio` */
  transportLabel: string
  /** 连接状态文案（连接正常 / 连接失败 / 未连接 / 未知） */
  statusLabel: string
  /** 连接状态色调（仅辅助色） */
  statusTone: McpStatusTone
  /** 工具数展示文案（未知为 `—`） */
  toolCountText: string
  /** 工具数补充提示（仅未知时非空） */
  toolCountHint: string
  /** 工具能力卡片（已做说明回退） */
  tools: McpCapabilityToolView[]
  /** 卡片区/空态提示（非空时替代卡片网格） */
  emptyText: string | null
}

function nonEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function resolveStatus(status: McpServerRef['status']): { label: string; tone: McpStatusTone } {
  if (status === 'connected' || status === 'failed' || status === 'unknown') {
    return { label: MCP_STATUS_LABEL[status], tone: MCP_STATUS_TONE[status] }
  }
  return { label: MCP_STATUS_NO_SNAPSHOT_LABEL, tone: MCP_STATUS_NO_SNAPSHOT_TONE }
}

function resolveTransport(transport: unknown): string {
  if (transport === 'http') return 'HTTP'
  if (transport === 'stdio') return 'stdio'
  return nonEmpty(transport) || MCP_CAPABILITY_COPY.unknownCount
}

export function toMcpCapabilityView(server: McpServerRef | McpServiceStatus): McpCapabilityViewModel {
  const name = typeof server.name === 'string' ? server.name : ''
  const displayName = nonEmpty(server.display_name) || name
  const intro = nonEmpty(server.description) || MCP_CAPABILITY_COPY.introFallback
  const status = resolveStatus(server.status)
  const rawTools = Array.isArray(server.tools) ? server.tools : []
  const tools: McpCapabilityToolView[] = rawTools.map((tool, index) => {
    const toolName = nonEmpty(tool?.name)
    return {
      key: toolName !== '' ? toolName : `tool-${index}`,
      label: nonEmpty(tool?.label) || toolName || '未命名工具',
      description: nonEmpty(tool?.description) || MCP_CAPABILITY_COPY.toolDescFallback,
      code: toolName,
    }
  })
  const toolCount =
    typeof server.tool_count === 'number' && Number.isFinite(server.tool_count)
      ? server.tool_count
      : null
  const toolCountText =
    toolCount === null ? MCP_CAPABILITY_COPY.unknownCount : String(toolCount)
  const toolCountHint = toolCount === null ? MCP_CAPABILITY_COPY.emptyWhitelistHint : ''
  const emptyText =
    toolCount === null
      ? MCP_CAPABILITY_COPY.emptyWhitelistHint
      : tools.length === 0
        ? MCP_CAPABILITY_COPY.noTools
        : null

  return {
    displayName,
    name,
    intro,
    dialogTitle: capabilityDialogTitle(displayName),
    transportLabel: resolveTransport(server.transport),
    statusLabel: status.label,
    statusTone: status.tone,
    toolCountText,
    toolCountHint,
    tools,
    emptyText,
  }
}

/** 入口按钮的可读名称：`查看 {显示名} 的能力全景` */
export function mcpOpenLabel(server: Pick<McpServerRef, 'name' | 'display_name'>): string {
  const displayName = nonEmpty(server.display_name) || nonEmpty(server.name)
  return capabilityOpenLabel(displayName)
}

/**
 * 数字人弹窗入口的弹窗服务解析：当前数字人且实时快照含同名项 → 用实时快照；
 * 其它情况（非当前数字人或快照缺失）→ 用详情中的服务。只做选择，不修改入参。
 */
export function resolveDialogServer(
  agentName: string,
  server: McpServerRef,
  currentAgentName: string | null,
  mcpServers: readonly McpServiceStatus[],
): McpServerRef {
  if (currentAgentName !== null && agentName === currentAgentName) {
    const live = mcpServers.find((item) => item.name === server.name)
    if (live !== undefined) return live
  }
  return server
}
