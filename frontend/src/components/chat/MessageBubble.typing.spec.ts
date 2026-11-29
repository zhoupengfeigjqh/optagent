import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Message } from '../../api/types'
import MessageBubble from './MessageBubble.vue'

interface ToolCallView {
  call_id: string
  name: string
  label?: string
  status: 'running' | 'success' | 'error'
}

function message(over: Partial<Message> = {}): Message {
  return {
    id: '',
    role: 'assistant',
    content: '',
    ts: '2026-11-16T08:00:00.000Z',
    feedback: null,
    ...over,
  }
}

function streaming(text: string, toolCalls: ToolCallView[], stalled = false) {
  return {
    phase: 'streaming' as const,
    text,
    thinking: '',
    toolCalls,
    stalled,
    error: null,
    agentName: null,
  }
}

function mountStreaming(text: string, toolCalls: ToolCallView[], stalled = false) {
  return mount(MessageBubble, {
    props: { message: message({ content: text }), streaming: streaming(text, toolCalls, stalled) },
  })
}

function running(over: Partial<ToolCallView> = {}): ToolCallView {
  return { call_id: 'c1', name: 'fresh__fresh_order_parse', status: 'running', ...over }
}

describe('MessageBubble —— 工具执行期的等待提示', () => {
  it('首个 token 未到（正文为空、无工具）→ 显示「正在思考…」', () => {
    const wrapper = mountStreaming('', [])

    expect(wrapper.find('.typing-indicator').text()).toBe('正在思考…')
  })

  it('正文已非空 + 有 running 工具 → 点名工具，而不是静默', () => {
    const wrapper = mountStreaming('好的，我来解析这张订单。', [
      running({ label: '生鲜订单解析' }),
    ])

    expect(wrapper.find('.typing-indicator').text()).toBe('正在执行「生鲜订单解析」…')
  })

  it('多个工具并行 → 用数量表达，不堆名字', () => {
    const wrapper = mountStreaming('正在处理。', [
      running({ call_id: 'c1', label: '生鲜订单解析' }),
      running({ call_id: 'c2', label: '读取文件' }),
    ])

    expect(wrapper.find('.typing-indicator').text()).toBe('正在执行 2 个工具…')
  })

  it('同一工具重复出现两次 → 去重后仍按单个点名', () => {
    const wrapper = mountStreaming('正在处理。', [
      running({ call_id: 'c1', label: '生鲜订单解析' }),
      running({ call_id: 'c2', label: '生鲜订单解析' }),
    ])

    expect(wrapper.find('.typing-indicator').text()).toBe('正在执行「生鲜订单解析」…')
  })

  it('没有人读名称（label）时回退原始工具名', () => {
    const wrapper = mountStreaming('正在处理。', [running()])

    expect(wrapper.find('.typing-indicator').text()).toBe(
      '正在执行「fresh__fresh_order_parse」…',
    )
  })

  it('工具全部结束、正文在输出 → 仍显示「正在生成回答…」（本轮没结束就不留空档）', () => {
    const wrapper = mountStreaming('已解析完成，共 3 行。', [
      running({ status: 'success', label: '生鲜订单解析' }),
    ])

    expect(wrapper.find('.typing-indicator').text()).toBe('正在生成回答…')
  })

  it('正文为空但工具已结束 → 仍显示「正在思考…」（模型在准备下一段）', () => {
    const wrapper = mountStreaming('', [running({ status: 'success', label: '生鲜订单解析' })])

    expect(wrapper.find('.typing-indicator').text()).toBe('正在思考…')
  })

  it('静默段（TR-66）：正文非空且 >2.5s 无事件 → 「响应较慢，仍在等待…」', () => {
    const wrapper = mountStreaming('好的，我先看一下这张订单。', [], true)

    expect(wrapper.find('.typing-indicator').text()).toBe('响应较慢，仍在等待…')
  })

  it('工具执行中同时处于静默段 → 仍点名工具（工具态优先于泛化文案）', () => {
    const wrapper = mountStreaming('正在处理。', [running({ label: '生鲜订单解析' })], true)

    expect(wrapper.find('.typing-indicator').text()).toBe('正在执行「生鲜订单解析」…')
  })

  it('静默已回落（stalled=false）且正文非空 → 回落为「正在生成回答…」，不消失', () => {
    const wrapper = mountStreaming('已解析完成，共 3 行。', [], false)

    expect(wrapper.find('.typing-indicator').text()).toBe('正在生成回答…')
  })

  it('本轮 streaming 期间恒有提示：工具全结束、正文未增长、未超静默阈值也不留空窗', () => {
    const wrapper = mountStreaming('好的，我先看一下。', [running({ status: 'success' })], false)

    expect(wrapper.find('.typing-indicator').exists()).toBe(true)
  })

  it('非 streaming 阶段（已完成）即便残留 running 记录也不提示', () => {
    const wrapper = mount(MessageBubble, {
      props: {
        message: message({ content: '已完成', status: 'completed' }),
        streaming: {
          phase: 'completed' as const,
          text: '已完成',
          thinking: '',
          toolCalls: [running()],
          error: null,
          agentName: null,
        },
      },
    })

    expect(wrapper.find('.typing-indicator').exists()).toBe(false)
  })
})
