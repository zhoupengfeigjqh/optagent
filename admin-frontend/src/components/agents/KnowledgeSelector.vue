<script setup lang="ts">
import { computed } from 'vue'
import type { KnowledgeListItem, KbSearchMode } from '../../api/knowledge-types'
import type { CheckboxOption } from '../common/checkbox-option'
import CheckboxList from '../common/CheckboxList.vue'
import KnowledgeSearchSettings from '../knowledge/KnowledgeSearchSettings.vue'
import { KNOWLEDGE_BASES_MAX } from '../../constants/agent-design'

const props = defineProps<{
  candidates: KnowledgeListItem[]
  bases: string[]
  mode: KbSearchMode
  topK: number
  summaryThreshold: number
  textThreshold: number
}>()

const emit = defineEmits<{
  (e: 'update:bases', value: string[]): void
  (e: 'update:mode', value: KbSearchMode): void
  (e: 'update:topK', value: number): void
  (e: 'update:summaryThreshold', value: number): void
  (e: 'update:textThreshold', value: number): void
}>()

const options = computed<CheckboxOption[]>(() =>
  props.candidates.map((item) => ({
    value: item.name,
    label: item.name,
    description: item.description || undefined,
    badge: item.chunk_count > 0 ? `${item.chunk_count} 片` : undefined,
  })),
)

const known = computed(() => new Set(props.candidates.map((item) => item.name)))
const orphans = computed(() => props.bases.filter((name) => !known.value.has(name)))

function setBases(value: string[]): void {
  if (value.length > KNOWLEDGE_BASES_MAX) return
  emit('update:bases', value)
}
</script>

<template>
  <div class="knowledge-selector">
    <CheckboxList
      legend="挂载的知识库（平台知识库）"
      :options="options"
      :model-value="bases"
      :orphans="orphans"
      search-placeholder="按名称或简介搜索…"
      empty-text="尚无知识库：请先到「知识库管理」创建"
      @update:model-value="setBases"
    />

    <KnowledgeSearchSettings
      :mode="mode"
      :top-k="topK"
      :summary-threshold="summaryThreshold"
      :text-threshold="textThreshold"
      @update:mode="emit('update:mode', $event)"
      @update:top-k="emit('update:topK', $event)"
      @update:summary-threshold="emit('update:summaryThreshold', $event)"
      @update:text-threshold="emit('update:textThreshold', $event)"
    />
  </div>
</template>

<style scoped>
.knowledge-selector {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
