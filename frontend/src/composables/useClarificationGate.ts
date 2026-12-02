import { ref, type Ref } from 'vue'

import { CLARIFICATION_KEEP_OPEN_CODES } from '../api/clarification'
import type {
  ClarificationOption,
  ClarificationSubmitRequest,
  ClarificationSubmitResponse,
  IntentClarificationSnapshot,
} from '../api/clarification-types'
import { toErrorInfo, toUserMessage } from '../utils/error-message'
import type { ToastStore } from './useToast'

/**
 * 「至少选一项」的判定（2026-12-01）。
 *
 * 与后端 `validateClarificationSelection` 同源口径：去重后计数、
 * 每项必须是本轮候选 id。前端只用它做按钮禁用与提示文案，
 * 不另立规则——两处判定漂移会让用户卡在"点了没反应"。
 */
export function validateClarificationSelection(
  pending: { options: readonly ClarificationOption[]; min_select: number },
  selected: readonly string[],
): string[] {
  const errors: string[] = []
  const known = new Set(pending.options.map((option) => option.id))
  const unique = [...new Set(selected)]
  const unknown = unique.filter((id) => !known.has(id))
  if (unknown.length > 0) {
    errors.push(`存在无效的候选：${unknown.join('、')}`)
  }
  if (unique.length < pending.min_select) {
    errors.push(`请至少选择 ${pending.min_select} 个聚焦点`)
  }
  return errors
}

export interface ClarificationGateDeps {
  pendingClarification: Ref<IntentClarificationSnapshot | null>
  activeThreadId: Ref<string | null>
  submit?:
    | ((threadId: string, body: ClarificationSubmitRequest) => Promise<ClarificationSubmitResponse>)
    | undefined
  toast?: ToastStore
  /** 倒计时归零（视为跳过） */
  onExpired?: () => void
  now?: () => number
}

export interface ClarificationGate {
  readonly remainingSeconds: Ref<number>
  restoreClarification(snapshot: IntentClarificationSnapshot): void
  submitClarification(selected: string[]): Promise<{ close: boolean; message?: string }>
  skipClarification(): Promise<void>
  canSubmit(selected: string[]): boolean
  submitDisabledReason(selected: string[]): string
  startCountdown(seconds: number): void
  stopCountdown(): void
}

export function useClarificationGate(deps: ClarificationGateDeps): ClarificationGate {
  const { pendingClarification, activeThreadId, submit, toast } = deps
  const now = deps.now ?? ((): number => Date.now())
  const remainingSeconds = ref(0)
  let timer: ReturnType<typeof setInterval> | undefined

  function restoreClarification(snapshot: IntentClarificationSnapshot): void {
    if (!pendingClarification.value) {
      pendingClarification.value = snapshot
      startCountdown(snapshot.remaining_seconds)
    }
  }

  function stopCountdown(): void {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    remainingSeconds.value = 0
  }

  function startCountdown(seconds: number): void {
    stopCountdown()
    remainingSeconds.value = Math.max(0, seconds)
    if (remainingSeconds.value <= 0) {
      deps.onExpired?.()
      return
    }
    const deadline = now() + remainingSeconds.value * 1000
    timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((deadline - now()) / 1000))
      remainingSeconds.value = left
      if (left === 0) {
        stopCountdown()
        deps.onExpired?.()
      }
    }, 1000)
  }

  function canSubmit(selected: string[]): boolean {
    const pending = pendingClarification.value
    if (!pending) return false
    return validateClarificationSelection(pending, selected).length === 0
  }

  function submitDisabledReason(selected: string[]): string {
    const pending = pendingClarification.value
    if (!pending) return '没有待澄清的问题'
    const errors = validateClarificationSelection(pending, selected)
    return errors.length > 0 ? errors[0]! : ''
  }

  async function submitClarification(
    selected: string[],
  ): Promise<{ close: boolean; message?: string }> {
    const pending = pendingClarification.value
    const threadId = activeThreadId.value
    if (!pending || !threadId || !submit) {
      return { close: true }
    }
    const errors = validateClarificationSelection(pending, selected)
    if (errors.length > 0) {
      return { close: false, message: errors.join('；') }
    }
    try {
      await submit(threadId, {
        clarification_id: pending.clarification_id,
        action: 'submit',
        selected: [...new Set(selected)],
      })
      stopCountdown()
      pendingClarification.value = null
      return { close: true }
    } catch (cause) {
      const info = toErrorInfo(cause)
      if (CLARIFICATION_KEEP_OPEN_CODES.has(info.code)) {
        // 保留弹窗与已选：用户改正后重提
        return { close: false, message: info.message !== '' ? info.message : toUserMessage(info) }
      }
      toast?.push('error', toUserMessage(info))
      stopCountdown()
      pendingClarification.value = null
      return { close: true }
    }
  }

  async function skipClarification(): Promise<void> {
    const pending = pendingClarification.value
    const threadId = activeThreadId.value
    stopCountdown()
    pendingClarification.value = null
    if (!pending || !threadId || !submit) {
      return
    }
    try {
      await submit(threadId, {
        clarification_id: pending.clarification_id,
        action: 'reject',
      })
    } catch (cause) {
      // 跳过失败（如已超时/已被处理）：不影响关闭，提示即可
      toast?.push('error', toUserMessage(toErrorInfo(cause)))
    }
  }

  return {
    remainingSeconds,
    restoreClarification,
    submitClarification,
    skipClarification,
    canSubmit,
    submitDisabledReason,
    startCountdown,
    stopCountdown,
  }
}