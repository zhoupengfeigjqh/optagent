/**
 * 意图澄清的提交客户端（2026-12-01）。
 *
 * 与 `api/threads.ts` 的既有方法**并列**，不复用：澄清是独立端点、
 * 独立错误码，混进线程 API 会让两套语义共用一条路径。
 */
import type { HttpClient } from './http'
import type {
  ClarificationSubmitRequest,
  ClarificationSubmitResponse,
} from './clarification-types'

export interface ClarificationApi {
  submitClarification(
    threadId: string,
    body: ClarificationSubmitRequest,
  ): Promise<ClarificationSubmitResponse>
}

/**
 * 保留弹窗的错误码（与既有 interaction 的处置口径一致）：
 * 用户可改正后重提，不得清空已选。
 */
export const CLARIFICATION_KEEP_OPEN_CODES: ReadonlySet<string> = new Set<string>([
  'CLARIFICATION_INVALID',
])

export function createClarificationApi(client: HttpClient): ClarificationApi {
  const base = (threadId: string): string => `/api/threads/${encodeURIComponent(threadId)}`

  return {
    submitClarification: (threadId, body) =>
      client.post<ClarificationSubmitResponse>(`${base(threadId)}/clarification`, body),
  }
}