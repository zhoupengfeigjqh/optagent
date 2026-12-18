<script setup lang="ts">
import { computed } from 'vue'

import type { McpConnectionStatus } from '../../api/types'
import { MCP_STATUS_LABEL, capabilityOpenLabel } from '../../constants/mcp'

const props = defineProps<{
  name: string
  status: McpConnectionStatus
  /** 中文名（缺省回退英文服务名），用于可读名称 */
  displayName?: string
}>()

const emit = defineEmits<{ open: [] }>()

/** 未知取值一律按 `unknown` 兜底：宁可显示"未连接"，也不误报为"连接失败" */
const statusLabel = computed(() => MCP_STATUS_LABEL[props.status] ?? MCP_STATUS_LABEL.unknown)
const openLabel = computed(() => {
  const display = (props.displayName ?? '').trim() || props.name
  return capabilityOpenLabel(display)
})
</script>

<template>
  <button
    type="button"
    class="mcp-status-item"
    :class="`mcp-status-item--${status}`"
    aria-haspopup="dialog"
    :aria-label="openLabel"
    @click="emit('open')"
  >
    <span class="mcp-status-item__dot" aria-hidden="true" />
    <span class="mcp-status-item__name">{{ name }}</span>
    <span class="mcp-status-item__status">{{ statusLabel }}</span>
  </button>
</template>

<style scoped>
.mcp-status-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-1);
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--font-size-xs);
  cursor: pointer;
}

.mcp-status-item:hover {
  background: var(--color-bg-subtle);
  color: var(--color-text);
}

.mcp-status-item:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 2px;
}

.mcp-status-item__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-status-pending);
}

.mcp-status-item--connected .mcp-status-item__dot {
  background: var(--color-status-success);
}

.mcp-status-item--failed .mcp-status-item__dot {
  background: var(--color-status-error);
}

.mcp-status-item--connected .mcp-status-item__status {
  color: var(--color-status-success);
}

.mcp-status-item--failed .mcp-status-item__status {
  color: var(--color-status-error);
}

.mcp-status-item--unknown .mcp-status-item__status {
  color: var(--color-status-pending);
}
</style>
