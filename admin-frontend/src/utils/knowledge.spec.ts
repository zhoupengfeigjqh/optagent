import { describe, expect, it } from 'vitest'
import type { ChunkRule, KbSearchMode } from '../api/knowledge-types'
import {
  ACCEPT_EXTENSIONS,
  CHUNK_MODE_OPTIONS,
  SEARCH_MODE_OPTIONS,
  describeRule,
  formatBytes,
  formatTime,
  isBusyStatus,
  readableError,
  searchModeLabel,
} from './knowledge'

describe('knowledge utils —— 选项与标签', () => {
  it('模式选项覆盖全部枚举，未知值回退原值', () => {
    expect(CHUNK_MODE_OPTIONS.map((item) => item.id)).toEqual(['token', 'paragraph', 'custom'])
    expect(SEARCH_MODE_OPTIONS.map((item) => item.id)).toEqual(['keyword', 'vector', 'hybrid'])
    expect(searchModeLabel('hybrid')).toContain('混合')
    expect(searchModeLabel('unknown' as KbSearchMode)).toBe('unknown')
    expect(ACCEPT_EXTENSIONS).toContain('.docx')
  })

  it('describeRule 按模式输出不同文案', () => {
    expect(describeRule({ mode: 'token', max_tokens: 300, overlap: 50 } as ChunkRule)).toContain(
      '300 token',
    )
    expect(describeRule({ mode: 'paragraph' } as ChunkRule)).toContain('段落切片')
    expect(describeRule({ mode: 'custom', separator: '||' } as ChunkRule)).toContain('"||"')
  })
})

describe('knowledge utils —— 格式化与状态', () => {
  it('formatBytes 覆盖非法/负值与 B/KB/MB 边界', () => {
    expect(formatBytes(Number.NaN)).toBe('—')
    expect(formatBytes(-1)).toBe('—')
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.00 MB')
  })

  it('formatTime 空值/非法值回退，合法值输出本地年月时分', () => {
    expect(formatTime(null)).toBe('—')
    expect(formatTime('not-a-date')).toBe('not-a-date')
    expect(formatTime('2026-12-19T02:03:00.000Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('isBusyStatus 仅排队/处理中为 true', () => {
    expect(isBusyStatus('queued')).toBe(true)
    expect(isBusyStatus('processing')).toBe(true)
    expect(isBusyStatus('uploaded')).toBe(false)
    expect(isBusyStatus('ready')).toBe(false)
    expect(isBusyStatus('failed')).toBe(false)
  })

  it('readableError 后端 message 优先，否则回落错误码文案', () => {
    expect(readableError({ code: 'X', message: '具体原因' })).toBe('具体原因')
    expect(readableError({ code: 'ADM_KB_NOT_FOUND' })).toBeTruthy()
    expect(readableError(new Error('异常'))).toBeTruthy()
  })
})
