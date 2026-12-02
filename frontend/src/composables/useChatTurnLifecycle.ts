import { ref, type ComputedRef, type Ref } from 'vue'

import type { DoneEventData, Message } from '../api/types'
import { RUN_PHASE, type RunPhase } from '../constants/events'
import type { ChatStreamDeps, PendingUserMessage } from './useChatStream.types'

export interface TurnLifecycleContext {
  phase: Ref<RunPhase>
  pendingUserMessage: Ref<PendingUserMessage | null>
  streamingText: ComputedRef<string>
  deps: ChatStreamDeps
}

export interface TurnLifecycle {
  /** 预检窗口开始 / 结束（各自带 phase 守卫，可安全放进 try/finally） */
  begin(): void
  clear(): void
  /** 丢弃上一轮遗留的终态载荷（新轮开始 / 切会话时） */
  reset(): void
  /** 已收到 `done` 但尚未收尾：此时允许直接开新轮 */
  hasPendingDone(): boolean
  /** 收到 `done`：可补齐的载荷暂存，中断轮直接切相 */
  noteDone(data: DoneEventData): void
  /** 流关闭后收尾：能补齐就立即 completed，否则退回等历史 */
  settle(threadId: string, isStale: () => boolean): Promise<void>
}

/**
 * 033：一轮的「预备 → 终态 → 收尾」状态迁移。
 *
 * 单独成模块的两个理由：`useChatStream` 已超 500 行不能再长；这里全是纯状态迁移，
 * 与流解析无关，可以脱离 SSE 单独推理。
 */
export function createTurnLifecycle(ctx: TurnLifecycleContext): TurnLifecycle {
  const { phase, pendingUserMessage, streamingText, deps } = ctx
  const terminalDone = ref<DoneEventData | null>(null)

  function begin(): void {
    if (phase.value !== RUN_PHASE.IDLE) return
    phase.value = RUN_PHASE.PREPARING
  }

  function clear(): void {
    if (phase.value !== RUN_PHASE.PREPARING) return
    phase.value = RUN_PHASE.IDLE
  }

  function reset(): void {
    terminalDone.value = null
  }

  function hasPendingDone(): boolean {
    return terminalDone.value !== null
  }

  function noteDone(data: DoneEventData): void {
    if (data.message_id === null) {
      // 中断轮不落盘，没有可补齐的消息
      phase.value = RUN_PHASE.ABORTED
      return
    }
    terminalDone.value = data
  }

  async function settle(threadId: string, isStale: () => boolean): Promise<void> {
    const done = terminalDone.value
    terminalDone.value = null
    if (done === null) return

    if (done.user_message_id !== undefined && done.user_message_ts !== undefined) {
      const turn = buildTurn(done, pendingUserMessage.value, streamingText.value)
      if (turn !== null) {
        deps.appendTurn?.(threadId, turn)
        phase.value = RUN_PHASE.COMPLETED
        // 校准放后台：它只负责把权威数据覆盖到同一对消息上
        void deps.onTurnFinished?.(threadId)
        return
      }
    }

    // 旧服务端不下发 user 行字段：退回「等权威数据再切相」
    try {
      await deps.onTurnFinished?.(threadId)
    } catch {
      // 拉历史失败也要收敛，否则永远停在 streaming
    } finally {
      if (!isStale()) phase.value = RUN_PHASE.COMPLETED
    }
  }

  return { begin, clear, reset, hasPendingDone, noteDone, settle }
}

/** id 与落库行同源，重复写入由 `appendTurn` 按 id 去重。 */
function buildTurn(
  done: DoneEventData,
  pending: PendingUserMessage | null,
  assistantText: string,
): { user: Message; assistant: Message } | null {
  if (pending === null || done.message_id === null) return null
  const userId = done.user_message_id
  const userTs = done.user_message_ts
  if (userId === undefined || userTs === undefined) return null

  return {
    user: { id: userId, role: 'user', content: pending.content, ts: userTs, feedback: null },
    assistant: {
      id: done.message_id,
      role: 'assistant',
      content: assistantText,
      ts: done.message_ts ?? userTs,
      status: 'completed',
      usage: done.usage,
      feedback: null,
    },
  }
}
