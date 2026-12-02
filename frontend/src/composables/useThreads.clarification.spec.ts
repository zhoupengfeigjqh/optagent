/**
 * 单元测试：线程详情里的未决澄清回填（031）。
 *
 * 断连 / 刷新页面后，未落定的澄清仍在服务端挂着；
 * 线程详情要把它带回前端，否则用户会以为这一轮已经结束。
 */
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import type { ThreadDetail } from '../api/types'
import type { ThreadsApi } from '../api/threads'
import { createThreadsStore } from './useThreads'

const DETAIL: ThreadDetail = {
  thread_id: 'th_1',
  agent_name: 'demo',
  title: null,
  created_at: '',
  updated_at: '',
  total: 0,
  running: false,
  pending_interaction: null,
  pending_clarification: null,
  messages: [],
}

const CLARIFICATION = {
  clarification_id: 'c_1',
  title: '请问你想聚焦哪方面信息（可多选）',
  options: [{ id: 'b:1::B1', label: '创建采购单' }],
  min_select: 1,
  allow_skip: true,
  timeout_seconds: 300,
  remaining_seconds: 120,
}

function setup(detail: ThreadDetail = DETAIL) {
  const restoreClarification = vi.fn()
  const api = {
    create: vi.fn(),
    list: vi.fn(async () => []),
    detail: vi.fn(async () => detail),
    rename: vi.fn(),
    remove: vi.fn(),
  } as unknown as ThreadsApi
  const store = createThreadsStore({
    threads: api,
    activeThreadId: ref<string | null>(null),
    currentAgentName: ref<string | null>('demo'),
    restoreClarification,
  })
  return { store, restoreClarification }
}

describe('useThreads —— 未决澄清回填（031）', () => {
  it('线程详情带 pending_clarification → 回填到澄清闸门', async () => {
    const { store, restoreClarification } = setup({
      ...DETAIL,
      pending_clarification: CLARIFICATION,
    })

    await store.select('th_1')

    expect(restoreClarification).toHaveBeenCalledWith(CLARIFICATION)
  })

  it('没有未决澄清 → 不回填', async () => {
    const { store, restoreClarification } = setup()

    await store.select('th_1')

    expect(restoreClarification).not.toHaveBeenCalled()
  })
})