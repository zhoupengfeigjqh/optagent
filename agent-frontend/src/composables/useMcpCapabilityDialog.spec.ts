import { describe, expect, it } from 'vitest'

import type { McpServerRef, McpServiceStatus } from '../api/types'
import { useMcpCapabilityDialog } from './useMcpCapabilityDialog'

const live: McpServiceStatus = {
  name: 'jev_agent',
  transport: 'http',
  status: 'connected',
  display_name: '实时中文名',
  description: '',
  tool_count: 1,
  tools: [],
}

const detail: McpServerRef = {
  name: 'jev_agent',
  transport: 'http',
  display_name: '详情中文名',
  description: '',
  tool_count: 1,
  tools: [],
}

describe('useMcpCapabilityDialog', () => {
  it('初始关闭；快照入口直接写入；close 关闭', () => {
    const store = useMcpCapabilityDialog()
    expect(store.activeServer.value).toBeNull()

    store.openFromSnapshot(live)
    expect(store.activeServer.value).toBe(live)

    store.close()
    expect(store.activeServer.value).toBeNull()
  })

  it('数字人弹窗入口：当前数字人优先实时快照，非当前使用详情', () => {
    const store = useMcpCapabilityDialog()

    store.openFromAgentPanel('agent-a', detail, 'agent-a', [live])
    expect(store.activeServer.value).toBe(live)

    store.openFromAgentPanel('agent-b', detail, 'agent-a', [live])
    expect(store.activeServer.value).toBe(detail)
  })
})
