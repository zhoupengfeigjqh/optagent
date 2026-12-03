import { RUN_PHASE } from '../constants/events'

/**
 * 034：是否可以开新一轮。
 *
 * 服务端已有活跃轮次、而本端没有接流（刷新后重进）时，同一会话不能并发起第二轮——
 * 此时只能等它结束、点「停止本轮」，或走「重试」。
 */
export function blockedByRunningTurn(running: boolean, phase: string): boolean {
  return running && phase !== RUN_PHASE.STREAMING
}
