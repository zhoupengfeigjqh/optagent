import { shallowRef } from 'vue'
import { describe, expect, it } from 'vitest'

import type { McpServerRef, McpServiceStatus } from '../api/types'
import { useMcpCapabilityDialog } from './useMcpCapabilityDialog'

const live: McpServiceStatus = {
  name: 'jev_agent',
  transport: 'http',
  status: 'connected',
  title: '实时中文名',
  description: '',
  tool_count: 1,
  tools: [],
}

const detail: McpServerRef = {
  name: 'jev_agent',
  transport: 'http',
  title: '详情中文名',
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

  it('打开期间实时快照更新：当前数字人的服务跟随同名新快照，覆盖后回退，关闭后清空', () => {
    const servers = shallowRef<McpServiceStatus[]>([live])
    const store = useMcpCapabilityDialog({ liveServers: () => servers.value })

    store.openFromSnapshot(live)
    expect(store.activeServer.value).toBe(live)

    const updated: McpServiceStatus = { ...live, status: 'failed', title: '更新中文名' }
    servers.value = [updated]
    expect(store.activeServer.value).toBe(updated)

    servers.value = [{ ...live, name: 'other_agent' }]
    expect(store.activeServer.value).toBe(live)

    store.close()
    expect(store.activeServer.value).toBeNull()
  })

  it('数字人弹窗入口：当前数字人服务随实时快照更新，非当前数字人保持详情不变', () => {
    const servers = shallowRef<McpServiceStatus[]>([live])
    const store = useMcpCapabilityDialog({ liveServers: () => servers.value })

    store.openFromAgentPanel('agent-a', detail, 'agent-a', servers.value)
    expect(store.activeServer.value).toBe(live)
    const updated: McpServiceStatus = { ...live, status: 'failed' }
    servers.value = [updated]
    expect(store.activeServer.value).toBe(updated)

    store.openFromAgentPanel('agent-b', detail, 'agent-a', servers.value)
    servers.value = [{ ...live, title: '后续变化' }]
    expect(store.activeServer.value).toBe(detail)
  })

  it('当前数字人但打开时快照缺失：保持详情数据，不随后续快照出现而切换', () => {
    const servers = shallowRef<McpServiceStatus[]>([])
    const store = useMcpCapabilityDialog({ liveServers: () => servers.value })

    store.openFromAgentPanel('agent-a', detail, 'agent-a', servers.value)
    expect(store.activeServer.value).toBe(detail)
    servers.value = [live]
    expect(store.activeServer.value).toBe(detail)
  })
})
