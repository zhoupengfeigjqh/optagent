<script setup lang="ts">
/**
 * 切片规则表单（定量 / 段落 / 自定义），复用于：
 * 新建知识库、修改知识库默认规则、单文件覆盖规则。
 */
import { computed } from 'vue'
import type { ChunkRule, KbChunkMode } from '../../api/knowledge-types'
import { CHUNK_MODE_OPTIONS } from '../../utils/knowledge'

const props = withDefaults(
  defineProps<{
    modelValue: ChunkRule
    disabled?: boolean
    idPrefix?: string
  }>(),
  { disabled: false, idPrefix: 'chunk-rule' },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: ChunkRule): void
}>()

function patch(part: Partial<ChunkRule>): void {
  emit('update:modelValue', { ...props.modelValue, ...part })
}

function toInt(raw: string): number {
  const value = Number(raw)
  return Number.isFinite(value) ? Math.trunc(value) : 0
}

const mode = computed({
  get: () => props.modelValue.mode,
  set: (value: KbChunkMode) => patch({ mode: value }),
})
const maxTokens = computed(() => props.modelValue.max_tokens)
const overlap = computed(() => props.modelValue.overlap)
const separator = computed(() => props.modelValue.separator)
const minTokens = computed(() => props.modelValue.min_tokens)
</script>

<template>
  <div class="chunk-rule">
    <fieldset class="chunk-rule__group" :disabled="disabled">
      <legend class="field__label">切片方式</legend>
      <div class="chunk-rule__modes" role="radiogroup" aria-label="切片方式">
        <label v-for="option in CHUNK_MODE_OPTIONS" :key="option.id" class="chunk-rule__mode">
          <input
            type="radio"
            name="chunk-mode"
            :value="option.id"
            :checked="mode === option.id"
            :disabled="disabled"
            @change="mode = option.id"
          />
          <span class="chunk-rule__mode-text">
            <span class="chunk-rule__mode-label">{{ option.label }}</span>
            <span class="chunk-rule__mode-hint">{{ option.hint }}</span>
          </span>
        </label>
      </div>
    </fieldset>

    <div v-if="mode === 'token'" class="chunk-rule__row">
      <label class="field chunk-rule__field">
        <span class="field__label">token 上限</span>
        <input
          type="number"
          min="1"
          max="4000"
          step="10"
          :value="maxTokens"
          :disabled="disabled"
          :aria-label="`${idPrefix} token 上限`"
          @input="patch({ max_tokens: toInt(($event.target as HTMLInputElement).value) })"
        />
      </label>
      <label class="field chunk-rule__field">
        <span class="field__label">重叠 token</span>
        <input
          type="number"
          min="0"
          max="2000"
          step="10"
          :value="overlap"
          :disabled="disabled"
          aria-label="重叠 token"
          @input="patch({ overlap: toInt(($event.target as HTMLInputElement).value) })"
        />
      </label>
      <label class="field chunk-rule__field">
        <span class="field__label">最小 token</span>
        <input
          type="number"
          min="0"
          max="4000"
          step="1"
          :value="minTokens"
          :disabled="disabled"
          aria-label="最小 token"
          @input="patch({ min_tokens: toInt(($event.target as HTMLInputElement).value) })"
        />
      </label>
    </div>

    <div v-else-if="mode === 'paragraph'" class="chunk-rule__row">
      <label class="field chunk-rule__field">
        <span class="field__label">最大 token</span>
        <input
          type="number"
          min="1"
          max="4000"
          step="10"
          :value="maxTokens"
          :disabled="disabled"
          aria-label="最大 token"
          @input="patch({ max_tokens: toInt(($event.target as HTMLInputElement).value) })"
        />
      </label>
      <label class="field chunk-rule__field">
        <span class="field__label">最小 token</span>
        <input
          type="number"
          min="0"
          max="4000"
          step="1"
          :value="minTokens"
          :disabled="disabled"
          aria-label="最小 token"
          @input="patch({ min_tokens: toInt(($event.target as HTMLInputElement).value) })"
        />
      </label>
      <p class="field__hint chunk-rule__hint">
        按空行分段；超过「最大 token」的段落按句子再切分；短于「最小 token」的段落会被丢弃。
      </p>
    </div>

    <div v-else class="chunk-rule__row">
      <label class="field chunk-rule__field">
        <span class="field__label">分隔符</span>
        <input
          type="text"
          :value="separator"
          :disabled="disabled"
          aria-label="分隔符"
          placeholder="例如 \n\n 或 ---"
          @input="patch({ separator: ($event.target as HTMLInputElement).value })"
        />
      </label>
      <label class="field chunk-rule__field">
        <span class="field__label">最小 token</span>
        <input
          type="number"
          min="0"
          max="4000"
          step="1"
          :value="minTokens"
          :disabled="disabled"
          aria-label="最小 token"
          @input="patch({ min_tokens: toInt(($event.target as HTMLInputElement).value) })"
        />
      </label>
      <p class="field__hint chunk-rule__hint">
        按分隔符拆分；输入 <code>\n</code> 表示换行、<code>\t</code> 表示制表符。
      </p>
    </div>
  </div>
</template>

<style scoped>
.chunk-rule {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.chunk-rule__group {
  margin: 0;
  padding: 0;
  border: none;
}

.chunk-rule__modes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.chunk-rule__mode {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  flex: 1 1 160px;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  cursor: pointer;
}

.chunk-rule__mode:has(input:checked) {
  border-color: var(--color-primary);
  background: var(--color-primary-subtle);
}

.chunk-rule__mode-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.chunk-rule__mode-label {
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.chunk-rule__mode-hint {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.chunk-rule__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
}

.chunk-rule__field {
  flex: 1 1 110px;
  margin-bottom: 0;
}

.chunk-rule__hint {
  flex: 1 1 100%;
  margin: 0;
}
</style>
