import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import McpStatusItem from './McpStatusItem.vue'

describe('McpStatusItem —— 服务名 + 状态', () => {
  it('连接成功：名称与「连接正常」同时呈现，并带对应状态类', () => {
    const wrapper = mount(McpStatusItem, { props: { name: 'svc', status: 'connected' } })

    expect(wrapper.find('.mcp-status-item__name').text()).toBe('svc')
    expect(wrapper.find('.mcp-status-item__status').text()).toBe('连接正常')
    expect(wrapper.classes()).toContain('mcp-status-item--connected')
  })

  it('不显示传输方式：既没有该节点，文本里也不会漏出 `http`', () => {
    const wrapper = mount(McpStatusItem, { props: { name: 'svc', status: 'unknown' } })

    expect(wrapper.find('.mcp-status-item__transport').exists()).toBe(false)
    expect(wrapper.text()).toBe('svc未连接')
    expect(wrapper.html().toLowerCase()).not.toContain('http')
  })

  it('根元素是可点击按钮：具备对话语义与可读名称，点击 emit open', async () => {
    const wrapper = mount(McpStatusItem, {
      props: { name: 'svc', status: 'connected', displayName: '排产决策助手' },
    })

    expect(wrapper.element.tagName).toBe('BUTTON')
    expect(wrapper.attributes('type')).toBe('button')
    expect(wrapper.attributes('aria-haspopup')).toBe('dialog')
    expect(wrapper.attributes('aria-label')).toBe('查看 排产决策助手 的能力全景')

    await wrapper.trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  it('缺省中文名时回读英文服务名；未知状态值按 unknown 兜底', () => {
    const wrapper = mount(McpStatusItem, {
      props: { name: 'svc', status: 'weird' as never },
    })
    expect(wrapper.attributes('aria-label')).toBe('查看 svc 的能力全景')
    expect(wrapper.text()).toBe('svc未连接')
  })
})
