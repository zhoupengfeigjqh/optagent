/**
 * 意图澄清的 wire 类型（2026-12-01）。
 *
 * snake_case 逐字段手写：仓库无自动 camelize/snakeize 工具。
 *
 * `ClarificationOption` **只声明 id + label**：展示只用中文标题，
 * 其余候选元信息（英文标识名 / 类别 / 所属对象 / 所属本体 / 得分）
 * 后端仍下发，但前端**不声明、不渲染**（FR-018 / SC-010 / SC-012）。
 */
export interface ClarificationOption {
  id: string
  label: string
}

/** SSE 事件 `intent_clarification_request` 的负载 */
export interface IntentClarificationRequestData {
  clarification_id: string
  title: string
  options: ClarificationOption[]
  min_select: number
  allow_skip: boolean
  timeout_seconds: number
}

/** `GET /api/threads/{id}` 的 `pending_clarification` 快照 */
export interface IntentClarificationSnapshot extends IntentClarificationRequestData {
  remaining_seconds: number
}

/** `POST /api/threads/{id}/clarification` 请求体 */
export interface ClarificationSubmitRequest {
  clarification_id: string
  action: 'submit' | 'reject'
  selected?: string[]
}

/** 澄清提交响应（202；重复提交幂等返回首次结果） */
export interface ClarificationSubmitResponse {
  accepted: boolean
  result: 'settled' | 'already-resolved'
}