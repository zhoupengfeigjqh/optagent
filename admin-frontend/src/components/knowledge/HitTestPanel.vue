<script setup lang="ts">
/** 命中测试：输入测试字符，选择检索方式（默认混合检索）查看命中切片 */
import { ref } from 'vue'
import { knowledgeApi } from '../../api/knowledge'
import type { KbSearchMode, KbSearchResult } from '../../api/knowledge-types'
import { SEARCH_MODE_OPTIONS, readableError, searchModeLabel } from '../../utils/knowledge'

const props = defineProps<{ kbName: string; totalChunks: number }>()

const query = ref('')
const mode = ref<KbSearchMode>('hybrid')
const loading = ref(false)
const error = ref('')
const result = ref<KbSearchResult | null>(null)

async function submit(): Promise<void> {
  const text = query.value.trim()
  if (text === '') {
    error.value = '请输入测试字符'
    return
  }
  loading.value = true
  error.value = ''
  try {
    result.value = await knowledgeApi.search(props.kbName, { query: text, mode: mode.value, top_k: 5 })
  } catch (err) {
    error.value = readableError(err)
    result.value = null
  } finally {
    loading.value = false
  }
}

function formatScore(hit: { score: number }): string {
  return hit.score.toFixed(4)
}
</script>

<template>
  <section class="hit-test" aria-label="命中测试">
    <label class="field">
      <span class="field__label">测试字符</span>
      <textarea
        v-model="query"
        rows="3"
        maxlength="1000"
        placeholder="输入要测试的查询，例如：电机过热怎么处理"
        @keydown.ctrl.enter="submit"
      ></textarea>
      <span class="field__hint">
        当前知识库已切片 {{ totalChunks }} 片；Ctrl + Enter 快速提交
      </span>
    </label>

    <fieldset class="hit-test__modes">
      <legend class="field__label">检索方式</legend>
      <label v-for="option in SEARCH_MODE_OPTIONS" :key="option.id" class="hit-test__mode">
        <input v-model="mode" type="radio" name="search-mode" :value="option.id" />
        <span class="hit-test__mode-text">
          <span class="hit-test__mode-label">{{ option.label }}</span>
          <span class="hit-test__mode-hint">{{ option.hint }}</span>
        </span>
      </label>
    </fieldset>

    <div class="hit-test__actions">
      <button type="button" class="btn btn--primary" :disabled="loading" @click="submit">
        {{ loading ? '检索中…' : '开始命中测试' }}
      </button>
    </div>

    <p v-if="error !== ''" class="hit-test__error" role="alert">{{ error }}</p>

    <div v-if="result" class="hit-test__result">
      <p class="hit-test__meta">
        方式：{{ searchModeLabel(result.mode) }} · 引擎：{{
          result.engine === 'external' ? '外部向量服务' : '本地兜底引擎'
        }}
        · 耗时 {{ result.elapsed_ms }} ms · 命中 {{ result.hits.length }} 条
      </p>
      <p v-if="result.note !== ''" class="hit-test__note">{{ result.note }}</p>
      <p v-if="result.degraded" class="hit-test__warn">外部检索服务不可用，已降级到本地引擎</p>

      <p v-if="result.hits.length === 0" class="hit-test__empty">
        没有命中结果：可尝试换关键词、降低相似度阈值，或确认文件已完成切片。
      </p>

      <ol v-else class="hit-test__hits">
        <li v-for="hit in result.hits" :key="`${hit.file_id}#${hit.chunk_index}`" class="hit-card">
          <header class="hit-card__header">
            <span class="hit-card__source">{{ hit.file_name }} · 切片 #{{ hit.chunk_index }}</span>
            <span class="hit-card__score">得分 {{ formatScore(hit) }}</span>
          </header>
          <p class="hit-card__breakdown">
            <span v-if="hit.keyword_score !== undefined">关键词分 {{ hit.keyword_score }}</span>
            <span v-if="hit.vector_score !== undefined">
              向量分 {{ hit.vector_score }}（{{
                hit.vector_path === 'summary' ? '命中摘要' : '命中切片'
              }}）
            </span>
          </p>
          <p v-if="hit.summary !== ''" class="hit-card__summary">摘要：{{ hit.summary }}</p>
          <p v-if="hit.keywords.length > 0" class="hit-card__keywords">
            <span class="hit-card__label">关键词</span>
            <span v-for="word in hit.keywords" :key="word" class="chip">{{ word }}</span>
          </p>
          <details v-if="hit.questions.length > 0" class="hit-card__questions">
            <summary>预定义问题（{{ hit.questions.length }}）</summary>
            <ul>
              <li v-for="question in hit.questions" :key="question">{{ question }}</li>
            </ul>
          </details>
          <pre class="hit-card__text">{{ hit.text }}</pre>
        </li>
      </ol>
    </div>
  </section>
</template>

<style scoped>
.hit-test__modes {
  margin: 0 0 var(--space-3);
  padding: 0;
  border: none;
}

.hit-test__mode {
  display: inline-flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin: var(--space-2) var(--space-3) 0 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  cursor: pointer;
}

.hit-test__mode:has(input:checked) {
  border-color: var(--color-primary);
  background: var(--color-primary-subtle);
}

.hit-test__mode-text {
  display: flex;
  flex-direction: column;
}

.hit-test__mode-label {
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.hit-test__mode-hint {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.hit-test__actions {
  display: flex;
  justify-content: flex-end;
}

.hit-test__error {
  margin: var(--space-3) 0 0;
  color: var(--color-status-error);
}

.hit-test__result {
  margin-top: var(--space-4);
}

.hit-test__meta {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.hit-test__note {
  margin: var(--space-1) 0 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.hit-test__warn {
  margin: var(--space-1) 0 0;
  font-size: var(--font-size-xs);
  color: var(--color-status-warning);
}

.hit-test__empty {
  margin: var(--space-4) 0 0;
  padding: var(--space-4);
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-md);
  color: var(--color-text-secondary);
}

.hit-test__hits {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: var(--space-3) 0 0;
  padding: 0;
  list-style: none;
}

.hit-card {
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.hit-card__header {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
}

.hit-card__source {
  font-weight: 600;
}

.hit-card__score {
  font-size: var(--font-size-sm);
  color: var(--color-primary);
  white-space: nowrap;
}

.hit-card__breakdown {
  display: flex;
  gap: var(--space-3);
  margin: var(--space-1) 0 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.hit-card__summary {
  margin: var(--space-2) 0 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.hit-card__keywords {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  margin: var(--space-2) 0 0;
}

.hit-card__label {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.chip {
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-bg-muted);
  font-size: var(--font-size-xs);
}

.hit-card__questions {
  margin-top: var(--space-2);
  font-size: var(--font-size-sm);
}

.hit-card__questions ul {
  margin: var(--space-1) 0 0;
  padding-left: var(--space-5);
}

.hit-card__text {
  margin: var(--space-2) 0 0;
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  font-family: var(--font-family-base);
  font-size: var(--font-size-sm);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
