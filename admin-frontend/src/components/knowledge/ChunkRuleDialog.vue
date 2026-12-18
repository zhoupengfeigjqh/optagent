<script setup lang="ts">
/** 切片规则编辑弹窗：用于「知识库默认规则」与「单文件覆盖规则」两处 */
import { ref, watch } from 'vue'
import type { ChunkRule } from '../../api/knowledge-types'
import BaseDialog from '../common/BaseDialog.vue'
import ChunkConfigForm from './ChunkConfigForm.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    initial: ChunkRule
    hint?: string
    allowFollow?: boolean
    following?: boolean
    submitLabel?: string
  }>(),
  { hint: '', allowFollow: false, following: false, submitLabel: '保存' },
)

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'submit', payload: { rule: ChunkRule; follow: boolean }): void
}>()

const rule = ref<ChunkRule>({ ...props.initial })
const follow = ref(props.following)

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    rule.value = { ...props.initial }
    follow.value = props.following
  },
)

function submit(): void {
  emit('submit', { rule: { ...rule.value }, follow: follow.value })
  emit('update:open', false)
}
</script>

<template>
  <BaseDialog :open="open" :title="title" :width="620" @update:open="emit('update:open', $event)">
    <p v-if="hint !== ''" class="rule-dialog__hint">{{ hint }}</p>

    <label v-if="allowFollow" class="rule-dialog__follow">
      <input v-model="follow" type="checkbox" />
      <span>跟随知识库默认规则（不单独覆盖）</span>
    </label>

    <ChunkConfigForm v-model="rule" :disabled="allowFollow && follow" id-prefix="rule-dialog" />

    <template #footer>
      <button type="button" class="btn" @click="emit('update:open', false)">取消</button>
      <button type="button" class="btn btn--primary" @click="submit">{{ submitLabel }}</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.rule-dialog__hint {
  margin: 0 0 var(--space-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.rule-dialog__follow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  font-size: var(--font-size-sm);
}
</style>
