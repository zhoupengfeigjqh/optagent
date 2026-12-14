import { computed, ref } from 'vue'

import type { useChatStream } from './useChatStream'

/**
 * 意图澄清的装配（031）：必须在 `setup()` 内调用。
 *
 * 与 `useChatInteraction`（工具确认）并列：两类弹窗互斥，状态各自独立。
 */
export function useChatClarification(chat: ReturnType<typeof useChatStream>) {
  const pendingClarification = computed(() => chat.pendingClarification.value)
  const clarificationRemainingSeconds = computed(() => chat.clarificationRemainingSeconds.value)
  const clarificationError = ref('')

  async function onSubmitClarification(selected: string[]): Promise<void> {
    clarificationError.value = ''
    const result = await chat.submitClarification(selected)
    // 保留弹窗（close=false）时把原因回传展示，已选保持不变
    if (!result.close && result.message) {
      clarificationError.value = result.message
    }
  }

  function onSkipClarification(): void {
    clarificationError.value = ''
    void chat.skipClarification()
  }

  return {
    pendingClarification,
    clarificationRemainingSeconds,
    clarificationError,
    onSubmitClarification,
    onSkipClarification,
  }
}