/**
 * 工具确认（HITL）的 wire 类型。
 *
 * 2026-12-01 从 `api/types.ts` 迁出：该文件已超宪章 500 行上限，
 * 而澄清类型 MUST NOT 再塞进去（澄清只声明展示所需的字段）。
 *
 * `api/types.ts` 以 `export type` 重导出本文件，既有导入方零改动。
 */
export interface InteractionRequestData {
  interaction_id: string
  call_id: string
  tool_name: string
  tool_label?: string
  tool_description?: string
  title: string
  schema: Record<string, unknown>
  proposed_args: Record<string, unknown>
  required: string[]
  timeout_seconds: number
  rules_field?: string
}

export interface InteractionSnapshot extends InteractionRequestData {
  remaining_seconds: number
}

export interface InteractionSubmitRequest {
  interaction_id: string
  action: 'submit' | 'reject'
  args?: Record<string, unknown>
}

/** `POST /api/threads/{id}/interaction` 响应（202；重复提交幂等返回首次结果）。 */
export interface InteractionSubmitResponse {
  accepted: boolean
  result: 'settled' | 'already-resolved'
}