import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { McpServiceStatus } from '../../api/types'
import McpStatusList from './McpStatusList.vue'

const SERVERS: McpServiceStatus[] = [
  {
    name: 'ocr',
    transport: 'http',
    status: 'connected',
    display_name: '文字识别',
    description: '',
    tool_count: 1,
    tools: [],
  },
  {
    name: 'bom',
    transport: 'stdio',
    status: 'failed',
    display_name: '',
    description: '',
    tool_count: null,
    tools: [{ name: 'bom_validate', label: 'BOM 校验', description: '校验' }],
  },
]

describe('McpStatusList', () => {
  it('有服务时逐项渲染，并以 MCP 服务状态命名列表', () => {
    const wrapper = mount(McpStatusList, { props: { servers: SERVERS } })

    expect(wrapper.attributes('aria-label')).toBe('MCP 服务状态')
    expect(wrapper.findAll('li')).toHaveLength(2)
    expect(wrapper.text()).toContain('ocr')
    expect(wrapper.text()).toContain('bom')
  })

  it('空数组不渲染容器（未选定 / 未配置 MCP 时不留空 ul）', () => {
    const wrapper = mount(McpStatusList, { props: { servers: [] } })

    expect(wrapper.find('ul').exists()).toBe(false)
  })

  it('默认 props 下同样不渲染容器', () => {
    const wrapper = mount(McpStatusList)

    expect(wrapper.find('ul').exists()).toBe(false)
  })

  it('点击任一服务项透传 select 事件（携带完整能力对象）', async () => {
    const wrapper = mount(McpStatusList, { props: { servers: SERVERS } })

    await wrapper.findAll('.mcp-status-item')[1]!.trigger('click')

    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(wrapper.emitted('select')?.[0]).toEqual([SERVERS[1]])
  })
})
