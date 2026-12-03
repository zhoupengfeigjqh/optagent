<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ mode: 'running' | 'unfinished' }>()

const emit = defineEmits<{ stop: []; retry: [] }>()

const text = computed(() =>
  props.mode === 'running'
    ? '本轮仍在生成中，完成后会自动显示回答'
    : '本轮未生成回复（可重试）',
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
    <button v-else type="button" class="turn-recovery-notice__action" @click="emit('retry')">
      重试
    </button>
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
</style>
