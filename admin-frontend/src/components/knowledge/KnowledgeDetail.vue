<script setup lang="ts">
/**
 * 知识库详情：两个页签「文件列表」「命中测试」，默认文件列表。
 * 页签写入路由 query（`?tab=hit`），刷新后停在原页签。
 */
import { onMounted, ref, watch } from 'vue'
import { knowledgeApi } from '../../api/knowledge'
import type { ChunkRule, KbServiceStatus, KnowledgeDetail } from '../../api/knowledge-types'
import { describeRule, formatTime, readableError } from '../../utils/knowledge'
import TabsNav from '../common/TabsNav.vue'
import ChunkRuleDialog from './ChunkRuleDialog.vue'
import FileListPanel from './FileListPanel.vue'
import HitTestPanel from './HitTestPanel.vue'

const props = defineProps<{ name: string; tab: string | null }>()
const emit = defineEmits<{
  (e: 'navigate', path: string): void
  (e: 'announce', text: string): void
}>()

const TABS = [
  { id: 'files', label: '文件列表' },
  { id: 'hit', label: '命中测试' },
]

const detail = ref<KnowledgeDetail | null>(null)
const status = ref<KbServiceStatus | null>(null)
const loading = ref(false)
const error = ref('')
const activeTab = ref(props.tab === 'hit' ? 'hit' : 'files')

const ruleOpen = ref(false)

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [kb, service] = await Promise.all([
      knowledgeApi.get(props.name),
      knowledgeApi.serviceStatus(),
    ])
    detail.value = kb
    status.value = service
  } catch (err) {
    error.value = readableError(err)
    detail.value = null
  } finally {
    loading.value = false
  }
}

function switchTab(next: string): void {
  activeTab.value = next === 'hit' ? 'hit' : 'files'
  emit('navigate', `/knowledge/${encodeURIComponent(props.name)}?tab=${activeTab.value}`)
}

async function submitKbRule(payload: { rule: ChunkRule; follow: boolean }): Promise<void> {
  try {
    await knowledgeApi.update(props.name, { chunk_rule: payload.rule })
    emit('announce', '知识库默认切片规则已保存（已单独配置规则的文件不受影响）')
    await load()
  } catch (err) {
    emit('announce', `保存切片规则失败：${readableError(err)}`)
  }
}

onMounted(() => void load())
watch(
  () => props.name,
  () => void load(),
)
watch(
  () => props.tab,
  (next) => {
    activeTab.value = next === 'hit' ? 'hit' : 'files'
  },
)
</script>

<template>
  <section class="kb-detail" aria-label="知识库详情">
    <header class="kb-detail__header">
      <button type="button" class="btn" @click="emit('navigate', '/knowledge')">
        ← 返回知识库列表
      </button>
    </header>

    <p v-if="loading && !detail" class="kb-detail__state" role="status">加载中…</p>
    <p v-else-if="error !== ''" class="kb-detail__error" role="alert">{{ error }}</p>

    <template v-else-if="detail">
      <div class="kb-detail__intro">
        <div>
          <h2 class="kb-detail__title">{{ detail.name }}</h2>
          <p class="kb-detail__desc">{{ detail.description || '（无描述）' }}</p>
          <p class="kb-detail__meta">
            默认切片：{{ describeRule(detail.chunk_rule) }} · 文件 {{ detail.file_count }} 个 · 切片
            {{ detail.chunk_count }} 片 · 创建于 {{ formatTime(detail.created_at) }}
          </p>
        </div>
        <button type="button" class="btn" @click="ruleOpen = true">默认切片配置</button>
      </div>

      <ul v-if="status" class="kb-detail__status" aria-label="知识库服务配置状态">
        <li>
          向量/检索服务：
          <strong>{{ status.vector_service_url }}</strong>
        </li>
        <li>
          文档解析服务：
          <strong>{{
            status.parse_service_configured ? '已配置' : '未配置（PDF/图片将标为「待解析」）'
          }}</strong>
        </li>
        <li>
          标签生成：
          <strong>{{ status.llm_configured ? 'LLM' : '本地规则' }}</strong>
        </li>
      </ul>

      <TabsNav
        :tabs="TABS"
        :model-value="activeTab"
        label="知识库详情功能页签"
        @update:model-value="switchTab"
      >
        <FileListPanel
          v-if="activeTab === 'files'"
          :kb-name="detail.name"
          :kb-rule="detail.chunk_rule"
          @announce="emit('announce', $event)"
          @changed="void load()"
        />
        <HitTestPanel v-else :kb-name="detail.name" :total-chunks="detail.chunk_count" />
      </TabsNav>

      <ChunkRuleDialog
        v-model:open="ruleOpen"
        title="默认切片配置"
        :initial="detail.chunk_rule"
        hint="新建文件默认使用该规则；已单独覆盖规则的文件不受影响。修改后需重新启动切片才会生效。"
        @submit="submitKbRule"
      />
    </template>
  </section>
</template>

<style scoped>
.kb-detail__header {
  margin-bottom: var(--space-4);
}

.kb-detail__state {
  padding: var(--space-5);
  text-align: center;
  color: var(--color-text-secondary);
}

.kb-detail__error {
  margin: 0;
  color: var(--color-status-error);
}

.kb-detail__intro {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.kb-detail__title {
  margin: 0;
  font-size: var(--font-size-xl);
}

.kb-detail__desc {
  margin: var(--space-1) 0 0;
  color: var(--color-text-secondary);
}

.kb-detail__meta {
  margin: var(--space-1) 0 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.kb-detail__status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  margin: var(--space-4) 0 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  list-style: none;
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
}
</style>
