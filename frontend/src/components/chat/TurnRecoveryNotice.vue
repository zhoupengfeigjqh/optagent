<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    mode: 'running' | 'unfinished'
    /** 取消请求在途：挡住重复点击，并给出「取消中…」的可读反馈 */
    pending?: boolean
  }>(),
  { pending: false },
)

const emit = defineEmits<{ stop: []; retry: []; cancel: [] }>()

const text = computed(() =>
  props.mode === 'running'
    ? '本轮仍在生成中，完成后会自动显示回答'
    : '本轮未生成回复（可重试，也可取消后重新提问）',
)
</script>

<template>
  <div class="turn-recovery-notice" role="status">
    <p class="turn-recovery-notice__text">{{ text }}</p>
    <button
      v-if="mode === 'running'"
      type="button"
      class="turn-recovery-notice__action"
      @click="emit('stop')"
    >
      停止本轮
    </button>
    <template v-else>
      <button
        type="button"
        class="turn-recovery-notice__action"
        :disabled="pending"
        @click="emit('retry')"
      >
        重试
      </button>
      <button
        type="button"
        class="turn-recovery-notice__action"
        :disabled="pending"
        @click="emit('cancel')"
      >
        {{ pending ? '取消中…' : '取消' }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.turn-recovery-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
  border: 1px solid var(--color-border-subtle, var(--color-border));
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle, transparent);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.turn-recovery-notice__text {
  flex: 1 1 200px;
}

.turn-recovery-notice__action {
  padding: var(--space-1) var(--space-3);
  border: 1px solid currentColor;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.turn-recovery-notice__action:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
