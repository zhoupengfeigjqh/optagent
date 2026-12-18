import type { ChunkRule, KbChunkMode, KbFileStatus, KbSearchMode } from '../api/knowledge-types'
import { toErrorInfo, toUserMessage } from './error-message'

export const CHUNK_MODE_OPTIONS: ReadonlyArray<{ id: KbChunkMode; label: string; hint: string }> = [
  { id: 'token', label: '定量切片', hint: '按 token 数量切分，可配重叠窗口' },
  { id: 'paragraph', label: '段落切片', hint: '按自然段落 / 换行切分' },
  { id: 'custom', label: '自定义切片', hint: '按指定分隔符切分' },
]

export const SEARCH_MODE_OPTIONS: ReadonlyArray<{ id: KbSearchMode; label: string; hint: string }> = [
  { id: 'keyword', label: '关键词检索', hint: 'BM25 词法匹配' },
  { id: 'vector', label: '向量检索', hint: '摘要优先、切片兜底' },
  { id: 'hybrid', label: '混合检索', hint: '两路召回 + RRF 融合（默认）' },
]

export function chunkModeLabel(mode: KbChunkMode): string {
  return CHUNK_MODE_OPTIONS.find((item) => item.id === mode)?.label ?? mode
}

export function searchModeLabel(mode: KbSearchMode): string {
  return SEARCH_MODE_OPTIONS.find((item) => item.id === mode)?.label ?? mode
}

/** 一行文案描述切片规则（卡片 / 详情用） */
export function describeRule(rule: ChunkRule): string {
  if (rule.mode === 'token') {
    return `定量切片 · ${rule.max_tokens} token / 重叠 ${rule.overlap}`
  }
  if (rule.mode === 'paragraph') return '段落切片 · 按段落/换行'
  return `自定义切片 · 分隔符 ${JSON.stringify(rule.separator)}`
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '—'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(2)} MB`
}

/** ISO 时间 → 本地可读（YYYY-MM-DD HH:mm） */
export function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 是否处于「排队/处理中」——用于决定前端是否继续轮询 */
export function isBusyStatus(status: KbFileStatus): boolean {
  return status === 'queued' || status === 'processing'
}

/** 上传输入框的 accept（与后端 fileKindOf 支持范围一致） */
export const ACCEPT_EXTENSIONS =
  '.txt,.md,.csv,.tsv,.json,.log,.html,.htm,.docx,.xlsx,.pptx,.pdf,.png,.jpg,.jpeg,.gif,.bmp,.webp,.tif,.tiff,.doc,.xls,.ppt'

/** 请求异常 → 可读文案：后端 message 优先（更具体），没有再用错误码映射 */
export function readableError(error: unknown): string {
  const info = toErrorInfo(error)
  return info.message !== '' ? info.message : toUserMessage(info)
}
