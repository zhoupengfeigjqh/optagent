<script setup lang="ts">
/** 新建知识库：名称 / 描述 / 默认切片规则 */
import { ref, watch } from 'vue'
import { knowledgeApi } from '../../api/knowledge'
import { DEFAULT_CHUNK_RULE, type ChunkRule, type KnowledgeBase } from '../../api/knowledge-types'
import { readableError } from '../../utils/knowledge'
import BaseDialog from '../common/BaseDialog.vue'
import ChunkConfigForm from './ChunkConfigForm.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'created', value: KnowledgeBase): void
  (e: 'error', message: string): void
}>()

const name = ref('')
const description = ref('')
const rule = ref<ChunkRule>({ ...DEFAULT_CHUNK_RULE })
const submitting = ref(false)
const formError = ref('')

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    name.value = ''
    description.value = ''
    rule.value = { ...DEFAULT_CHUNK_RULE }
    formError.value = ''
  },
)

async function submit(): Promise<void> {
  const trimmed = name.value.trim()
  if (trimmed === '') {
    formError.value = '请填写知识库名称'
    return
  }
  submitting.value = true
  formError.value = ''
  try {
    const created = await knowledgeApi.create({
      name: trimmed,
      description: description.value.trim(),
      chunk_rule: rule.value,
    })
    emit('created', created)
    emit('update:open', false)
  } catch (err) {
    const message = readableError(err)
    formError.value = message
    emit('error', message)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="open"
    title="新建知识库"
    :width="620"
    @update:open="emit('update:open', $event)"
  >
    <label class="field">
      <span class="field__label">知识库名称<span class="field__required">*</span></span>
      <input
        v-model="name"
        type="text"
        maxlength="64"
        placeholder="例如：物流设备运维知识库"
        data-autofocus
      />
      <span class="field__hint">同时作为库目录名（.platform-data\knowledge\&lt;知识库名称&gt;\upload\）</span>
    </label>

    <label class="field">
      <span class="field__label">描述</span>
      <input v-model="description" type="text" maxlength="500" placeholder="可选，一句话说明用途" />
    </label>

    <div class="field">
      <span class="field__label">默认切片规则</span>
      <p class="field__hint">库内文件默认使用该规则，单个文件可单独覆盖。</p>
      <ChunkConfigForm v-model="rule" id-prefix="kb-create" />
    </div>

    <p v-if="formError !== ''" class="form-error" role="alert">{{ formError }}</p>

    <template #footer>
      <button type="button" class="btn" :disabled="submitting" @click="emit('update:open', false)">
        取消
      </button>
      <button type="button" class="btn btn--primary" :disabled="submitting" @click="submit">
        {{ submitting ? '创建中…' : '创建' }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.form-error {
  margin: var(--space-2) 0 0;
  color: var(--color-status-error);
  font-size: var(--font-size-sm);
}
</style>
