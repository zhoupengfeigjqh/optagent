<script setup lang="ts">
/**
 * 知识库管理功能区：列表（新建 / 切片配置 / 删除）与详情（文件列表 + 命中测试）。
 */
import { onMounted, ref, watch } from 'vue'
import { knowledgeApi } from '../../api/knowledge'
import type { ChunkRule, KnowledgeListItem } from '../../api/knowledge-types'
import type { Paged } from '../../api/types'
import { readableError } from '../../utils/knowledge'
import ConfirmDialog from '../common/ConfirmDialog.vue'
import ChunkRuleDialog from './ChunkRuleDialog.vue'
import CreateKnowledgeDialog from './CreateKnowledgeDialog.vue'
import KnowledgeCardList from './KnowledgeCardList.vue'
import KnowledgeDetail from './KnowledgeDetail.vue'

const props = defineProps<{ detail: string | null; tab: string | null }>()
const emit = defineEmits<{
  (e: 'navigate', path: string): void
  (e: 'announce', text: string): void
}>()

const page = ref(1)
const list = ref<Paged<KnowledgeListItem> | null>(null)
const loading = ref(false)
const error = ref<unknown>(null)

const createOpen = ref(false)
const ruleOpen = ref(false)
const ruleTarget = ref<KnowledgeListItem | null>(null)
const removeOpen = ref(false)
const removeTarget = ref<KnowledgeListItem | null>(null)

async function loadList(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    list.value = await knowledgeApi.list(page.value)
  } catch (err) {
    error.value = err
  } finally {
    loading.value = false
  }
}

function openRule(kb: KnowledgeListItem): void {
  ruleTarget.value = kb
  ruleOpen.value = true
}

async function submitRule(payload: { rule: ChunkRule }): Promise<void> {
  const target = ruleTarget.value
  if (!target) return
  try {
    await knowledgeApi.update(target.name, { chunk_rule: payload.rule })
    emit('announce', `知识库「${target.name}」默认切片规则已保存`)
    await loadList()
  } catch (err) {
    emit('announce', `保存切片规则失败：${readableError(err)}`)
  }
}

function askRemove(kb: KnowledgeListItem): void {
  removeTarget.value = kb
  removeOpen.value = true
}

async function confirmRemove(): Promise<void> {
  const target = removeTarget.value
  if (!target) return
  try {
    await knowledgeApi.remove(target.name)
    emit('announce', `知识库「${target.name}」已删除`)
  } catch (err) {
    emit('announce', `删除失败：${readableError(err)}`)
  }
  removeTarget.value = null
  await loadList()
}

onMounted(() => void loadList())
watch(
  () => props.detail,
  (name) => {
    if (!name) void loadList()
  },
)
</script>

<template>
  <section class="knowledge-area">
    <KnowledgeDetail
      v-if="detail"
      :name="detail"
      :tab="tab"
      @navigate="emit('navigate', $event)"
      @announce="emit('announce', $event)"
    />

    <template v-else>
      <div class="knowledge-area__toolbar">
        <button type="button" class="btn btn--primary" @click="createOpen = true">新建知识库</button>
      </div>

      <KnowledgeCardList
        :items="list?.items ?? []"
        :total="list?.total ?? 0"
        :page="page"
        :loading="loading"
        :error="error as never"
        @update:page="
          (next) => {
            page = next
            void loadList()
          }
        "
        @open="(name) => emit('navigate', `/knowledge/${encodeURIComponent(name)}`)"
        @settings="openRule"
        @remove="askRemove"
      />

      <CreateKnowledgeDialog
        v-model:open="createOpen"
        @created="
          (kb) => {
            emit('announce', `知识库「${kb.name}」已创建`)
            void loadList()
          }
        "
        @error="(message) => emit('announce', message)"
      />

      <ChunkRuleDialog
        v-model:open="ruleOpen"
        :title="`默认切片配置 · ${ruleTarget?.name ?? ''}`"
        :initial="ruleTarget?.chunk_rule ?? { mode: 'token', max_tokens: 300, overlap: 50, separator: '\\n\\n', min_tokens: 10 }"
        hint="修改后需重新启动切片才会生效。"
        @submit="submitRule"
      />

      <ConfirmDialog
        v-model:open="removeOpen"
        title="删除知识库"
        :message="`确认删除知识库「${removeTarget?.name ?? ''}」？其下全部文件、切片与上传目录都会被删除，且不可恢复。`"
        confirm-label="删除"
        danger
        @confirm="confirmRemove"
      />
    </template>
  </section>
</template>

<style scoped>
.knowledge-area__toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: var(--space-4);
}
</style>
