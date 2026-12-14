import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TurnRecoveryNotice from './TurnRecoveryNotice.vue'

describe('TurnRecoveryNotice —— 两态提示（US1 / US5）', () => {
  it('running：说明本轮仍在生成，并提供「停止本轮」', async () => {
    const wrapper = mount(TurnRecoveryNotice, { props: { mode: 'running' } })

    expect(wrapper.get('[role="status"]').text()).toContain('本轮仍在生成中')
    const stop = wrapper.get('button')
    expect(stop.text()).toBe('停止本轮')
    await stop.trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
  })

  it('unfinished：说明本轮未生成回复，并提供「重试」「取消」两个出口', async () => {
    const wrapper = mount(TurnRecoveryNotice, { props: { mode: 'unfinished' } })

    expect(wrapper.get('[role="status"]').text()).toContain('本轮未生成回复')
    const [retry, cancel] = wrapper.findAll('button')
    expect(retry!.text()).toBe('重试')
    expect(cancel!.text()).toBe('取消')

    await retry!.trigger('click')
    await cancel!.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('取消在途：两个动作都禁用，取消按钮改说「取消中…」', async () => {
    const wrapper = mount(TurnRecoveryNotice, { props: { mode: 'unfinished', pending: true } })

    const buttons = wrapper.findAll('button')
    expect(buttons.map((button) => button.attributes('disabled'))).toEqual(['', ''])
    expect(buttons[1]!.text()).toBe('取消中…')
  })

  it('两态互斥：running 不渲染「重试」「取消」，unfinished 不渲染「停止本轮」', () => {
    const running = mount(TurnRecoveryNotice, { props: { mode: 'running' } })
    const unfinished = mount(TurnRecoveryNotice, { props: { mode: 'unfinished' } })

    expect(running.findAll('button').map((b) => b.text())).toEqual(['停止本轮'])
    expect(unfinished.findAll('button').map((b) => b.text())).toEqual(['重试', '取消'])
  })
})
