<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue'

import type { TermMatch } from '../../api/term-normalize'
import BaseButton from '../common/BaseButton.vue'
import BaseDialog from '../common/BaseDialog.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    original: string
    matches: TermMatch[]
    /** 发送中：按钮与编辑框禁用，避免连点发两轮 / 中途改文本 */
    busy?: boolean
  }>(),
  { busy: false },
)

const emit = defineEmits<{ 'use-replacement': [text: string]; 'keep-original': [] }>()

interface TermGroup {
  key: string
  term: string
  options: string[]
  occurrences: number
}

const selected = reactive(new Map<string, string>())
const draft = ref(props.original)
const manualEdited = ref(false)

const groups = computed<TermGroup[]>(() => {
  const map = new Map<string, TermGroup>()
  for (const match of props.matches) {
    const key = groupKeyOf(match)
    const existing = map.get(key)
    if (existing) {
      existing.occurrences += 1
      continue
    }
    map.set(key, {
      key,
      term: match.term,
      options: [...match.options],
      occurrences: 1,
    })
  }
  return [...map.values()]
})

const selectedCount = computed(
  () => groups.value.filter((group) => selected.get(group.key) !== undefined).length,
)

const text = computed(() => draft.value.trim())
/** 空文本是不可提交态：按钮禁用 + 行内说明 + aria-invalid */
const isEmpty = computed(() => text.value === '')

const fieldId = `term-dialog-field-${useId()}`
const hintId = `term-dialog-hint-${useId()}`
const errorId = `term-dialog-error-${useId()}`
const describedBy = computed(() => (isEmpty.value ? `${hintId} ${errorId}` : hintId))

function groupKeyOf(match: TermMatch): string {
  return `${match.term}\u0000${match.options.join('\u0001')}`
}

function buildReplacementText(): string {
  const sorted = [...props.matches].sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const match of sorted) {
    if (match.start < cursor) continue
    out += props.original.slice(cursor, match.start)
    out += selected.get(groupKeyOf(match)) ?? match.term
    cursor = match.end
  }
  out += props.original.slice(cursor)
  return out
}

function resetState(): void {
  selected.clear()
  manualEdited.value = false
  draft.value = buildReplacementText()
}

watch(
  () => [props.original, props.matches],
  () => resetState(),
  { deep: true },
)

function isSelected(group: TermGroup, option: string): boolean {
  return selected.get(group.key) === option
}

function toggle(group: TermGroup, option: string, event: Event): void {
  const input = event.target as HTMLInputElement
  if (input.checked) {
    // 复选框外观 + 单选语义：同组最多勾选 1 项
    selected.set(group.key, option)
  } else {
    selected.delete(group.key)
  }
  manualEdited.value = false
  draft.value = buildReplacementText()
}

function onInput(): void {
  manualEdited.value = true
}

function submit(): void {
  if (props.busy || isEmpty.value) return
  emit('use-replacement', text.value)
}
</script>

<template>
  <BaseDialog :open="open" title="业务术语对齐" @close="emit('keep-original')">
    <p :id="hintId" class="term-dialog__hint">
      识别到本体术语。勾选任意选项即可把原话中的术语替换为该表述；每组最多勾选 1 项，不勾选则保留原词。下方内容也可直接修改。
    </p>

    <p v-if="groups.length > 0" class="term-dialog__summary">
      共识别到 {{ matches.length }} 处术语（{{ groups.length }} 组）。已勾选 {{ selectedCount }} 组；未勾选的术语保持原词。
    </p>

    <div v-if="groups.length > 0" class="term-dialog__choices">
      <fieldset v-for="(group, index) in groups" :key="group.key" class="term-dialog__group">
        <legend class="term-dialog__legend">
          <span class="term-dialog__term">{{ group.term }}</span>
          <span
            class="term-dialog__badge"
            :class="{ 'term-dialog__badge--selected': selected.get(group.key) !== undefined }"
          >
            {{
              selected.get(group.key) !== undefined
                ? `已选：${selected.get(group.key)}`
                : '最多选 1 项'
            }}
          </span>
          <span v-if="group.occurrences > 1" class="term-dialog__badge">
            出现 {{ group.occurrences }} 次
          </span>
        </legend>
        <div class="term-dialog__options">
          <label v-for="option in group.options" :key="option" class="term-dialog__option">
            <input
              type="checkbox"
              :name="`term-choice-${index}`"
              :value="option"
              :checked="isSelected(group, option)"
              :disabled="busy"
              @change="toggle(group, option, $event)"
            />
            <span class="term-dialog__checkbox" aria-hidden="true"></span>
            <span>{{ option }}</span>
          </label>
        </div>
      </fieldset>
    </div>

    <section class="term-dialog__block">
      <h3 class="term-dialog__label">你的原话</h3>
      <p class="term-dialog__text">{{ original }}</p>
    </section>

    <section class="term-dialog__block">
      <label class="term-dialog__label" :for="fieldId">替换后（可编辑）</label>
      <textarea
        :id="fieldId"
        v-model="draft"
        class="term-dialog__text term-dialog__input"
        :class="{ 'term-dialog__input--invalid': isEmpty }"
        :disabled="busy"
        :aria-invalid="isEmpty ? 'true' : undefined"
        :aria-describedby="describedBy"
        rows="4"
        spellcheck="false"
        @input="onInput"
      />
      <p v-if="manualEdited" class="term-dialog__note">
        已手动编辑；更改上方勾选会重新生成并覆盖当前内容。
      </p>
      <p v-if="isEmpty" :id="errorId" class="term-dialog__error" role="alert">
        替换后的内容不能为空
      </p>
    </section>

    <template #footer>
      <BaseButton variant="secondary" :disabled="busy" @click="emit('keep-original')">
        按原话继续
      </BaseButton>
      <BaseButton
        variant="primary"
        :disabled="busy || isEmpty"
        :disabled-reason="isEmpty ? '替换后的内容不能为空' : null"
        @click="submit"
      >
        使用替换后的表述
      </BaseButton>
    </template>
  </BaseDialog>
</template>

<style scoped>
.term-dialog__hint {
  margin: 0 0 var(--space-3);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.term-dialog__summary {
  margin: 0 0 var(--space-4);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-primary-subtle);
  color: var(--color-primary);
  font-size: var(--font-size-sm);
}

.term-dialog__choices {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0 0 var(--space-4);
}

.term-dialog__group {
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
}

.term-dialog__legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-1);
  margin-left: calc(var(--space-1) * -1);
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.term-dialog__term {
  color: var(--color-text);
}

.term-dialog__badge {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--color-bg-muted);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  font-weight: 500;
}

.term-dialog__badge--selected {
  background: var(--color-primary-subtle);
  color: var(--color-primary);
}

.term-dialog__options {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.term-dialog__option {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  cursor: pointer;
  transition:
    border-color var(--motion-duration-fast) var(--motion-easing-standard),
    background var(--motion-duration-fast) var(--motion-easing-standard),
    color var(--motion-duration-fast) var(--motion-easing-standard);
  user-select: none;
}

.term-dialog__option:hover {
  border-color: var(--color-primary);
}

.term-dialog__option input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.term-dialog__checkbox {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  flex: none;
  border: 1.5px solid var(--color-border-strong);
  border-radius: 3px;
  background: var(--color-surface);
  transition:
    border-color var(--motion-duration-fast) var(--motion-easing-standard),
    background var(--motion-duration-fast) var(--motion-easing-standard);
}

.term-dialog__checkbox::after {
  content: '';
  width: 8px;
  height: 5px;
  border-left: 2px solid var(--color-text-inverse);
  border-bottom: 2px solid var(--color-text-inverse);
  transform: rotate(-45deg) translate(0, -1px);
  opacity: 0;
}

.term-dialog__option:has(input:checked) {
  border-color: var(--color-primary);
  background: var(--color-primary-subtle);
  color: var(--color-primary);
  font-weight: 600;
}

.term-dialog__option:has(input:checked) .term-dialog__checkbox {
  border-color: var(--color-primary);
  background: var(--color-primary);
}

.term-dialog__option:has(input:checked) .term-dialog__checkbox::after {
  opacity: 1;
}

.term-dialog__option:has(input:focus-visible) {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 2px;
}

.term-dialog__option:has(input:disabled) {
  cursor: not-allowed;
  opacity: 0.6;
}

.term-dialog__block + .term-dialog__block {
  margin-top: var(--space-3);
}

.term-dialog__label {
  display: block;
  margin: 0 0 var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  font-weight: 500;
}

.term-dialog__text {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  white-space: pre-wrap;
  word-break: break-word;
}

.term-dialog__input {
  display: block;
  width: 100%;
  border-color: var(--color-primary);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  line-height: 1.5;
  resize: vertical;
}

.term-dialog__input:disabled {
  color: var(--color-text-muted);
  background: var(--color-bg-subtle);
}

.term-dialog__input--invalid {
  border-color: var(--color-status-error);
}

.term-dialog__note {
  margin: var(--space-1) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.term-dialog__error {
  margin: var(--space-1) 0 0;
  color: var(--color-status-error);
  font-size: var(--font-size-sm);
}
</style>
