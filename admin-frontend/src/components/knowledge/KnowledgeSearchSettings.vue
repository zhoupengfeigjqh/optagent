<script setup lang="ts">
import { computed } from 'vue'
import type { KbSearchMode } from '../../api/knowledge-types'
import { SEARCH_MODE_OPTIONS } from '../../utils/knowledge'
import {
  KNOWLEDGE_THRESHOLD_DEFAULT,
  KNOWLEDGE_THRESHOLD_MAX,
  KNOWLEDGE_THRESHOLD_MIN,
  KNOWLEDGE_THRESHOLD_STEP,
  KNOWLEDGE_TOP_K_MAX,
  KNOWLEDGE_TOP_K_MIN,
} from '../../constants/agent-design'

const props = defineProps<{
  mode: KbSearchMode
  topK: number
  summaryThreshold: number
  textThreshold: number
}>()

const emit = defineEmits<{
  (e: 'update:mode', value: KbSearchMode): void
  (e: 'update:topK', value: number): void
  (e: 'update:summaryThreshold', value: number): void
  (e: 'update:textThreshold', value: number): void
}>()

const vectorDisabled = computed(() => props.mode === 'keyword')

const topKInvalid = computed(() => {
  const value = props.topK
  return !Number.isInteger(value) || value < KNOWLEDGE_TOP_K_MIN || value > KNOWLEDGE_TOP_K_MAX
})
const topKSliderValue = computed(() => {
  const value = props.topK
  if (!Number.isFinite(value)) return KNOWLEDGE_TOP_K_MIN
  return Math.min(KNOWLEDGE_TOP_K_MAX, Math.max(KNOWLEDGE_TOP_K_MIN, value))
})

function isValidThreshold(value: number): boolean {
  return (
    Number.isFinite(value) && value >= KNOWLEDGE_THRESHOLD_MIN && value <= KNOWLEDGE_THRESHOLD_MAX
  )
}

function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return KNOWLEDGE_THRESHOLD_DEFAULT
  return Math.min(KNOWLEDGE_THRESHOLD_MAX, Math.max(KNOWLEDGE_THRESHOLD_MIN, value))
}

function roundThreshold(value: number): number {
  return Math.round(value * 100) / 100
}

const summaryInvalid = computed(() => !isValidThreshold(props.summaryThreshold))
const textInvalid = computed(() => !isValidThreshold(props.textThreshold))
const summarySliderValue = computed(() => clampThreshold(props.summaryThreshold))
const textSliderValue = computed(() => clampThreshold(props.textThreshold))
const summaryDisplay = computed(() => summarySliderValue.value.toFixed(2))
const textDisplay = computed(() => textSliderValue.value.toFixed(2))

const summaryHint = computed(() => {
  if (vectorDisabled.value) return '关键词检索不使用该阈值'
  return summaryInvalid.value ? '（当前值非法，请拖动滑块修正）' : ''
})
const textHint = computed(() => {
  if (vectorDisabled.value) return '关键词检索不使用该阈值'
  return textInvalid.value ? '（当前值非法，请拖动滑块修正）' : ''
})

function onTopKChange(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isInteger(value) || value < KNOWLEDGE_TOP_K_MIN || value > KNOWLEDGE_TOP_K_MAX) return
  emit('update:topK', value)
}

function onSummaryChange(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!isValidThreshold(value)) return
  emit('update:summaryThreshold', roundThreshold(value))
}

function onTextChange(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!isValidThreshold(value)) return
  emit('update:textThreshold', roundThreshold(value))
}
</script>

<template>
  <fieldset class="knowledge-search-settings">
    <legend>检索设置</legend>

    <div class="knowledge-search-settings__row">
      <label class="field" for="knowledge-mode">
        <span class="field__label">检索方式</span>
        <select
          id="knowledge-mode"
          :value="mode"
          @change="emit('update:mode', ($event.target as HTMLSelectElement).value as KbSearchMode)"
        >
          <option v-for="option in SEARCH_MODE_OPTIONS" :key="option.id" :value="option.id">
            {{ option.label }}
          </option>
        </select>
      </label>

      <label class="field" for="knowledge-top-k">
        <span class="field__label">召回数（top_k）</span>
        <div class="topk-slider">
          <span class="topk-slider__bound" aria-hidden="true">{{ KNOWLEDGE_TOP_K_MIN }}</span>
          <input
            id="knowledge-top-k"
            class="topk-slider__input"
            type="range"
            :min="KNOWLEDGE_TOP_K_MIN"
            :max="KNOWLEDGE_TOP_K_MAX"
            step="1"
            :value="topKSliderValue"
            aria-describedby="knowledge-top-k-hint"
            :aria-invalid="topKInvalid"
            @input="onTopKChange"
          />
          <span class="topk-slider__bound" aria-hidden="true">{{ KNOWLEDGE_TOP_K_MAX }}</span>
          <output class="topk-slider__value" for="knowledge-top-k">{{ topKSliderValue }}</output>
        </div>
        <span
          id="knowledge-top-k-hint"
          class="field__hint"
          :class="{ 'field__hint--error': topKInvalid }"
        >
          {{ topKInvalid ? '（当前值非法，请拖动滑块修正）' : '' }}
        </span>
      </label>

      <label
        class="field"
        :class="{ 'field--disabled': vectorDisabled }"
        for="knowledge-summary-threshold"
      >
        <span class="field__label">摘要召回阈值</span>
        <div class="topk-slider">
          <span class="topk-slider__bound" aria-hidden="true">{{ KNOWLEDGE_THRESHOLD_MIN }}</span>
          <input
            id="knowledge-summary-threshold"
            class="topk-slider__input"
            type="range"
            :min="KNOWLEDGE_THRESHOLD_MIN"
            :max="KNOWLEDGE_THRESHOLD_MAX"
            :step="KNOWLEDGE_THRESHOLD_STEP"
            :value="summarySliderValue"
            :disabled="vectorDisabled"
            aria-describedby="knowledge-summary-threshold-hint"
            :aria-invalid="!vectorDisabled && summaryInvalid"
            @input="onSummaryChange"
          />
          <span class="topk-slider__bound" aria-hidden="true">{{ KNOWLEDGE_THRESHOLD_MAX }}</span>
          <output class="topk-slider__value" for="knowledge-summary-threshold">
            {{ summaryDisplay }}
          </output>
        </div>
        <span
          id="knowledge-summary-threshold-hint"
          class="field__hint"
          :class="{ 'field__hint--error': !vectorDisabled && summaryInvalid }"
        >
          {{ summaryHint }}
        </span>
      </label>

      <label
        class="field"
        :class="{ 'field--disabled': vectorDisabled }"
        for="knowledge-text-threshold"
      >
        <span class="field__label">切片召回阈值</span>
        <div class="topk-slider">
          <span class="topk-slider__bound" aria-hidden="true">{{ KNOWLEDGE_THRESHOLD_MIN }}</span>
          <input
            id="knowledge-text-threshold"
            class="topk-slider__input"
            type="range"
            :min="KNOWLEDGE_THRESHOLD_MIN"
            :max="KNOWLEDGE_THRESHOLD_MAX"
            :step="KNOWLEDGE_THRESHOLD_STEP"
            :value="textSliderValue"
            :disabled="vectorDisabled"
            aria-describedby="knowledge-text-threshold-hint"
            :aria-invalid="!vectorDisabled && textInvalid"
            @input="onTextChange"
          />
          <span class="topk-slider__bound" aria-hidden="true">{{ KNOWLEDGE_THRESHOLD_MAX }}</span>
          <output class="topk-slider__value" for="knowledge-text-threshold">
            {{ textDisplay }}
          </output>
        </div>
        <span
          id="knowledge-text-threshold-hint"
          class="field__hint"
          :class="{ 'field__hint--error': !vectorDisabled && textInvalid }"
        >
          {{ textHint }}
        </span>
      </label>
    </div>
  </fieldset>
</template>

<style scoped>
.knowledge-search-settings {
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.knowledge-search-settings legend {
  padding: 0 var(--space-1);
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.knowledge-search-settings__row {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.15fr) minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-3);
  align-items: start;
}

.knowledge-search-settings__row .field {
  min-width: 0;
}

.field--disabled {
  opacity: 0.55;
}

.topk-slider {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.topk-slider__input {
  flex: 1 1 auto;
  min-width: 0;
  accent-color: var(--color-primary);
  cursor: pointer;
}

.topk-slider__input:disabled {
  cursor: not-allowed;
}

.topk-slider__bound {
  flex: 0 0 auto;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.topk-slider__value {
  flex: 0 0 auto;
  min-width: 2ch;
  text-align: right;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.field__hint--error {
  color: var(--color-status-error);
}
</style>
