import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type Ref } from 'vue'

import type { Message, ThreadDetail } from '../api/types'
import { useRunningThreadWatch, type RunningThreadWatchDeps } from './useRunningThreadWatch'

const PAGE = 20

function detailOf(threadId: string, overrides: Partial<ThreadDetail> = {}): ThreadDetail {
  return {
    thread_id: threadId,
    agent_name: 'demo',
    title: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:01.000Z',
    total: 0,
    messages: [],
    running: true,
    pending_interaction: null,
    pending_clarification: null,
    ...overrides,
  }
}

const USER_MESSAGE: Message = { id: 'm_user', role: 'user', content: '你好' } as Message
const ASSISTANT_MESSAGE: Message = { id: 'm_a', role: 'assistant', content: '回答' } as Message

interface Harness {
  deps: RunningThreadWatchDeps
  clock: { value: number }
  /** 可写句柄：`deps` 上的是只读视图，测试推进状态要用这几个 */
  running: Ref<boolean>
  activeThreadId: Ref<string | null>
  messages: Ref<Message[]>
}

function harness(overrides: Partial<RunningThreadWatchDeps> = {}): Harness {
  const activeThreadId = ref<string | null>('t1')
  const running = ref(true)
  const messages = ref<Message[]>([])
  const clock = { value: 0 }
  const deps: RunningThreadWatchDeps = {
    activeThreadId,
    running,
    messages,
    detail: vi.fn(async (threadId: string) => detailOf(threadId)),
    applySnapshot: vi.fn(),
    pageSize: PAGE,
    loadList: vi.fn(async () => undefined),
    stopRun: vi.fn(async () => undefined),
    toast: { push: vi.fn() } as unknown as RunningThreadWatchDeps['toast'],
    intervalMs: 1_000,
    maxMs: 10_000,
    now: () => clock.value,
    ...overrides,
  }
  return { deps, clock, running, activeThreadId, messages }
}

/** 在独立 scope 里跑 composable，便于逐个用例回收 watcher / 定时器 */
function runWatch(deps: RunningThreadWatchDeps) {
  const scope = effectScope()
  const watch = scope.run(() => useRunningThreadWatch(deps))
  if (watch === undefined) throw new Error('composable 未返回')
  return { scope, watch }
}

const flush = async (): Promise<void> => {
  await nextTick()
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useRunningThreadWatch —— 启停与轮询', () => {
  it('running=true 时立即进入观察并 tick 一次；running 变 false 即停', async () => {
    const { deps, running } = harness()
    const { scope, watch } = runWatch(deps)
    await flush()

    expect(watch.watching.value).toBe(true)
    expect(deps.detail).toHaveBeenCalledTimes(1)
    expect(deps.applySnapshot).toHaveBeenCalledTimes(1)

    running.value = false
    await flush()
    expect(watch.watching.value).toBe(false)

    scope.stop()
  })

  it('tick 带上已加载条数（不小于页大小），避免折叠 loadMore 展开的历史', async () => {
    const { deps, messages } = harness()
    messages.value = new Array(45).fill(ASSISTANT_MESSAGE)
    const { scope } = runWatch(deps)
    await flush()

    expect(deps.detail).toHaveBeenCalledWith('t1', { limit: 45 })
    scope.stop()
  })

  it('running 收敛为 false：拉一次列表并停止，不再排下一次', async () => {
    const { deps } = harness()
    ;(deps.detail as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
      detailOf('t1', { running: false }),
    )
    const { scope, watch } = runWatch(deps)
    await flush()

    expect(deps.loadList).toHaveBeenCalledTimes(1)
    expect(watch.watching.value).toBe(false)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(deps.detail).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('切到另一条进行中的会话：重启轮询并清零计时', async () => {
    const { deps, clock, activeThreadId } = harness()
    const { scope, watch } = runWatch(deps)
    await flush()
    clock.value = 4_000

    activeThreadId.value = 't2'
    await flush()

    expect(watch.watching.value).toBe(true)
    expect(deps.detail).toHaveBeenLastCalledWith('t2', { limit: PAGE })

    scope.stop()
  })

  it('达到时长上限：停止请求并置 timedOut', async () => {
    const { deps, clock } = harness()
    const { scope, watch } = runWatch(deps)
    await flush()

    clock.value = 11_000
    await vi.advanceTimersByTimeAsync(1_000)
    await flush()

    expect(watch.timedOut.value).toBe(true)
    expect(watch.watching.value).toBe(false)
    scope.stop()
  })
})

describe('useRunningThreadWatch —— 失败与可见性', () => {
  it('单次失败静默重试一次；连续失败则停止并提示，不写 store', async () => {
    const { deps } = harness()
    const detail = deps.detail as unknown as ReturnType<typeof vi.fn>
    detail.mockRejectedValue(new Error('network'))
    const { scope, watch } = runWatch(deps)
    await flush()

    expect(detail).toHaveBeenCalledTimes(2)
    expect(deps.applySnapshot).not.toHaveBeenCalled()
    expect(watch.watching.value).toBe(false)
    expect(deps.toast?.push).toHaveBeenCalled()

    scope.stop()
  })

  it('隐藏标签暂停排程；visible 时立即补一次', async () => {
    const { deps } = harness()
    const { scope } = runWatch(deps)
    await flush()
    expect(deps.detail).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await vi.advanceTimersByTimeAsync(1_000)
    await flush()
    const callsWhileHidden = (deps.detail as unknown as ReturnType<typeof vi.fn>).mock.calls.length

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect((deps.detail as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      callsWhileHidden + 1,
    )
    scope.stop()
  })
})

describe('useRunningThreadWatch —— stopRun 与 unfinished（US4/US5）', () => {
  it('stopRun 调到注入的停止入口；失败提示「远端状态未知」且不打断观察', async () => {
    const { deps } = harness()
    const stopRun = deps.stopRun as unknown as ReturnType<typeof vi.fn>
    stopRun.mockRejectedValue(new Error('offline'))
    const { scope, watch } = runWatch(deps)
    await flush()

    await watch.stopRun()

    expect(stopRun).toHaveBeenCalledWith('t1')
    expect(deps.toast?.push).toHaveBeenCalledWith('error', expect.stringContaining('远端状态未知'))
    expect(watch.watching.value).toBe(true)
    scope.stop()
  })

  it('unfinished：本端在跑（busy）时不算未完成，跑完再命中', async () => {
    const busy = ref(false)
    const { deps, running, messages } = harness({ busy: () => busy.value })
    running.value = false
    messages.value = [USER_MESSAGE]
    const { scope, watch } = runWatch(deps)
    await flush()

    expect(watch.unfinished.value?.id).toBe('m_user')

    // 点了重试：新一轮在跑，尾部那条 user 行正被消费，提示条必须立刻消失
    busy.value = true
    expect(watch.unfinished.value).toBeNull()

    // 新一轮失败/中断后仍是「未生成回复」，提示条要能重新出现
    busy.value = false
    expect(watch.unfinished.value?.id).toBe('m_user')
    scope.stop()
  })

  it('unfinished：最后一条是 user 且无活跃轮次 → 命中；有 assistant 或 running → 不命中', async () => {
    const { deps, running, messages } = harness()
    running.value = false
    messages.value = [ASSISTANT_MESSAGE, USER_MESSAGE]
    const { scope, watch } = runWatch(deps)
    await flush()

    expect(watch.unfinished.value?.id).toBe('m_user')

    messages.value = [USER_MESSAGE, ASSISTANT_MESSAGE]
    expect(watch.unfinished.value).toBeNull()

    messages.value = [USER_MESSAGE]
    running.value = true
    expect(watch.unfinished.value).toBeNull()
    scope.stop()
  })
})
