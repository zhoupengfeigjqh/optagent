import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { RUN_PHASE, type RunPhase } from '../constants/events'
import { useChatHeartbeat } from './useChatHeartbeat'

describe('useChatHeartbeat · 静默判定', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(phase: RunPhase = RUN_PHASE.STREAMING, suspended = false): {
    heartbeat: ReturnType<typeof useChatHeartbeat>
  } {
    return {
      heartbeat: useChatHeartbeat({ phase: ref(phase), suspended: () => suspended }),
    }
  }

  it('超过静默阈值仍无事件 → stalled=true', () => {
    const { heartbeat } = setup()
    heartbeat.start()
    heartbeat.markEvent()

    vi.advanceTimersByTime(2600)

    expect(heartbeat.stalled.value).toBe(true)
  })

  it('事件到达即复位（markEvent）', () => {
    const { heartbeat } = setup()
    heartbeat.start()
    heartbeat.markEvent()
    vi.advanceTimersByTime(2600)
    expect(heartbeat.stalled.value).toBe(true)

    heartbeat.markEvent()
    expect(heartbeat.stalled.value).toBe(false)
  })

  it('非 STREAMING 相位不动 stalled', () => {
    const { heartbeat } = setup(RUN_PHASE.COMPLETED)
    heartbeat.start()
    heartbeat.markEvent()

    vi.advanceTimersByTime(5000)

    expect(heartbeat.stalled.value).toBe(false)
  })

  it('弹窗挂起（suspended）时不判 stalled', () => {
    const { heartbeat } = setup(RUN_PHASE.STREAMING, true)
    heartbeat.start()
    heartbeat.markEvent()

    vi.advanceTimersByTime(5000)

    expect(heartbeat.stalled.value).toBe(false)
  })

  it('stop 清定时器并复位 stalled', () => {
    const { heartbeat } = setup()
    heartbeat.start()
    heartbeat.markEvent()
    vi.advanceTimersByTime(2600)
    expect(heartbeat.stalled.value).toBe(true)

    heartbeat.stop()
    expect(heartbeat.stalled.value).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(heartbeat.stalled.value).toBe(false)
  })

  it('重复 start 只留一个定时器（不叠加判定）', () => {
    const { heartbeat } = setup()
    heartbeat.start()
    heartbeat.start()
    heartbeat.markEvent()

    vi.advanceTimersByTime(2600)

    expect(heartbeat.stalled.value).toBe(true)
    heartbeat.stop()
  })
})
