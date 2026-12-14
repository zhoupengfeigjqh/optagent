
export const SSE_EVENT = {
  THINKING: 'thinking',
  CONTENT: 'content',
  TOOL_CALL: 'tool_call',
  TOOL_CALL_END: 'tool_call_end',
  /** 028 FR-034：计划进度（单行，只带当前步；不落盘、不进历史） */
  PLAN_PROGRESS: 'plan_progress',
  INTERACTION_REQUEST: 'interaction_request',
  /** 031：意图聚焦的轮内澄清（与工具确认互斥，另一类弹窗） */
  INTENT_CLARIFICATION_REQUEST: 'intent_clarification_request',
  DONE: 'done',
  ERROR: 'error',
} as const

export type SseEventName = (typeof SSE_EVENT)[keyof typeof SSE_EVENT]

export const SSE_TERMINAL_EVENTS: ReadonlySet<string> = new Set<string>([
  SSE_EVENT.DONE,
  SSE_EVENT.ERROR,
])

export const FINISH_REASON = {
  COMPLETED: 'completed',
  STOP: 'stop',
} as const

export type FinishReason = (typeof FINISH_REASON)[keyof typeof FINISH_REASON]

export const RUN_PHASE = {
  IDLE: 'idle',
  /** 033：本地校验已通过、请求未发出（术语确认 / MCP / 附件落盘 / 建会话） */
  PREPARING: 'preparing',
  STREAMING: 'streaming',
  COMPLETED: 'completed',
  FAILED: 'failed',
  ABORTED: 'aborted',
} as const

export type RunPhase = (typeof RUN_PHASE)[keyof typeof RUN_PHASE]

export const TOOL_STATUS = {
  RUNNING: 'running',
  SUCCESS: 'success',
  ERROR: 'error',
} as const

export type ToolStatus = (typeof TOOL_STATUS)[keyof typeof TOOL_STATUS]

export const MESSAGE_STATUS = {
  COMPLETED: 'completed',
  FAILED: 'failed',
} as const

export const MESSAGE_ROLE = {
  USER: 'user',
  ASSISTANT: 'assistant',
} as const

export const FEEDBACK = {
  UP: 'up',
  DOWN: 'down',
} as const

/**
 * 034 v1.4：用户主动取消未完成轮次时服务端写入的错误码。
 *
 * 它不是"失败"，只是这一轮被用户放弃——列表里 MUST 中性渲染，不得按错误告警，
 * 否则用户自己点的取消会变成一条红字报错。
 */
export const CANCEL_ERROR_CODE = 'CANCELLED_BY_USER'
