import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Conversation } from '../../api/types'
import HistorySidebar from './HistorySidebar.vue'

const CONVERSATION: Conversation = {
  thread_id: 'th_1',
  agent_name: 'demo',
  title: '第一轮',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T01:00:00Z',
}

describe('HistorySidebar —— 加载占位只在首载出现', () => {
  it('已有列表且 loading：列表照常显示，不被加载态替换（切会话不再闪）', () => {
    const wrapper = mount(HistorySidebar, {
      props: { threads: [CONVERSATION], loading: true },
    })

    expect(wrapper.find('.history-sidebar__list').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('正在加载会话')
  })

  it('空列表且 loading：显示加载占位', () => {
    const wrapper = mount(HistorySidebar, { props: { threads: [], loading: true } })

    expect(wrapper.text()).toContain('正在加载会话')
    expect(wrapper.find('.history-sidebar__list').exists()).toBe(false)
  })

  it('空列表且非 loading：显示空态而不是占位', () => {
    const wrapper = mount(HistorySidebar, { props: { threads: [], loading: false } })

    expect(wrapper.text()).toContain('还没有会话')
    expect(wrapper.text()).not.toContain('正在加载会话')
  })
})

describe('034 —— 进行中标记按条目透传', () => {
  it('running=true 的条目显示标记且只禁用该条的删除', () => {
    const wrapper = mount(HistorySidebar, {
      props: { threads: [{ ...CONVERSATION, running: true }] },
    })

    expect(wrapper.find('.history-item__running').exists()).toBe(true)
    const remove = wrapper.find('.history-item__remove')
    expect((remove.element as HTMLButtonElement).disabled).toBe(true)
  })

  it('running 缺省（旧服务端/旧数据）按 false 处理，不渲染标记', () => {
    const wrapper = mount(HistorySidebar, { props: { threads: [CONVERSATION] } })

    expect(wrapper.find('.history-item__running').exists()).toBe(false)
    expect((wrapper.find('.history-item__remove').element as HTMLButtonElement).disabled).toBe(
      false,
    )
  })
})
