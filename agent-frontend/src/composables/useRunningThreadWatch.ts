import { computed, getCurrentScope, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'

import type { Message, ThreadDetail } from '../api/types'
import type { ToastStore } from './useToast'

export interface RunningThreadWatchDeps {
  activeThreadId: Ref<string | null>
  running: Readonly<Ref<boolean>>
  messages: Readonly<Ref<Message[]>>
  /** 纯取数：只发请求，不写 store、不碰 error */
  detail(threadId: string, opts?: { limit?: number }): Promise<ThreadDetail>
  /** 由 `useThreads` 注入：静默写入详情（不写 error） */
  applySnapshot(detail: ThreadDetail, opts?: { merge?: boolean }): void
  pageSize: number
  loadList(): Promise<void>
  /** 停止服务端仍在跑的轮次（刷新后本端未接流时的唯一入口） */
  stopRun(threadId: string): Promise<void>
  /**
   * 本端是否有轮次正在跑（`PREPARING` / `STREAMING`）。
   *
   * 缺了它就会误判：由前端发起的新一轮里，`running` 不会被置真、新 user 行也要等收尾才回到
   * 客户端，于是历史尾部一直停在上一轮那条 user 行上，提示条会挂满整段生成期。
   */
  busy?: () => boolean
  toast?: ToastStore
  intervalMs?: number
  maxMs?: number
  now?: () => number
}

export interface RunningThreadWatch {
  watching: Readonly<Ref<boolean>>
  timedOut: Readonly<Ref<boolean>>
  /** 未完成轮次：最后一条是 user 且当前无活跃轮次（由已落盘数据派生） */
  unfinished: ComputedRef<Message | null>
  stop(): void
  stopRun(): Promise<void>
}

const DEFAULT_INTERVAL_MS = 3_000
const DEFAULT_MAX_MS = 10 * 60_000

/**
 * 034：刷新后重新接入服务端仍在跑的轮次（L1：状态可查 + 有界轮询）。
 *
 * 只负责节奏与调度：读由注入的 `detail` 完成，写由注入的 `applySnapshot` 完成，
 * 因此本模块不依赖 `useThreads`，可独立单测；轮询失败也绝不写 `threads.error`。
 */
export function useRunningThreadWatch(deps: RunningThreadWatchDeps): RunningThreadWatch {
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS
  const maxMs = deps.maxMs ?? DEFAULT_MAX_MS
  const now = deps.now ?? ((): number => Date.now())

  const watching = ref(false)
  const timedOut = ref(false)

  let timer: ReturnType<typeof setTimeout> | null = null
  let startedAt = 0
  let active = false
  let watchedId: string | null = null

  const unfinished = computed<Message | null>(() => {
    // 本端在跑 = 尾部那条 user 行正被这一轮消费，不是「无人回答」
    if (deps.running.value || deps.busy?.() === true) return null
    const last = deps.messages.value.at(-1)
    return last !== undefined && last.role === 'user' ? last : null
  })

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function stop(): void {
    active = false
    clearTimer()
    watching.value = false
  }

  function schedule(): void {
    clearTimer()
    timer = setTimeout(() => {
      void tick()
    }, intervalMs)
  }

  async function fetchDetail(threadId: string): Promise<ThreadDetail | null> {
    const limit = Math.max(deps.pageSize, deps.messages.value.length)
    try {
      return await deps.detail(threadId, { limit })
    } catch {
      // 单次失败静默重试一次：瞬时网络抖动不该打断恢复
      try {
        return await deps.detail(threadId, { limit })
      } catch {
        return null
      }
    }
  }

  async function tick(): Promise<void> {
    if (!active) return
    const threadId = deps.activeThreadId.value
    if (threadId === null) {
      stop()
      return
    }
    // 隐藏标签的定时器会被浏览器节流到分钟级：暂停排程，等 `visible` 立即补一次
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (now() - startedAt >= maxMs) {
      timedOut.value = true
      stop()
      return
    }

    const detail = await fetchDetail(threadId)
    if (!active) return
    if (detail === null) {
      stop()
      deps.toast?.push('info', '暂时无法获取本轮状态，请手动刷新')
      return
    }

    deps.applySnapshot(detail, { merge: true })
    if (!detail.running) {
      await deps.loadList()
      stop()
      return
    }
    schedule()
  }

  function start(threadId: string): void {
    if (active && watchedId === threadId) return
    stop()
    watchedId = threadId
    active = true
    watching.value = true
    timedOut.value = false
    startedAt = now()
    void tick()
  }

  function onVisibilityChange(): void {
    if (!active) return
    if (document.visibilityState === 'hidden') {
      clearTimer()
      return
    }
    void tick()
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  watch(
    [deps.activeThreadId, deps.running] as const,
    ([threadId, isRunning]) => {
      if (threadId === null || !isRunning) {
        watchedId = null
        stop()
        return
      }
      start(threadId)
    },
    { immediate: true },
  )

  async function stopRun(): Promise<void> {
    const threadId = deps.activeThreadId.value
    if (threadId === null) return
    try {
      await deps.stopRun(threadId)
    } catch {
      deps.toast?.push('error', '停止请求未送达，远端状态未知')
    }
  }

  if (getCurrentScope() !== undefined) {
    onScopeDispose(() => {
      stop()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    })
  }

  return { watching, timedOut, unfinished, stop, stopRun }
}
