<script setup lang="ts">
import { computed } from 'vue'
import {
  INTENT_FOCUS_MODE_OPTIONS,
  normalizeIntentFocusMode,
  type IntentFocusMode,
} from '../../api/soul'

const props = defineProps<{
  modelValue: IntentFocusMode
  /** 意图聚焦关闭时置灰但保留已选值（不清空） */
  disabled: boolean
}>()

const emit = defineEmits<{
  (e: 'update:intentFocusMode', value: IntentFocusMode): void
}>()

const current = computed<IntentFocusMode>(() => normalizeIntentFocusMode(props.modelValue))

function onChange(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  if (value !== 'non_llm' && value !== 'llm') return
  if (value === current.value) return
  emit('update:intentFocusMode', value)
}
</script>

<template>
  <fieldset
    class="intent-focus-mode"
    :class="{ 'intent-focus-mode--off': disabled }"
    data-test="intent-focus-mode-group"
    aria-describedby="intent-focus-mode-desc"
  >
    <legend id="intent-focus-mode-label" class="field__label">意图聚焦模式</legend>
    <div class="intent-focus-mode__options">
      <label
        v-for="option in INTENT_FOCUS_MODE_OPTIONS"
        :key="option.value"
        class="intent-focus-mode__option"
      >
        <input
          type="radio"
          name="soul-intent-focus-mode"
          :data-test="`intent-focus-mode-${option.value}`"
          :value="option.value"
          :checked="current === option.value"
          :disabled="disabled"
          @change="onChange"
        />
        {{ option.label }}
      </label>
    </div>
    <p id="intent-focus-mode-desc" class="field__hint" data-test="intent-focus-mode-hint">
      LLM 聚焦仅聚焦本体技能（非本体技能不参与），不触发意图澄清；仅选择直接相关的技能/概念，结果为空时本轮不追加聚焦提示。
    </p>
  </fieldset>
</template>

<style scoped>
.intent-focus-mode {
  margin: var(--space-2) 0 0;
  padding: 0;
  border: none;
}

.intent-focus-mode__options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--space-1);
}

.intent-focus-mode__option {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  cursor: pointer;
}

.intent-focus-mode__option input:disabled {
  cursor: not-allowed;
}

.intent-focus-mode--off {
  color: var(--color-text-muted);
}

.intent-focus-mode--off .intent-focus-mode__option {
  cursor: default;
}
</style>
