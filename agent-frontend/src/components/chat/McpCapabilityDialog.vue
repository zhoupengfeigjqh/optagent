<script setup lang="ts">
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue'

import type { McpServerRef } from '../../api/types'
import { MCP_CAPABILITY_COPY } from '../../constants/mcp'
import { toMcpCapabilityView } from '../../utils/mcp-capability'
import BaseDialog from '../common/BaseDialog.vue'

const props = defineProps<{
  open: boolean
  server: McpServerRef | null
}>()

const emit = defineEmits<{ close: [] }>()

const viewModel = computed(() => (props.server === null ? null : toMcpCapabilityView(props.server)))
const dialogComp = ref<ComponentPublicInstance | null>(null)
let restoreFocusTo: HTMLElement | null = null

function dialogElement(): HTMLElement | undefined {
  const el = dialogComp.value?.$el
  return el instanceof HTMLElement ? el : undefined
}

function captureFocus(): void {
  restoreFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
}

function focusDialogEntry(): void {
  void nextTick(() => {
    const el = dialogElement()
    const target =
      el?.querySelector<HTMLElement>('.base-dialog__close') ?? el?.querySelector<HTMLElement>('dialog')
    target?.focus?.()
  })
}

function restoreFocus(): void {
  const target = restoreFocusTo
  restoreFocusTo = null
  if (target !== null && document.contains(target)) target.focus()
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      captureFocus()
      focusDialogEntry()
    } else {
      restoreFocus()
    }
  },
  { immediate: true },
)

function handleClose(): void {
  restoreFocus()
  emit('close')
}
</script>

<template>
  <BaseDialog
    ref="dialogComp"
    :open="props.open"
    :title="viewModel?.dialogTitle ?? ''"
    wide
    @close="handleClose"
  >
    <template v-if="viewModel">
      <p class="mcp-cap__intro">{{ viewModel.intro }}</p>
      <p class="mcp-cap__service-name">{{ viewModel.name }}</p>

      <h3 class="mcp-cap__section-title">{{ MCP_CAPABILITY_COPY.sectionTitle }}</h3>
      <p v-if="viewModel.emptyText" class="mcp-cap__empty">{{ viewModel.emptyText }}</p>
      <ul v-else class="mcp-cap__grid" aria-label="工具能力清单">
        <li
          v-for="(tool, index) in viewModel.tools"
          :key="tool.key"
          class="mcp-cap__card"
          :data-accent="(index % 4) + 1"
        >
          <h4 class="mcp-cap__card-title">{{ tool.label }}</h4>
          <p class="mcp-cap__card-desc">{{ tool.description }}</p>
          <div class="mcp-cap__chips">
            <code class="mcp-cap__chip">{{ tool.code }}</code>
          </div>
        </li>
      </ul>

      <dl class="mcp-cap__metrics" aria-label="能力指标">
        <div class="mcp-cap__metric">
          <dt>{{ MCP_CAPABILITY_COPY.metricToolCount }}</dt>
          <dd class="mcp-cap__metric-value">{{ viewModel.toolCountText }}</dd>
          <p v-if="viewModel.toolCountHint" class="mcp-cap__metric-hint">
            {{ viewModel.toolCountHint }}
          </p>
        </div>
        <div class="mcp-cap__metric">
          <dt>{{ MCP_CAPABILITY_COPY.metricStatus }}</dt>
          <dd>
            <span class="mcp-cap__status" :data-tone="viewModel.statusTone">
              <span class="mcp-cap__status-dot" aria-hidden="true" />
              {{ viewModel.statusLabel }}
            </span>
          </dd>
        </div>
        <div class="mcp-cap__metric">
          <dt>{{ MCP_CAPABILITY_COPY.metricTransport }}</dt>
          <dd class="mcp-cap__metric-value">{{ viewModel.transportLabel }}</dd>
        </div>
      </dl>

      <p class="mcp-cap__footer">{{ MCP_CAPABILITY_COPY.footer }}</p>
    </template>
  </BaseDialog>
</template>

<style scoped>
.mcp-cap__intro {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-md);
  overflow-wrap: anywhere;
}

.mcp-cap__service-name {
  margin: var(--space-1) 0 0;
  color: var(--color-text-muted);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xs);
  overflow-wrap: anywhere;
}

.mcp-cap__section-title {
  margin: var(--space-5) 0 var(--space-3);
  font-size: var(--font-size-lg);
  font-weight: 600;
}

.mcp-cap__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.mcp-cap__card {
  --mcp-cap-accent: var(--color-capability-accent-1);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-left: 4px solid var(--mcp-cap-accent);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.mcp-cap__card[data-accent='2'] {
  --mcp-cap-accent: var(--color-capability-accent-2);
}

.mcp-cap__card[data-accent='3'] {
  --mcp-cap-accent: var(--color-capability-accent-3);
}

.mcp-cap__card[data-accent='4'] {
  --mcp-cap-accent: var(--color-capability-accent-4);
}

.mcp-cap__card-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--font-size-md);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.mcp-cap__card-desc {
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  overflow-wrap: anywhere;
}

.mcp-cap__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.mcp-cap__chip {
  display: inline-flex;
  padding: 1px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-bg-muted);
  color: var(--color-text-secondary);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xs);
  overflow-wrap: anywhere;
}

.mcp-cap__empty {
  margin: 0;
  padding: var(--space-5) var(--space-4);
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  text-align: center;
}

.mcp-cap__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-3);
  margin: var(--space-5) 0 0;
  padding: 0;
}

.mcp-cap__metric {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
}

.mcp-cap__metric dt {
  order: 2;
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.mcp-cap__metric dd {
  order: 1;
  margin: 0;
  font-size: var(--font-size-xl);
  font-weight: 700;
  line-height: 1.3;
}

.mcp-cap__metric-value {
  overflow-wrap: anywhere;
}

.mcp-cap__metric-hint {
  order: 3;
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.mcp-cap__status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-md);
  font-weight: 600;
}

.mcp-cap__status-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-status-pending);
}

.mcp-cap__status[data-tone='success'] .mcp-cap__status-dot {
  background: var(--color-status-success);
}

.mcp-cap__status[data-tone='error'] .mcp-cap__status-dot {
  background: var(--color-status-error);
}

.mcp-cap__status[data-tone='pending'] .mcp-cap__status-dot {
  background: var(--color-status-pending);
}

.mcp-cap__status[data-tone='muted'] .mcp-cap__status-dot {
  background: var(--color-text-muted);
}

.mcp-cap__footer {
  margin: var(--space-4) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  text-align: center;
}

@media (max-width: 640px) {
  .mcp-cap__metrics {
    grid-template-columns: 1fr;
  }
}
</style>
