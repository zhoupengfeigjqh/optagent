import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import type { ThreadsApi } from '../api/threads'
import type { Conversation, Message, ThreadDetail } from '../api/types'
import { createThreadsStore } from './useThreads'

/**
 * 详情响应夹具。
 *
 * 显式标注 `ThreadDetail`：让 tsc 守住「桩形状 == 接口契约」，避免契约漂移；
 * 用例可用 `calls.detail.mockResolvedValue({ ...DETAIL_FIXTURE, ... })` 改写上游返回。
 */
const DETAIL_FIXTURE: ThreadDetail = {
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

function makeApi(overrides: Partial<Record<keyof ThreadsApi, unknown>> = {}) {
  const calls = {
    create: vi.fn(async () => ({ thread_id: 'th_new', created_at: '', title: null })),
    list: vi.fn(async (): Promise<Conversation[]> => []),
    detail: vi.fn(async () => DETAIL_FIXTURE),
    rename: vi.fn(async (threadId: string, title: string) => ({ thread_id: threadId, title })),
    remove: vi.fn(async () => undefined),
  }
  const api = {
    create: calls.create,
    list: calls.list,
    detail: calls.detail,
    rename: calls.rename,
    remove: calls.remove,
    ...overrides,
  } as unknown as ThreadsApi
  return { api, calls }
}

function makeStore(api: ThreadsApi) {
  const activeThreadId = ref<string | null>(null)
  const currentAgentName = ref<string | null>('demo')
  const toast = { push: vi.fn() }
  const store = createThreadsStore({
    threads: api,
    activeThreadId,
    currentAgentName,
    toast: toast as unknown as Parameters<typeof createThreadsStore>[0]['toast'],
  })
  return { store, activeThreadId, toast }
}

const ONE_MESSAGE: Message[] = [
  { id: 'm-1', role: 'user', content: '你好', ts: '', feedback: null },
]

const CONVERSATION: Conversation = {
  thread_id: 'th_1',
  agent_name: 'demo',
  title: '旧标题',
  created_at: '2026-10-16T01:00:00Z',
  updated_at: '2026-10-16T02:00:00Z',
}

const MSG_1: Message = { id: 'm-1', role: 'user', content: '第一条', ts: '', feedback: null }
const MSG_2: Message = { id: 'm-2', role: 'assistant', content: '第二条', ts: '', feedback: null }
const MSG_3: Message = { id: 'm-3', role: 'user', content: '第三条', ts: '', feedback: null }

describe('ThreadsStore.startNew —— 视图态空对话（不落盘）', () => {
  it('清空当前选中与消息，且**不**调创建接口、不产生任何请求', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)

    calls.detail.mockResolvedValue({
      ...DETAIL_FIXTURE,
      messages: ONE_MESSAGE,
      total: 1,
      running: true,
    })
    await store.select('th_1')
    calls.detail.mockClear()

    store.startNew()
    await Promise.resolve()

    expect(activeThreadId.value).toBeNull()
    expect(store.messages.value).toEqual([])
    expect(store.total.value).toBe(0)
    expect(store.running.value).toBe(false)
    expect(store.pendingInteraction.value).toBeNull()

    // 关键：一个请求都没发（尤其不能创建空会话）
    expect(calls.create).not.toHaveBeenCalled()
    expect(calls.list).not.toHaveBeenCalled()
    expect(calls.detail).not.toHaveBeenCalled()
  })

  it('与 clearActive 同效（同一条实现，不引入第二套清空逻辑）', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)

    calls.detail.mockResolvedValue({
      ...DETAIL_FIXTURE,
      messages: ONE_MESSAGE,
      total: 1,
    })
    await store.select('th_1')

    store.startNew()

    expect(activeThreadId.value).toBeNull()
    expect(store.messages.value).toEqual([])
  })

  it('重复调用幂等：仍是空态、仍不发请求', () => {
    const { api, calls } = makeApi()
    const { store } = makeStore(api)

    store.startNew()
    store.startNew()

    expect(store.messages.value).toEqual([])
    expect(calls.create).not.toHaveBeenCalled()
  })

  it('对照：`create()` 才会落盘（首条消息路径仍可用）', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)

    await store.create()

    expect(calls.create).toHaveBeenCalledWith('demo')
    expect(activeThreadId.value).toBe('th_new')
    expect(calls.list).toHaveBeenCalled()
  })
})

describe('ThreadsStore —— 列表口径（服务端权威，前端不过滤）', () => {
  it('loadList 原样采用服务端数组（只做倒序稳定化，不做消息数过滤）', async () => {
    const serverList = [
      { thread_id: 'b', title: 'B', created_at: '2026-01-02', updated_at: '2026-01-02' },
      { thread_id: 'a', title: 'A', created_at: '2026-01-01', updated_at: '2026-01-03' },
    ]
    const { api } = makeApi({ list: vi.fn(async () => serverList) })
    const { store } = makeStore(api)

    await store.loadList()

    expect(store.list.value.map((item) => item.thread_id)).toEqual(['a', 'b'])
  })

  it('列表失败只落 error，不抛出（侧栏呈现错误态，不影响聊天区）', async () => {
    const { api } = makeApi({
      list: vi.fn(async () => {
        const err = new Error('boom') as Error & { code?: string }
        err.code = 'AGENT_NOT_AVAILABLE'
        throw err
      }),
    })
    const { store } = makeStore(api)

    await expect(store.loadList()).resolves.toBeUndefined()
    expect(store.list.value).toEqual([])
  })
})

describe('ThreadsStore.rename —— 重命名（2026-10-16）', () => {
  async function storeWithList() {
    const { api, calls } = makeApi()
    calls.list.mockResolvedValue([CONVERSATION])
    const made = makeStore(api)
    await made.store.loadList()
    return { ...made, calls }
  }

  it('乐观更新：请求还没回来，列表里已经是新标题（去掉首尾空格）', async () => {
    const { store, calls } = await storeWithList()

    const pending = store.rename('th_1', '  新标题  ')
    expect(store.list.value[0]?.title).toBe('新标题')
    await pending

    expect(calls.rename).toHaveBeenCalledWith('th_1', '新标题')
    expect(store.list.value[0]?.title).toBe('新标题')
  })

  it('失败整体回滚到旧标题并提示（返回 false，调用方据此不动界面）', async () => {
    const { store, calls, toast } = await storeWithList()
    calls.rename.mockRejectedValue(new Error('boom'))

    const ok = await store.rename('th_1', '新标题')

    expect(ok).toBe(false)
    expect(store.list.value[0]?.title).toBe('旧标题')
    expect(toast.push).toHaveBeenCalled()
  })

  it('空标题 / 与原值相同：视为"不改了"，不产生请求', async () => {
    const { store, calls } = await storeWithList()

    expect(await store.rename('th_1', '   ')).toBe(true)
    expect(await store.rename('th_1', '旧标题')).toBe(true)

    expect(calls.rename).not.toHaveBeenCalled()
    expect(store.list.value[0]?.title).toBe('旧标题')
  })
})

describe('ThreadsStore.exportMarkdown —— 导出全文（2026-10-16）', () => {
  it('按分页往前翻并拼成**正序**全文（不是只导出当前窗口）', async () => {
    const { api, calls } = makeApi()
    calls.list.mockResolvedValue([CONVERSATION])
    const { store } = makeStore(api)
    await store.loadList()

    calls.detail
      .mockResolvedValueOnce({ ...DETAIL_FIXTURE, total: 3, messages: [MSG_2, MSG_3] })
      .mockResolvedValueOnce({ ...DETAIL_FIXTURE, total: 3, messages: [MSG_1] })

    const markdown = await store.exportMarkdown('th_1')

    expect(markdown).toContain('# 旧标题')
    expect(markdown?.indexOf('第一条')).toBeLessThan(markdown?.indexOf('第三条') ?? -1)
    expect(calls.detail).toHaveBeenCalledTimes(2)
    // 页长取后端上限，几千条的会话才不至于退化成几十次往返
    expect(calls.detail).toHaveBeenNthCalledWith(1, 'th_1', { limit: 200, offset: 0 })
    expect(calls.detail).toHaveBeenNthCalledWith(2, 'th_1', { limit: 200, offset: 2 })
  })

  it('拉取失败：返回 null 并提示（不产生空文件）', async () => {
    const { api, calls } = makeApi()
    calls.list.mockResolvedValue([CONVERSATION])
    const { store, toast } = makeStore(api)
    await store.loadList()
    calls.detail.mockRejectedValue(new Error('boom'))

    await expect(store.exportMarkdown('th_1')).resolves.toBeNull()
    expect(toast.push).toHaveBeenCalled()
  })

  it('列表里没有这个会话：直接返回 null，不发请求', async () => {
    const { api, calls } = makeApi()
    const { store } = makeStore(api)

    await expect(store.exportMarkdown('th_unknown')).resolves.toBeNull()
    expect(calls.detail).not.toHaveBeenCalled()
  })
})

/**
 * 032：迟到的响应不得覆盖当前视图。
 *
 * 触发场景真实存在：A 会话 `done` 触发的 refresh 与用户点选 B 并发，
 * 若 A 的响应后到，消息列表会变成 A 的内容而侧栏高亮的是 B。
 */
describe('会话归属守卫（032）', () => {
  it('refresh 期间切走：迟到的响应被丢弃', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_a'

    let release: ((v: ThreadDetail) => void) | undefined
    calls.detail.mockImplementationOnce(
      () =>
        new Promise<ThreadDetail>((resolve) => {
          release = resolve
        }),
    )

    const pending = store.refresh()
    activeThreadId.value = 'th_b'
    release?.({ ...DETAIL_FIXTURE, thread_id: 'th_a', messages: ONE_MESSAGE, total: 1 })
    await pending

    expect(store.messages.value).toEqual([])
  })

  it('loadMore 期间切走：迟到的旧消息不追加到新会话', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_1'
    calls.detail.mockResolvedValueOnce({ ...DETAIL_FIXTURE, messages: ONE_MESSAGE, total: 100 })
    await store.refresh()
    expect(store.messages.value).toHaveLength(1)

    let release: ((v: ThreadDetail) => void) | undefined
    calls.detail.mockImplementationOnce(
      () =>
        new Promise<ThreadDetail>((resolve) => {
          release = resolve
        }),
    )
    const pending = store.loadMore()
    activeThreadId.value = 'th_2'
    release?.({ ...DETAIL_FIXTURE, messages: [], total: 200 })
    await pending

    expect(store.messages.value).toHaveLength(1)
  })
})

/**
 * 033：两处 `onSend` 同时进来时都会看到 activeThreadId 为空。
 * 若各发一次 create，服务端就会留下第二条空会话——故必须共享同一个请求。
 */
describe('useThreads.create —— 并发只建一条会话（033）', () => {
  it('并发两次 create：只发一次请求，两个调用都等到同一个结果', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const createSpy = vi.fn(async () => {
      await gate
      return { thread_id: 'th_new', created_at: '', title: null }
    })
    const { api } = makeApi({ create: createSpy })
    const { store, activeThreadId } = makeStore(api)

    const first = store.create()
    const second = store.create()
    release?.()
    await Promise.all([first, second])

    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(activeThreadId.value).toBe('th_new')
  })

  it('上一次结束后守卫自动解除：再次创建仍发请求', async () => {
    const { api, calls } = makeApi()
    const { store } = makeStore(api)

    await store.create()
    await store.create()

    expect(calls.create).toHaveBeenCalledTimes(2)
  })
})

describe('useThreads.appendTurn —— 033 本地补齐', () => {
  const USER: Message = {
    id: 'm_u1',
    role: 'user',
    content: '你好',
    ts: '2026-01-01T00:00:00.000Z',
    feedback: null,
  }
  const ASSISTANT: Message = {
    id: 'm_a1',
    role: 'assistant',
    content: '回答',
    ts: '2026-01-01T00:00:00.000Z',
    status: 'completed',
    feedback: null,
  }

  it('追加一对，total 同增', () => {
    const { api } = makeApi()
    const { store } = makeStore(api)

    store.appendTurn(USER, ASSISTANT)

    expect(store.messages.value.map((message) => message.id)).toEqual(['m_u1', 'm_a1'])
    expect(store.total.value).toBe(2)
  })

  it('校准用同一批 id 再写一次：条数与 total 都不变', () => {
    const { api } = makeApi()
    const { store } = makeStore(api)

    store.appendTurn(USER, ASSISTANT)
    store.appendTurn(USER, ASSISTANT)

    expect(store.messages.value).toHaveLength(2)
    expect(store.total.value).toBe(2)
  })

  it('只缺助手那条时，只补缺的那条', () => {
    const { api } = makeApi()
    const { store } = makeStore(api)

    store.appendTurn(USER, ASSISTANT)
    store.appendTurn(USER, { ...ASSISTANT, id: 'm_a2' })

    expect(store.messages.value.map((message) => message.id)).toEqual(['m_u1', 'm_a1', 'm_a2'])
    expect(store.total.value).toBe(3)
  })
})

/**
 * `loading` 表示「会话列表在加载」。切会话只拉详情，若也置它，
 * 侧栏（唯一消费者）会把整块列表换成加载占位 —— 表现为点一下闪一下。
 */
describe('useThreads.loading —— 只跟列表加载走', () => {
  it('refresh 等详情期间不置 loading', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_1'
    let release: ((value: ThreadDetail) => void) | undefined
    calls.detail.mockImplementationOnce(
      () =>
        new Promise<ThreadDetail>((resolve) => {
          release = resolve
        }),
    )

    const pending = store.refresh()
    await Promise.resolve()
    expect(store.loading.value).toBe(false)

    release?.(DETAIL_FIXTURE)
    await pending
    expect(store.loading.value).toBe(false)
  })

  it('loadList 仍按列表加载态工作', async () => {
    const { api, calls } = makeApi()
    const { store } = makeStore(api)
    let release: ((value: Conversation[]) => void) | undefined
    calls.list.mockImplementationOnce(
      () =>
        new Promise<Conversation[]>((resolve) => {
          release = resolve
        }),
    )

    const pending = store.loadList()
    expect(store.loading.value).toBe(true)

    release?.([])
    await pending
    expect(store.loading.value).toBe(false)
  })
})

describe('034 applySnapshot —— 静默写入轮询快照', () => {
  const OLD: Message = { id: 'm-1', role: 'user', content: '更早的消息', ts: '', feedback: null }
  const MID: Message = { id: 'm-2', role: 'user', content: '本轮提问', ts: '', feedback: null }
  const NEW: Message = { id: 'm-3', role: 'assistant', content: '本轮回答', ts: '', feedback: null }

  it('merge 按 id 合并：已 loadMore 展开的更早历史保留在最前，不被折叠回尾部一页', () => {
    const { api } = makeApi()
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_1'
    ;(store.messages as unknown as { value: Message[] }).value = [OLD, MID]

    store.applySnapshot(
      { ...DETAIL_FIXTURE, total: 3, running: false, messages: [MID, NEW] },
      { merge: true },
    )

    expect(store.messages.value.map((m) => m.id)).toEqual(['m-1', 'm-2', 'm-3'])
    expect(store.total.value).toBe(3)
    expect(store.running.value).toBe(false)
  })

  it('静默：不写 error（轮询失败不该每 3s 闪一次错误）', async () => {
    const { api, calls } = makeApi()
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_1'
    calls.detail.mockRejectedValueOnce(new Error('network'))
    await store.refresh()
    const before = store.error.value
    expect(before).not.toBeNull()

    store.applySnapshot({ ...DETAIL_FIXTURE, total: 1, messages: [MID] })

    expect(store.error.value).toBe(before)
  })

  it('迟到快照不覆盖已切走的会话', () => {
    const { api } = makeApi()
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_1'
    store.applySnapshot({ ...DETAIL_FIXTURE, total: 1, messages: [MID] })
    expect(store.messages.value).toHaveLength(1)

    activeThreadId.value = 'th_2'
    store.applySnapshot({ ...DETAIL_FIXTURE, total: 5, messages: [OLD, MID, NEW] })

    expect(store.messages.value.map((m) => m.id)).toEqual(['m-2'])
    expect(store.total.value).toBe(1)
  })
})

describe('ThreadsStore.cancelUnfinishedTurn —— 034 v1.4 取消未完成轮次', () => {
  it('成功：调一次 cancel-turn，并以权威详情收敛（末条变 assistant）', async () => {
    const cancelTurn = vi.fn(async () => ({ cancelled: true, message_id: 'm_c' }))
    const cancelled: Message = {
      id: 'm_c',
      role: 'assistant',
      content: '本轮已取消，未生成回复。',
      ts: '',
      feedback: null,
      status: 'failed',
      error: { code: 'CANCELLED_BY_USER', message: '本轮已由用户取消' },
    }
    const { api, calls } = makeApi({ cancelTurn })
    const { store, activeThreadId } = makeStore(api)
    activeThreadId.value = 'th_1'
    calls.detail.mockResolvedValue({ ...DETAIL_FIXTURE, total: 2, messages: [ONE_MESSAGE[0]!, cancelled] })

    const ok = await store.cancelUnfinishedTurn()

    expect(ok).toBe(true)
    expect(cancelTurn).toHaveBeenCalledWith('th_1')
    // 收敛以服务端为准：本地不猜收口行的 id / 时间
    expect(store.messages.value.map((m) => m.id)).toEqual(['m-1', 'm_c'])
  })

  it('失败：提示错误、返回 false，且不刷新（界面不能假装已取消）', async () => {
    const cancelTurn = vi.fn(async () => {
      throw Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' })
    })
    const { api, calls } = makeApi({ cancelTurn })
    const { store, activeThreadId, toast } = makeStore(api)
    activeThreadId.value = 'th_1'

    const ok = await store.cancelUnfinishedTurn()

    expect(ok).toBe(false)
    expect(toast.push).toHaveBeenCalledWith('error', expect.any(String))
    expect(calls.detail).not.toHaveBeenCalled()
  })

  it('没有选中会话：直接返回 false，不发任何请求', async () => {
    const cancelTurn = vi.fn(async () => ({ cancelled: true, message_id: 'm_c' }))
    const { api, calls } = makeApi({ cancelTurn })
    const { store } = makeStore(api)

    expect(await store.cancelUnfinishedTurn()).toBe(false)
    expect(cancelTurn).not.toHaveBeenCalled()
    expect(calls.detail).not.toHaveBeenCalled()
  })
})
