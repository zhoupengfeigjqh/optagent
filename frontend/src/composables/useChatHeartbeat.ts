import { ref, type Ref } from 'vue'

import { RUN_PHASE, type RunPhase } from '../constants/events'

export interface ChatHeartbeatDeps {
  phase: Ref<RunPhase>
  /** 任一类弹窗挂起时不算 stalled：用户在思考，不是系统卡住 */
  suspended: () => boolean
  now?: () => number
}

const SILENT_AFTER_MS = 2500
const HEARTBEAT_TICK_MS = 500

/**
 * 静默心跳（031 抽出）：`SILENT_AFTER_MS` 内无事件即 `stalled=true`，供组件提示"还在跑"。
 *
 * 与本轮流式状态机分开：它是一个独立定时器，唯一的输入是"最近一次事件时刻"与"是否挂起"。
 */
export function useChatHeartbeat(deps: ChatHeartbeatDeps) {
  const now = deps.now ?? ((): number => Date.now())
  const lastEventAt = ref(0)
  const stalled = ref(false)
  let timer: ReturnType<typeof setInterval> | null = null

  function markEvent(): void {
    lastEventAt.value = now()
    stalled.value = false
  }

  function stop(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    stalled.value = false
  }

  function start(): void {
    stop()
    timer = setInterval(() => {
      if (deps.phase.value !== RUN_PHASE.STREAMING || deps.suspended()) {
        stalled.value = false
        return
      }
      stalled.value = now() - lastEventAt.value >= SILENT_AFTER_MS
    }, HEARTBEAT_TICK_MS)
  }

  return { stalled, markEvent, start, stop }
}
