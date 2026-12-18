<script setup lang="ts">
/** 查看某个文件的切片结果：每片的文本、关键词、摘要、预定义问题 */
import { ref, watch } from 'vue'
import { knowledgeApi } from '../../api/knowledge'
import type { KbFileDetail } from '../../api/knowledge-types'
import { describeRule, formatTime, readableError } from '../../utils/knowledge'
import BaseDialog from '../common/BaseDialog.vue'

const props = defineProps<{
  open: boolean
  kbName: string
  fileId: string | null
}>()

const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()

const detail = ref<KbFileDetail | null>(null)
const loading = ref(false)
const error = ref('')

async function load(): Promise<void> {
  if (props.fileId === null) return
  loading.value = true
  error.value = ''
  detail.value = null
  try {
    detail.value = await knowledgeApi.getFile(props.kbName, props.fileId)
  } catch (err) {
    error.value = readableError(err)
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.open, props.fileId] as const,
  ([isOpen]) => {
    if (isOpen) void load()
  },
  { immediate: true },
)
</script>

<template>
  <BaseDialog
    :open="open"
    :title="detail ? `切片结果 · ${detail.file.name}` : '切片结果'"
    :width="880"
    @update:open="emit('update:open', $event)"
  >
    <p v-if="loading" class="chunks__state" role="status">加载切片中…</p>
    <p v-else-if="error !== ''" class="chunks__error" role="alert">{{ error }}</p>

    <template v-else-if="detail">
      <p class="chunks__meta">
        共 {{ detail.chunks.length }} 片 · 规则：{{ describeRule(detail.effective_rule) }}（{{
          detail.rule_source === 'file' ? '单文件覆盖' : '跟随知识库默认'
        }}）<template v-if="detail.labeled_by">
          · 标签：{{ detail.labeled_by === 'llm' ? 'LLM 生成' : '本地规则' }}</template
        ><template v-if="detail.generated_at"> · 生成于 {{ formatTime(detail.generated_at) }}</template>
      </p>

      <p v-if="detail.chunks.length === 0" class="chunks__state">该文件还没有切片结果，请先启动切片。</p>

      <ol v-else class="chunks__list">
        <li v-for="chunk in detail.chunks" :key="chunk.index" class="chunk">
          <header class="chunk__header">
            <span class="chunk__index">#{{ chunk.index }}</span>
            <span class="chunk__tokens">{{ chunk.tokens }} token</span>
          </header>

          <p v-if="chunk.summary !== ''" class="chunk__summary">摘要：{{ chunk.summary }}</p>

          <p v-if="chunk.keywords.length > 0" class="chunk__keywords">
            <span class="chunk__label">关键词</span>
            <span v-for="word in chunk.keywords" :key="word" class="chip">{{ word }}</span>
          </p>

          <details v-if="chunk.questions.length > 0" class="chunk__questions">
            <summary>预定义问题（{{ chunk.questions.length }}）</summary>
            <ul>
              <li v-for="question in chunk.questions" :key="question">{{ question }}</li>
            </ul>
          </details>

          <pre class="chunk__text">{{ chunk.text }}</pre>
        </li>
      </ol>
    </template>

    <template #footer>
      <button type="button" class="btn" data-autofocus @click="emit('update:open', false)">关闭</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.chunks__state {
  padding: var(--space-5);
  text-align: center;
  color: var(--color-text-secondary);
}

.chunks__error {
  margin: 0;
  color: var(--color-status-error);
}

.chunks__meta {
  margin: 0 0 var(--space-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.chunks__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-height: 60vh;
  margin: 0;
  padding: 0 var(--space-1) 0 0;
  overflow-y: auto;
  list-style: none;
}

.chunk {
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.chunk__header {
  display: flex;
  justify-content: space-between;
  font-size: var(--font-size-sm);
}

.chunk__index {
  font-weight: 600;
}

.chunk__tokens {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.chunk__summary {
  margin: var(--space-2) 0 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.chunk__keywords {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
}

.chunk__label {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.chip {
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-bg-muted);
  font-size: var(--font-size-xs);
}

.chunk__questions {
  margin-top: var(--space-2);
  font-size: var(--font-size-sm);
}

.chunk__questions ul {
  margin: var(--space-1) 0 0;
  padding-left: var(--space-5);
}

.chunk__text {
  margin: var(--space-2) 0 0;
  padding: var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  font-family: var(--font-family-base);
  font-size: var(--font-size-sm);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
