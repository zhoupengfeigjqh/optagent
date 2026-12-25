/**
 * MCP 能力全景弹窗状态（037）：ChatPanel 只持有一份状态；聊天头部与「数字人」弹窗两处入口
 * 通过本 composable 打开同一弹窗（当前数字人的服务优先实时快照，口径由 resolveDialogServer 收口）。
 *
 * 弹窗打开期间快照可能因 SSE / 预热 / 重连而更新：来自当前数字人实时快照的服务登记为 `live`，
 * `activeServer` 每次读取时按服务名从 `liveServers` 重新解析，内容就地刷新；非当前数字人
 * 或打开时快照中不存在的服务登记为 `detail`，保持详情数据不变（037 FR-011、T019）。
 */
import { computed, shallowRef, type Ref } from 'vue'

import type { McpServerRef, McpServiceStatus } from '../api/types'
import { resolveDialogServer } from '../utils/mcp-capability'

export interface McpCapabilityDialogStore {
  /** 当前弹窗展示的服务；`null` = 弹窗关闭。当前数字人的服务随实时快照更新 */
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

export interface McpCapabilityDialogOptions {
  /** 当前数字人的实时快照来源；打开期间变化时弹窗内容随之更新。缺省时内容固定为打开瞬间的数据 */
  liveServers?: () => readonly McpServiceStatus[]
}

interface ActiveTarget {
  /** 服务名（用于在当前数字人实时快照中定位同名项） */
  name: string
  /** `live` = 跟随当前数字人实时快照；`detail` = 固定为数字人详情数据 */
  source: 'live' | 'detail'
  /** 打开瞬间选定的服务（快照中暂缺同名项时回退） */
  server: McpServerRef
}

export function useMcpCapabilityDialog(options: McpCapabilityDialogOptions = {}): McpCapabilityDialogStore {
  const target = shallowRef<ActiveTarget | null>(null)

  const activeServer = computed<McpServerRef | null>(() => {
    const current = target.value
    if (current === null) return null
    if (current.source === 'detail') return current.server
    const live = options.liveServers?.().find((item) => item.name === current.name)
    return live ?? current.server
  })

  function openFromSnapshot(server: McpServiceStatus): void {
    target.value = { name: server.name, source: 'live', server }
  }

  function openFromAgentPanel(
    agentName: string,
    server: McpServerRef,
    currentAgentName: string | null,
    mcpServers: readonly McpServiceStatus[],
  ): void {
    const useLive =
      currentAgentName !== null &&
      agentName === currentAgentName &&
      mcpServers.some((item) => item.name === server.name)
    target.value = {
      name: server.name,
      source: useLive ? 'live' : 'detail',
      server: resolveDialogServer(agentName, server, currentAgentName, mcpServers),
    }
  }

  function close(): void {
    target.value = null
  }

  return { activeServer, openFromSnapshot, openFromAgentPanel, close }
}
