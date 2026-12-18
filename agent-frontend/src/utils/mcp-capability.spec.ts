import { describe, expect, it } from 'vitest'

import type { McpServerRef, McpServiceStatus } from '../api/types'
import { MCP_CAPABILITY_COPY } from '../constants/mcp'
import { mcpOpenLabel, resolveDialogServer, toMcpCapabilityView } from './mcp-capability'

function server(overrides: Partial<McpServiceStatus> = {}): McpServiceStatus {
  return {
    name: 'jev_agent',
    transport: 'http',
    status: 'connected',
    display_name: '排产决策助手',
    description: '提供排产推演与查询',
    tool_count: 2,
    tools: [
      { name: 'run_pipeline', label: '启动推演', description: '启动一次排产推演' },
      { name: 'query_result', label: '查询结果', description: '' },
    ],
    ...overrides,
  }
}

describe('toMcpCapabilityView —— 基础归一与回退', () => {
  it('完整字段：标题、介绍、状态、接入方式、工具数与卡片', () => {
    const vm = toMcpCapabilityView(server())
    expect(vm.displayName).toBe('排产决策助手')
    expect(vm.dialogTitle).toBe('排产决策助手 能力全景')
    expect(vm.intro).toBe('提供排产推演与查询')
    expect(vm.transportLabel).toBe('HTTP')
    expect(vm.statusLabel).toBe('连接正常')
    expect(vm.statusTone).toBe('success')
    expect(vm.toolCountText).toBe('2')
    expect(vm.toolCountHint).toBe('')
    expect(vm.emptyText).toBeNull()
    expect(vm.tools).toEqual([
      { key: 'run_pipeline', label: '启动推演', description: '启动一次排产推演', code: 'run_pipeline' },
      { key: 'query_result', label: '查询结果', description: '暂无说明', code: 'query_result' },
    ])
  })

  it('缺中文名/介绍/工具标签/工具说明时全部兜底', () => {
    const vm = toMcpCapabilityView(
      server({
        display_name: '  ',
        description: '',
        tools: [{ name: 't1', label: '', description: '  ' }],
        tool_count: 1,
      }),
    )
    expect(vm.displayName).toBe('jev_agent')
    expect(vm.dialogTitle).toBe('jev_agent 能力全景')
    expect(vm.intro).toBe('暂无介绍')
    expect(vm.tools[0]).toEqual({
      key: 't1',
      label: 't1',
      description: '暂无说明',
      code: 't1',
    })
    expect(mcpOpenLabel({ name: 'jev_agent', display_name: ' ' })).toBe('查看 jev_agent 的能力全景')
  })

  it('四态连接状态文案与色调：connected / failed / unknown / 无快照（未知）', () => {
    expect(toMcpCapabilityView(server({ status: 'connected' }))).toMatchObject({
      statusLabel: '连接正常',
      statusTone: 'success',
    })
    expect(toMcpCapabilityView(server({ status: 'failed' }))).toMatchObject({
      statusLabel: '连接失败',
      statusTone: 'error',
    })
    expect(toMcpCapabilityView(server({ status: 'unknown' }))).toMatchObject({
      statusLabel: '未连接',
      statusTone: 'pending',
    })
    const noSnapshot = toMcpCapabilityView(server({ status: undefined }) as McpServerRef)
    expect(noSnapshot).toMatchObject({ statusLabel: '未知', statusTone: 'muted' })
  })

  it('接入方式：stdio 原样、未知值兜底', () => {
    expect(toMcpCapabilityView(server({ transport: 'stdio' })).transportLabel).toBe('stdio')
    expect(toMcpCapabilityView(server({ transport: 'grpc' })).transportLabel).toBe('grpc')
    expect(toMcpCapabilityView(server({ transport: '' })).transportLabel).toBe('—')
  })

  it('工具数未知：显示 — 与提示，卡片区显示提示空态', () => {
    const vm = toMcpCapabilityView(server({ tool_count: null, tools: [] }))
    expect(vm.toolCountText).toBe('—')
    expect(vm.toolCountHint).toBe(MCP_CAPABILITY_COPY.emptyWhitelistHint)
    expect(vm.emptyText).toBe(MCP_CAPABILITY_COPY.emptyWhitelistHint)
  })

  it('工具数为 0：显示 0，卡片区显示暂无可用工具', () => {
    const vm = toMcpCapabilityView(server({ tool_count: 0, tools: [] }))
    expect(vm.toolCountText).toBe('0')
    expect(vm.toolCountHint).toBe('')
    expect(vm.emptyText).toBe('暂无可用工具')
  })

  it('旧后端缺字段（display_name/description/tools/tool_count 缺失）不报错、按未配置兜底', () => {
    const legacy = { name: 'ocr', transport: 'http', status: 'connected' } as unknown as McpServiceStatus
    const vm = toMcpCapabilityView(legacy)
    expect(vm.displayName).toBe('ocr')
    expect(vm.intro).toBe('暂无介绍')
    expect(vm.tools).toEqual([])
    expect(vm.toolCountText).toBe('—')
    expect(vm.emptyText).toBe(MCP_CAPABILITY_COPY.emptyWhitelistHint)
  })
})

describe('resolveDialogServer —— 当前数字人优先实时快照', () => {
  const detail: McpServerRef = {
    name: 'jev_agent',
    transport: 'http',
    display_name: '排产决策助手',
    description: '提供排产推演与查询',
    tool_count: 2,
    tools: [],
    status: 'unknown',
  }
  const live: McpServiceStatus = server({ status: 'connected', display_name: '实时名称' })

  it('当前数字人且快照含同名项 → 使用实时快照', () => {
    expect(resolveDialogServer('agent-a', detail, 'agent-a', [live])).toBe(live)
  })

  it('非当前数字人 → 使用详情（即使快照含同名项）', () => {
    expect(resolveDialogServer('agent-b', detail, 'agent-a', [live])).toBe(detail)
  })

  it('当前数字人但快照无同名项 / 未选中 → 使用详情', () => {
    expect(resolveDialogServer('agent-a', detail, 'agent-a', [])).toBe(detail)
    expect(resolveDialogServer('agent-a', detail, null, [live])).toBe(detail)
  })
})
