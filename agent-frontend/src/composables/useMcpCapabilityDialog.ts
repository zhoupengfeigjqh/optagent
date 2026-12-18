/**
 * MCP 能力全景弹窗状态（037）：ChatPanel 只持有一份状态；聊天头部与「数字人」弹窗两处入口
 * 通过本 composable 打开同一弹窗（当前数字人的服务优先实时快照，口径由 resolveDialogServer 收口）。
 */
import { shallowRef, type Ref } from 'vue'

import type { McpServerRef, McpServiceStatus } from '../api/types'
import { resolveDialogServer } from '../utils/mcp-capability'

export interface McpCapabilityDialogStore {
  /** 当前弹窗展示的服务；`null` = 弹窗关闭 */
  activeServer: Ref<McpServerRef | null>
  /** 聊天头部快照入口 */
  openFromSnapshot(server: McpServiceStatus): void
  /** 「数字人」弹窗入口（携带所属数字人名称） */
  openFromAgentPanel(
    agentName: string,
    server: McpServerRef,
    currentAgentName: string | null,
    mcpServers: readonly McpServiceStatus[],
  ): void
  close(): void
}

export function useMcpCapabilityDialog(): McpCapabilityDialogStore {
  const activeServer = shallowRef<McpServerRef | null>(null)

  function openFromSnapshot(server: McpServiceStatus): void {
    activeServer.value = server
  }

  function openFromAgentPanel(
    agentName: string,
    server: McpServerRef,
    currentAgentName: string | null,
    mcpServers: readonly McpServiceStatus[],
  ): void {
    activeServer.value = resolveDialogServer(agentName, server, currentAgentName, mcpServers)
  }

  function close(): void {
    activeServer.value = null
  }

  return { activeServer, openFromSnapshot, openFromAgentPanel, close }
}
