<script setup lang="ts">
/**
 * 知识库详情 · 文件列表页签：
 * 上传文件 → 配置切片规则 → 启动切片（后台异步）→ 查看切片结果。
 * 有文件处于排队/切片中时每 1.5s 轮询刷新状态与切片数。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { knowledgeApi } from '../../api/knowledge'
import type { ChunkRule, KbFile } from '../../api/knowledge-types'
import {
  ACCEPT_EXTENSIONS,
  formatBytes,
  formatTime,
  isBusyStatus,
  readableError,
} from '../../utils/knowledge'
import ConfirmDialog from '../common/ConfirmDialog.vue'
import StatusBadge from '../common/StatusBadge.vue'
import ChunkRuleDialog from './ChunkRuleDialog.vue'
import FileChunksDialog from './FileChunksDialog.vue'

const props = defineProps<{
  kbName: string
  kbRule: ChunkRule
}>()

const emit = defineEmits<{
  (e: 'announce', text: string): void
  (e: 'changed'): void
}>()

const files = ref<KbFile[]>([])
const loading = ref(false)
const error = ref<unknown>(null)
const uploadBusy = ref(false)
const uploadingName = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
let pollTimer: ReturnType<typeof setTimeout> | undefined

const ruleOpen = ref(false)
const ruleTarget = ref<KbFile | null>(null)
const chunksOpen = ref(false)
const chunksTarget = ref<KbFile | null>(null)
const removeOpen = ref(false)
const removeTarget = ref<KbFile | null>(null)

async function loadFiles(showLoading = true): Promise<void> {
  if (showLoading) loading.value = true
  error.value = null
  try {
    const response = await knowledgeApi.listFiles(props.kbName)
    files.value = response.items
  } catch (err) {
    error.value = err
  } finally {
    loading.value = false
  }
  schedulePoll()
}

function schedulePoll(): void {
  if (pollTimer !== undefined) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
  if (!files.value.some((item) => isBusyStatus(item.status))) return
  pollTimer = setTimeout(() => {
    void loadFiles(false)
    emit('changed')
  }, 1500)
}

function pickFiles(): void {
  fileInput.value?.click()
}

async function onPick(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const selected = input.files ? Array.from(input.files) : []
  input.value = ''
  if (selected.length === 0) return

  uploadBusy.value = true
  const uploaded: string[] = []
  const failed: string[] = []
  for (const file of selected) {
    uploadingName.value = file.name
    try {
      await knowledgeApi.uploadFile(props.kbName, file)
      uploaded.push(file.name)
    } catch (err) {
      failed.push(`${file.name}（${readableError(err)}）`)
    }
  }
  uploadBusy.value = false
  uploadingName.value = ''

  if (uploaded.length > 0)
    emit('announce', `已上传 ${uploaded.length} 个文件：${uploaded.join('、')}`)
  if (failed.length > 0) emit('announce', `上传失败：${failed.join('；')}`)
  await loadFiles()
  emit('changed')
}

async function startSlice(file: KbFile): Promise<void> {
  try {
    await knowledgeApi.sliceFile(props.kbName, file.id)
    emit('announce', `已提交切片任务：${file.name}（后台排队处理）`)
    await loadFiles(false)
    emit('changed')
  } catch (err) {
    emit('announce', `启动切片失败：${readableError(err)}`)
  }
}

function openRule(file: KbFile): void {
  ruleTarget.value = file
  ruleOpen.value = true
}

async function submitRule(payload: { rule: ChunkRule; follow: boolean }): Promise<void> {
  const target = ruleTarget.value
  if (!target) return
  try {
    await knowledgeApi.updateFileRule(props.kbName, target.id, payload.follow ? null : payload.rule)
    emit(
      'announce',
      payload.follow
        ? `${target.name} 已改为跟随知识库默认切片规则`
        : `${target.name} 切片规则已保存`,
    )
    await loadFiles(false)
    emit('changed')
  } catch (err) {
    emit('announce', `保存切片规则失败：${readableError(err)}`)
  }
}

function openChunks(file: KbFile): void {
  chunksTarget.value = file
  chunksOpen.value = true
}

function askRemove(file: KbFile): void {
  removeTarget.value = file
  removeOpen.value = true
}

async function confirmRemove(): Promise<void> {
  const target = removeTarget.value
  if (!target) return
  try {
    await knowledgeApi.deleteFile(props.kbName, target.id)
    emit('announce', `已删除文件：${target.name}`)
  } catch (err) {
    emit('announce', `删除失败：${readableError(err)}`)
  }
  removeTarget.value = null
  await loadFiles(false)
  emit('changed')
}

function canSlice(file: KbFile): boolean {
  return !isBusyStatus(file.status)
}

onMounted(() => void loadFiles())
onBeforeUnmount(() => {
  if (pollTimer !== undefined) clearTimeout(pollTimer)
})
watch(
  () => props.kbName,
  () => void loadFiles(),
)
</script>

<template>
  <section class="file-panel" aria-label="文件列表">
    <div class="file-panel__toolbar">
      <p class="file-panel__location">
        <span class="file-panel__hint"
          >本知识库支持图片 / PDF / Word / Excel / PPT / HTML / TXT，单文件 ≤ 5MB</span
        >
      </p>
      <input
        ref="fileInput"
        class="visually-hidden"
        type="file"
        multiple
        :accept="ACCEPT_EXTENSIONS"
        aria-label="选择要上传的文件"
        @change="onPick"
      />
      <button type="button" class="btn btn--primary" :disabled="uploadBusy" @click="pickFiles">
        {{ uploadBusy ? `上传中：${uploadingName}…` : '上传文件' }}
      </button>
    </div>

    <p v-if="loading" class="file-panel__state" role="status">加载文件列表…</p>
    <p v-else-if="error" class="file-panel__error" role="alert">{{ readableError(error) }}</p>
    <p v-else-if="files.length === 0" class="file-panel__state">
      还没有文件：点击右上角「上传文件」添加资料（可一次多选）。
    </p>

    <table v-else class="file-table">
      <caption class="visually-hidden">
        知识库文件列表
      </caption>
      <thead>
        <tr>
          <th scope="col">文件名</th>
          <th scope="col">类型 / 大小</th>
          <th scope="col">状态</th>
          <th scope="col">切片数</th>
          <th scope="col">上传时间</th>
          <th scope="col">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="file in files" :key="file.id">
          <td>
            <p class="file-table__name">{{ file.name }}</p>
            <p v-if="file.note !== ''" class="file-table__note">{{ file.note }}</p>
            <p v-if="file.rule_override" class="file-table__note">已单独覆盖切片规则</p>
          </td>
          <td class="file-table__meta">
            <div>{{ file.ext.toUpperCase() }}</div>
            <div>{{ formatBytes(file.size) }}</div>
          </td>
          <td>
            <StatusBadge :status="file.status" />
          </td>
          <td>{{ file.chunk_count }}</td>
          <td class="file-table__meta">{{ formatTime(file.uploaded_at) }}</td>
          <td>
            <div class="file-table__actions">
              <button
                type="button"
                class="btn"
                :disabled="!canSlice(file)"
                @click="startSlice(file)"
              >
                {{ file.status === 'ready' ? '重新切片' : '启动切片' }}
              </button>
              <button type="button" class="btn" @click="openChunks(file)">查看切片</button>
              <button type="button" class="btn" @click="openRule(file)">切片配置</button>
              <button type="button" class="btn btn--danger" @click="askRemove(file)">删除</button>
            </div>
          </td>
        </tr>
      </tbody>
    </table>

    <ChunkRuleDialog
      v-model:open="ruleOpen"
      :title="`切片配置 · ${ruleTarget?.name ?? ''}`"
      :initial="ruleTarget?.rule_override ?? kbRule"
      :following="ruleTarget?.rule_override === null"
      allow-follow
      hint="未覆盖时使用知识库默认切片规则；修改后需重新「启动切片」才会生效。"
      @submit="submitRule"
    />

    <FileChunksDialog
      v-model:open="chunksOpen"
      :kb-name="kbName"
      :file-id="chunksTarget?.id ?? null"
    />

    <ConfirmDialog
      v-model:open="removeOpen"
      title="删除文件"
      :message="`确认删除文件「${removeTarget?.name ?? ''}」？该文件的切片与向量也会一并删除，磁盘上的原文件将被移除。`"
      confirm-label="删除"
      danger
      @confirm="confirmRemove"
    />
  </section>
</template>

<style scoped>
.file-panel__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.file-panel__location {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}

.file-panel__hint {
  margin-left: var(--space-2);
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.file-panel__state {
  padding: var(--space-5);
  text-align: center;
  color: var(--color-text-secondary);
}

.file-panel__error {
  margin: 0;
  color: var(--color-status-error);
}

.file-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-sm);
}

.file-table th,
.file-table td {
  padding: var(--space-2) var(--space-2);
  border-bottom: 1px solid var(--color-border);
  text-align: left;
  vertical-align: top;
}

.file-table th {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  font-weight: 600;
  white-space: nowrap;
}

.file-table__name {
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.file-table__note {
  margin: 2px 0 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.file-table__meta {
  color: var(--color-text-secondary);
  white-space: nowrap;
}

.file-table__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  min-width: 220px;
}
</style>
