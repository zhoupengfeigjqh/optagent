import { describe, expect, it } from 'vitest'

import { RUN_PHASE } from '../constants/events'
import { blockedByRunningTurn } from './can-start-turn'

describe('034 blockedByRunningTurn —— 同一会话不并发起第二轮', () => {
  it('服务端在跑且本端空闲 → 拦下', () => {
    expect(blockedByRunningTurn(true, RUN_PHASE.IDLE)).toBe(true)
  })

  it('服务端在跑且本端也在流式中 → 不拦（这是同一轮，Esc 走 stop）', () => {
    expect(blockedByRunningTurn(true, RUN_PHASE.STREAMING)).toBe(false)
  })

  it('服务端没在跑 → 一律放行', () => {
    expect(blockedByRunningTurn(false, RUN_PHASE.IDLE)).toBe(false)
    expect(blockedByRunningTurn(false, RUN_PHASE.FAILED)).toBe(false)
    expect(blockedByRunningTurn(false, RUN_PHASE.PREPARING)).toBe(false)
  })
})
