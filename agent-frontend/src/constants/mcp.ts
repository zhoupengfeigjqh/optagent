/**
 * MCP 展示文案与状态映射（037：聊天头部状态项与能力全景弹窗共用单一来源，避免文案漂移）。
 */
import type { McpConnectionStatus } from '../api/types'

/** 连接状态三态文案（沿用既有头部口径：`unknown` = 尚无连接结果 → 未连接，不渲染为故障） */
export const MCP_STATUS_LABEL: Readonly<Record<McpConnectionStatus, string>> = {
  connected: '连接正常',
  failed: '连接失败',
  unknown: '未连接',
}

export type McpStatusTone = 'success' | 'error' | 'pending' | 'muted'

/** 连接状态对应的展示色调（仅用于圆点等辅助色，状态文字恒存在） */
export const MCP_STATUS_TONE: Readonly<Record<McpConnectionStatus, McpStatusTone>> = {
  connected: 'success',
  failed: 'error',
  unknown: 'pending',
}

/** 非当前数字人详情无实时快照时的展示文案 */
export const MCP_STATUS_NO_SNAPSHOT_LABEL = '未知'
export const MCP_STATUS_NO_SNAPSHOT_TONE: McpStatusTone = 'muted'

/** 能力全景弹窗固定文案（逐字口径见 contracts/ui-contract.md §2.5） */
export const MCP_CAPABILITY_COPY = {
  sectionTitle: 'MCP 能力全景',
  introFallback: '暂无介绍',
  toolDescFallback: '暂无说明',
  emptyWhitelistHint: '未配置工具白名单，连接后可查看',
  noTools: '暂无可用工具',
  footer: '仅展示该服务已配置的工具能力',
  metricToolCount: '工具数',
  metricStatus: '连接状态',
  metricTransport: '接入方式',
  unknownCount: '—',
  dialogSuffix: ' 能力全景',
  openAriaPrefix: '查看 ',
  openAriaSuffix: ' 的能力全景',
  closeLabel: '关闭',
} as const

/** 弹窗标题：`{显示名} 能力全景` */
export function capabilityDialogTitle(displayName: string): string {
  return `${displayName}${MCP_CAPABILITY_COPY.dialogSuffix}`
}

/** 入口可读名称：`查看 {显示名} 的能力全景` */
export function capabilityOpenLabel(displayName: string): string {
  return `${MCP_CAPABILITY_COPY.openAriaPrefix}${displayName}${MCP_CAPABILITY_COPY.openAriaSuffix}`
}
