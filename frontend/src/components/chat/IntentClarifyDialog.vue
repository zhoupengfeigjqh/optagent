<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { IntentClarificationSnapshot } from '../../api/clarification-types'
import BaseDialog from '../common/BaseDialog.vue'

/**
 * 意图澄清弹窗（031）。
 *
 * 候选行**只渲染中文标题**（`options[].label`）+ 复选框：
 * 英文标识名、类别 / 读写标签、所属对象、所属本体与得分都是数据层字段，
 * MUST NOT 进入界面（FR-018 / SC-010 / SC-012）。
 */
const props = defineProps<{
  clarification: IntentClarificationSnapshot
  remainingSeconds: number
  /** 服务端校验失败原因（保留弹窗时回传） */
  serverError?: string
}>()

const emit = defineEmits<{
  submit: [selected: string[]]
  skip: []
}>()

const selected = ref<string[]>([])
const errorMessage = ref('')

watch(
  () => props.clarification.clarification_id,
  () => {
    selected.value = []
    errorMessage.value = ''
  },
)

const canSubmit = computed(() => selected.value.length >= props.clarification.min_select)
const disabledReason = computed(() =>
  canSubmit.value ? '' : `请至少选择 ${props.clarification.min_select} 个聚焦点`,
)

function toggle(id: string, checked: boolean): void {
  selected.value = checked
    ? [...new Set([...selected.value, id])]
    : selected.value.filter((item) => item !== id)
}

function confirm(): void {
  if (!canSubmit.value) {
    errorMessage.value = disabledReason.value
    return
  }
  errorMessage.value = ''
  emit('submit', [...selected.value])
}

/** 跳过：不丢弃已选（只上报跳过，本地勾选状态保持不变） */
function skip(): void {
  emit('skip')
}
</script>

<template>
  <BaseDialog :open="true" :title="clarification.title" @close="skip">
    <p class="clarify__countdown" aria-live="polite">剩余 {{ remainingSeconds }} 秒</p>

    <ul class="clarify__options">
      <li v-for="option in clarification.options" :key="option.id" class="clarify__option">
        <label class="clarify__option-label">
          <input
            class="clarify__checkbox"
            type="checkbox"
            :value="option.id"
            :checked="selected.includes(option.id)"
            @change="toggle(option.id, ($event.target as HTMLInputElement).checked)"
          />
          <span class="clarify__option-label-text">{{ option.label }}</span>
        </label>
      </li>
    </ul>

    <p v-if="!canSubmit" class="clarify__reason">{{ disabledReason }}</p>
    <p v-if="serverError" class="clarify__error" role="alert">{{ serverError }}</p>
    <p v-if="errorMessage" class="clarify__error" role="alert">{{ errorMessage }}</p>

    <template #footer>
      <button type="button" class="clarify__button" @click="skip">跳过</button>
      <button
        type="button"
        class="clarify__button clarify__button--primary"
        :disabled="!canSubmit"
        :title="disabledReason"
        @click="confirm"
      >
        确认
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
/* 全部用 CSS 变量：灰度（去色）下标题与勾选状态信息不丢失 */
.clarify__countdown {
  margin: 0 0 var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.clarify__options {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.clarify__option-label {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  cursor: pointer;
}

.clarify__checkbox {
  margin-top: 2px;
}

.clarify__option-label-text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.clarify__reason {
  margin: var(--space-3) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.clarify__error {
  margin: var(--space-3) 0 0;
  color: var(--color-danger);
  font-size: var(--font-size-sm);
}

.clarify__button {
  padding: var(--space-2) var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.clarify__button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.clarify__button--primary {
  border-color: var(--color-primary);
  background: var(--color-primary);
  color: var(--color-text-inverse);
}
</style>