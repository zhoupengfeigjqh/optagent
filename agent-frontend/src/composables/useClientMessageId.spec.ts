import { afterEach, describe, expect, it, vi } from 'vitest'

import { createClientMessageId } from './useClientMessageId'

/** 与服务端 `messageBodySchema` 的 pattern 同源 */
const PATTERN = /^[A-Za-z0-9_-]{8,64}$/

describe('useClientMessageId（033）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('生成值满足服务端格式约束', () => {
    const id = createClientMessageId().next()

    expect(id).toMatch(PATTERN)
    expect(id.startsWith('c_')).toBe(true)
  })

  it('两次生成互不相同（每条独立意图都有新键）', () => {
    const gen = createClientMessageId()

    expect(gen.next()).not.toBe(gen.next())
  })

  it('没有 crypto.randomUUID 时退回时间戳 + 随机串，格式仍合法', () => {
    vi.stubGlobal('crypto', {})

    expect(createClientMessageId().next()).toMatch(PATTERN)
  })
})
