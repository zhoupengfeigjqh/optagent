/**
 * 单元测试：意图澄清在流式会话里的挂起与清理（031）。
 *
 * 与 HITL 的挂起**互斥但同构**：同一套「挂起 → 提交 → 清除」生命周期，
 * 只是事件名、负载与提交端点不同。
 */
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import { RUN_PHASE } from '../constants/events'
import { createChatStreamStore, type ChatStreamDeps } from './useChatStream'

const CLARIFICATION_EVENT = [
  'event: intent_clarification_request',
  'data: {"clarification_id":"c_1","title":"请问你想聚焦哪方面信息（可多选）","options":[{"id":"b:1::B1","label":"创建采购单"}],"min_select":1,"allow_skip":true,"timeout_seconds":300}',
  '',
].join('\n')

const DONE_AFTER_CLARIFICATION = [
  CLARIFICATION_EVENT,
  'event: content',
  'data: {"delta":"完成"}',
  '',
  'event: done',
  'data: {"finish_reason":"completed","usage":{"input_tokens":1,"output_tokens":2},"duration_seconds":1,"message_id":"m_1","agent_name":"demo"}',
  '',
  '',
].join('\n')

function sseFetch(script: string): typeof fetch {
  return (async () =>
    new Response(script, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })) as unknown as typeof fetch
}

function makeDeps(overrides: Partial<ChatStreamDeps> = {}): ChatStreamDeps {
  return {
    activeThreadId: ref('th_1'),
    getModel: () => null,
    storage: null,
    fetchImpl: sseFetch(DONE_AFTER_CLARIFICATION),
    ...overrides,
  }
}

describe('useChatStream —— 意图澄清（031）', () => {
  it('intent_clarification_request 事件 → pendingClarification 置位（含倒计时）', async () => {
    const hanging = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(CLARIFICATION_EVENT + '\n'))
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )) as unknown as typeof fetch
    const store = createChatStreamStore(makeDeps({ fetchImpl: hanging }))

    const sending = store.send({ content: '查一下', attachments: [] })
    await new Promise((r) => setTimeout(r, 20))

    expect(store.phase.value).toBe(RUN_PHASE.STREAMING)
    expect(store.pendingClarification.value).toMatchObject({
      clarification_id: 'c_1',
      title: '请问你想聚焦哪方面信息（可多选）',
      options: [{ id: 'b:1::B1', label: '创建采购单' }],
      remaining_seconds: 300,
    })
    expect(store.clarificationRemainingSeconds.value).toBe(300)

    await store.stop()
    await sending
  })

  it('done 终结后 pendingClarification 清除（弹窗不残留）', async () => {
    const store = createChatStreamStore(makeDeps())

    await store.send({ content: '查一下', attachments: [] })

    expect(store.pendingClarification.value).toBeNull()
  })

  it('提交选择 → 走澄清端点，挂起清除', async () => {
    const submitClarification = vi.fn().mockResolvedValue({ accepted: true, result: 'settled' })
    const hanging = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(CLARIFICATION_EVENT + '\n'))
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )) as unknown as typeof fetch
    const store = createChatStreamStore(
      makeDeps({ fetchImpl: hanging, submitClarification }),
    )

    const sending = store.send({ content: '查一下', attachments: [] })
    await new Promise((r) => setTimeout(r, 20))

    const result = await store.submitClarification(['b:1::B1'])

    expect(result.close).toBe(true)
    expect(store.pendingClarification.value).toBeNull()
    expect(submitClarification).toHaveBeenCalledWith('th_1', {
      clarification_id: 'c_1',
      action: 'submit',
      selected: ['b:1::B1'],
    })

    await store.stop()
    await sending
  })

  it('跳过 → 发 reject，挂起清除', async () => {
    const submitClarification = vi.fn().mockResolvedValue({ accepted: true, result: 'settled' })
    const hanging = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(CLARIFICATION_EVENT + '\n'))
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )) as unknown as typeof fetch
    const store = createChatStreamStore(
      makeDeps({ fetchImpl: hanging, submitClarification }),
    )

    const sending = store.send({ content: '查一下', attachments: [] })
    await new Promise((r) => setTimeout(r, 20))

    await store.skipClarification()

    expect(store.pendingClarification.value).toBeNull()
    expect(submitClarification).toHaveBeenCalledWith('th_1', {
      clarification_id: 'c_1',
      action: 'reject',
    })

    await store.stop()
    await sending
  })

  it('终验失败（CLARIFICATION_INVALID）→ 保留挂起与已选', async () => {
    const submitClarification = vi.fn().mockRejectedValue(
      Object.assign(new Error('请至少选择 1 个聚焦点'), {
        code: 'CLARIFICATION_INVALID',
      }),
    )
    const hanging = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(CLARIFICATION_EVENT + '\n'))
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )) as unknown as typeof fetch
    const store = createChatStreamStore(
      makeDeps({ fetchImpl: hanging, submitClarification }),
    )

    const sending = store.send({ content: '查一下', attachments: [] })
    await new Promise((r) => setTimeout(r, 20))

    const result = await store.submitClarification(['b:1::B1'])

    expect(result.close).toBe(false)
    expect(result.message).toContain('请至少选择 1 个聚焦点')
    expect(store.pendingClarification.value).not.toBeNull()

    await store.stop()
    await sending
  })

  it('两类挂起互斥：澄清挂起不占工具确认的快照', async () => {
    const hanging = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(CLARIFICATION_EVENT + '\n'))
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )) as unknown as typeof fetch
    const store = createChatStreamStore(makeDeps({ fetchImpl: hanging }))

    const sending = store.send({ content: '查一下', attachments: [] })
    await new Promise((r) => setTimeout(r, 20))

    expect(store.pendingInteraction.value).toBeNull()
    expect(store.pendingClarification.value).not.toBeNull()

    await store.stop()
    await sending
  })

  it('恢复挂起（断连 / 刷新页面后回填）', () => {
    const store = createChatStreamStore(makeDeps())

    store.restoreClarification({
      clarification_id: 'c_9',
      title: '请问你想聚焦哪方面信息（可多选）',
      options: [{ id: 'b:1::B9', label: '查询库存' }],
      min_select: 1,
      allow_skip: true,
      timeout_seconds: 300,
      remaining_seconds: 120,
    })

    expect(store.pendingClarification.value?.clarification_id).toBe('c_9')
  })
})