/**
 * 单元测试：聊天区的 Esc 中断瀑布（031，从 ChatPanel 抽出）。
 *
 * 顺序错了就是灾难（该关的弹窗没关、反而把正在输出的回答掐了），
 * 所以逐条钉住优先级。
 */
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useChatEscape } from './useChatEscape'

interface State {
  mentionOpen: boolean
  skillOpen: boolean
  searchOpen: boolean
  sending: boolean
}

function mountEscape(overrides: Partial<State> = {}) {
  const state: State = {
    mentionOpen: false,
    skillOpen: false,
    searchOpen: false,
    sending: true,
    ...overrides,
  }
  const onStop = vi.fn()
  const wrapper = mount(
    defineComponent({
      setup() {
        useChatEscape({
          mentionOpen: () => state.mentionOpen,
          skillOpen: () => state.skillOpen,
          searchOpen: () => state.searchOpen,
          sending: () => state.sending,
          onStop,
        })
        return () => h('div')
      },
    }),
  )
  return { wrapper, onStop, state }
}

function pressEscape(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('useChatEscape', () => {
  it('本轮正在流式 → 中断', () => {
    const { onStop } = mountEscape()

    pressEscape()

    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('原生 dialog 打开 → 让路（不中断）', () => {
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.appendChild(dialog)
    const { onStop } = mountEscape()

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('@引用面板打开 → 不重复消费（不中断）', () => {
    const { onStop } = mountEscape({ mentionOpen: true })

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('技能面板打开 → 不中断', () => {
    const { onStop } = mountEscape({ skillOpen: true })

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('会话内搜索打开 → 不中断', () => {
    const { onStop } = mountEscape({ searchOpen: true })

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('本轮不在流式 → 不拦（什么都不做）', () => {
    const { onStop } = mountEscape({ sending: false })

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('事件已被处理（defaultPrevented）→ 不拦', () => {
    const { onStop } = mountEscape()
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    event.preventDefault()

    window.dispatchEvent(event)

    expect(onStop).not.toHaveBeenCalled()
  })

  it('非 Escape 键 → 不处理', () => {
    const { onStop } = mountEscape()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))

    expect(onStop).not.toHaveBeenCalled()
  })

  it('卸载后不再监听', () => {
    const { wrapper, onStop } = mountEscape()

    wrapper.unmount()
    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })
})