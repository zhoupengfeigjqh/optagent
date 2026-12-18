<script setup lang="ts">
/** 知识库卡片列表（复用通用分页卡片容器） */
import type { ErrorInfo } from '../../api/types'
import type { KnowledgeListItem } from '../../api/knowledge-types'
import { describeRule, formatTime } from '../../utils/knowledge'
import EntityCardList from '../common/EntityCardList.vue'

defineProps<{
  items: KnowledgeListItem[]
  total: number
  page: number
  loading: boolean
  error: ErrorInfo | null
}>()

const emit = defineEmits<{
  (e: 'update:page', value: number): void
  (e: 'open', name: string): void
  (e: 'settings', kb: KnowledgeListItem): void
  (e: 'remove', kb: KnowledgeListItem): void
}>()
</script>

<template>
  <EntityCardList
    title="知识库管理"
    :items="items"
    :total="total"
    :page="page"
    :loading="loading"
    :error="error"
    :item-key="(item) => (item as KnowledgeListItem).name"
    empty-title="还没有知识库"
    empty-description="新建一个知识库，上传设备台账、维保记录、操作手册等资料，即可建立检索知识。"
    @update:page="emit('update:page', $event)"
  >
    <template #item="{ item }">
      <article class="card card--kb" :aria-label="`知识库 ${(item as KnowledgeListItem).name}`">
        <p class="card__title">{{ (item as KnowledgeListItem).name }}</p>
        <p class="card__description">
          {{ (item as KnowledgeListItem).description || '（无描述）' }}
        </p>
        <dl class="kb-card__stats">
          <div>
            <dt>文件</dt>
            <dd>{{ (item as KnowledgeListItem).file_count }}</dd>
          </div>
          <div>
            <dt>已切片</dt>
            <dd>{{ (item as KnowledgeListItem).ready_file_count }}</dd>
          </div>
          <div>
            <dt>切片数</dt>
            <dd>{{ (item as KnowledgeListItem).chunk_count }}</dd>
          </div>
        </dl>
        <p class="card__meta">默认切片：{{ describeRule((item as KnowledgeListItem).chunk_rule) }}</p>
        <p class="card__meta">更新：{{ formatTime((item as KnowledgeListItem).updated_at) }}</p>
        <p v-if="(item as KnowledgeListItem).active_task_count > 0" class="card__meta kb-card__busy">
          有 {{ (item as KnowledgeListItem).active_task_count }} 个切片任务进行中
        </p>
        <div class="card__actions">
          <button
            type="button"
            class="btn btn--primary"
            :aria-label="`打开知识库 ${(item as KnowledgeListItem).name}`"
            @click="emit('open', (item as KnowledgeListItem).name)"
          >
            打开
          </button>
          <button type="button" class="btn" @click="emit('settings', item as KnowledgeListItem)">
            切片配置
          </button>
          <button type="button" class="btn btn--danger" @click="emit('remove', item as KnowledgeListItem)">
            删除
          </button>
        </div>
      </article>
    </template>
  </EntityCardList>
</template>

<style scoped>
.kb-card__stats {
  display: flex;
  gap: var(--space-4);
  margin: 0;
}

.kb-card__stats div {
  display: flex;
  flex-direction: column;
}

.kb-card__stats dt {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.kb-card__stats dd {
  margin: 0;
  font-size: var(--font-size-lg);
  font-weight: 600;
}

.kb-card__busy {
  color: var(--color-status-warning);
}
</style>
