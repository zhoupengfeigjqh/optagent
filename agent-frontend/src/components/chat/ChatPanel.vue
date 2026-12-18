<script setup lang="ts">
/**
 * 聊天区（T042）
 *
 * 中栏容器：头部 + 搜索栏 + 消息列表 + 输入区 + 浮层（上传 / `@` 引用 / 工作空间 / 数字人）。
 * - `expanded=false` 时输入区垂直居中、消息列表不渲染（初始入口，FR-003/FR-004）
 * - 全部接线（事件编排、UI 开关、生命周期）集中在 `useChatPanel()`，
 *   本组件只负责 props 相关的布局派生与渲染（宪章原则二：单文件 ≤500 行）
 */
import { computed, watch } from 'vue'

import type { AgentStarter } from '../../api/types'
import { useChatPanel } from '../../composables/useChatPanel'
import { useChatEscape } from '../../composables/useChatEscape'
import { useMcpCapabilityDialog } from '../../composables/useMcpCapabilityDialog'
import { canSendContent } from '../../utils/can-send'
import { EMPTY_DATA_HINT_TEXT } from '../../utils/empty-data-hint'
import { toUserMessage } from '../../utils/error-message'
import ConfirmDialog from '../common/ConfirmDialog.vue'
import ErrorNotice from '../common/ErrorNotice.vue'
import ScheduleEntryButton from '../schedule/ScheduleEntryButton.vue'
import AgentPanel from './AgentPanel.vue'
import ChatHeader from './ChatHeader.vue'
import McpCapabilityDialog from './McpCapabilityDialog.vue'
import ChatHero from './ChatHero.vue'
import Composer from './Composer.vue'
import ComposerToolbar from './ComposerToolbar.vue'
import MentionPicker from './MentionPicker.vue'
import MentionPopup from './MentionPopup.vue'
import InteractionDialog from './InteractionDialog.vue'
import IntentClarifyDialog from './IntentClarifyDialog.vue'
import MessageList from './MessageList.vue'
import PlanProgressBar from './PlanProgressBar.vue'
import ProducedBell from './ProducedBell.vue'
import SkillPicker from './SkillPicker.vue'
import SessionSearch from './SessionSearch.vue'
import TermNormalizeDialog from './TermNormalizeDialog.vue'
import TurnRecoveryNotice from './TurnRecoveryNotice.vue'
import UploadHintBubble from './UploadHintBubble.vue'
import UploadMenu from './UploadMenu.vue'

const props = withDefaults(
  defineProps<{
    /** 是否展开为完整对话布局 */
    expanded?: boolean
  }>(),
  { expanded: false },
)

const {
  chat,
  threads,
  search,
  models,
  uploads,
  mention,
  skill,
  workspace,
  emptyHint,
  agents,
  uploadOpen,
  agentPanelOpen,
  workspaceOpen,
  streaming,
  isFailed,
  errorInfo,
  sending,
  preparing,
  preparingHint,
  hasMessages,
  pendingUserMessage,
  pendingInteraction,
  interactionError,
  onSubmitInteraction,
  onRejectInteraction,
  // 031：意图澄清（与 HITL 并列的另一类弹窗）
  pendingClarification,
  clarificationRemainingSeconds,
  clarificationError,
  onSubmitClarification,
  onSkipClarification,
  onSend,
  onStop,
  onRegenerate,
  onRetryTurn,
  onRetryFailedRun,
  nextSteps,
  pendingSuggestion,
  suggestionSending,
  onPickNextStep,
  onCancelSuggestion,
  onConfirmSuggestion,
  // 018：术语替换确认弹窗（状态 + 两个出口）
  pendingTerm,
  termSending,
  onUseReplacement,
  onKeepOriginal,
  onLoadMore,
  onFeedback,
  onToggleThinking,
  onSelectModel,
  onToggleUpload,
  onCloseUpload,
  onPickFiles,
  onPasteFiles,
  onRetryUpload,
  onToggleSearch,
  onToggleWorkspace,
  onSearchKeyword,
  onOpenAgentPanel,
  onCloseAgentPanel,
  onSwitchAgent,
  onOpenLink,
  onOpenFile,
  onOpenView,
  onUpdateDraft,
  onSendFromToolbar,
  onInputText,
  onPickSpace,
  onPickDir,
  onPickFile,
  onConfirmMention,
  onMentionKey,
  onRemoveReference,
  // 2026-11-07：`/技能名` 的选择与落字（接线在 `useSkillComposer`）
  onPickSkill,
  onConfirmSkill,
  onSkillKey,
  onRemoveSkill,
  // 015：定时任务设置页的开合状态（入口按钮在本组件，覆盖层由 `WorkbenchView` 渲染）
  schedule,
  // 034：刷新后本端未接流的两态（进行中 / 未完成）
  runningWithoutStream,
  unfinishedTurn,
  cancelling,
  onStopRecovery,
  onRetryUnfinished,
  onCancelUnfinished,
} = useChatPanel()

/**
 * 是否渲染消息列表。
 * 除 `expanded` 与历史消息外，本轮已开始（首轮尚未落盘）也应下移入口（FR-004）。
 */
const showList = computed(() => props.expanded || hasMessages.value || streaming.value !== null)

/**
 * 工具栏「发送」是否可用：与 `Composer` 的 Enter 判据**同源**（`utils/can-send.ts`）。
 *
 * 2026-11-20 收敛：此前这里用 `chat.canSend`（只看草稿非空、不剥 `/技能名`），
 * 导致"只选技能不写正文"时按钮可点、点下去只得到「请输入消息内容」。
 */
const toolbarCanSend = computed(
  () =>
    canSendContent(chat.draft.value, skill.selected.value, mention.references.value.length) &&
    !sending.value &&
    !preparing.value &&
    // 034 v1.4：上一轮未生成回复时只能「重试」或「取消」，工具栏发送同源禁掉
    unfinishedTurn.value === null,
)



/* ---------- 首屏引导（004） ---------- */

/** 当前数字人的首屏欢迎语；旧版 SOUL 无结构化数据时为空 → 退回原空状态文案 */
const heroWelcome = computed(() => agents.currentAgent.value?.welcome ?? '')

/** 问题卡片：全部平铺展示，点击即发起一轮对话 */
const heroStarters = computed<AgentStarter[]>(() => agents.currentAgent.value?.starters ?? [])

const agentSelected = computed(() => agents.currentAgent.value !== null)
const agentAccessState = computed(() => agents.accessState.value)
const agentAccessBlocked = computed(
  () => agentAccessState.value === 'blocked' || agentAccessState.value === 'error',
)
const agentAccessMessage = computed(() => {
  if (agentAccessState.value === 'error') return toUserMessage(agents.error.value)
  return '当前账号尚未绑定数字人，暂时无法使用对话、文件空间和定时任务等功能。请联系管理员绑定后再试。'
})

/**
 * 陈旧的数字人上下文（已被移除/不再对该用户可用）→ 在**既有错误提示位**补一句
 * "现在还能选谁"（009 FR-032/052；不新增控件）。
 *
 * 候选清单可能尚未加载（面板没打开过），此时先触发一次加载；文案在清单到位后自然补全。
 */
const degradedAgentHint = computed(() => {
  if (errorInfo.value?.code !== 'AGENT_NOT_AVAILABLE') return null
  const names = agents.candidates.value.map((item) => item.agent_name)
  return names.length > 0 ? `可切换的数字人：${names.join('、')}` : '请重新选择数字人'
})

watch(
  () => errorInfo.value?.code,
  (code) => {
    if (code === 'AGENT_NOT_AVAILABLE') void agents.loadCandidates()
  },
)

/**
 * 点击问题卡片 = 发起一轮对话。
 *
 * 正文只发问题本身（用户气泡保持干净）；关联工具的引导随 `guidance` 走
 * **请求级隐藏通道**——不落盘、不进历史，只在那一轮的系统提示词里出现。
 * 未选数字人或本轮进行中时不响应（未选数字人的提示由 `threads.create()` 兜底）。
 */
function onStarterClick(starter: AgentStarter): void {
  // 034 v1.4：首屏卡片同样是发送入口，未完成态一律不响应
  if (!agentSelected.value || streaming.value !== null || unfinishedTurn.value !== null) return
  void onSend({
    content: starter.prompt,
    attachments: [],
    ...(starter.guidance ? { guidance: starter.guidance } : {}),
    // 013：首屏问题实例卡片跳过意图聚焦（FR-043）。016 起下一步卡片**不再**跳过，两者已不同口径
    skipIntentFocus: true,
  })
}

/* ---------- Esc：中断本轮（2026-10-16；031 抽为独立 composable） ---------- */

useChatEscape({
  mentionOpen: () => mention.open.value,
  skillOpen: () => skill.open.value,
  searchOpen: () => search.isOpen.value,
  sending: () => sending.value,
  onStop,
})

/* ---------- 037：MCP 能力全景弹窗（唯一弹出实例，聊天头部与数字人弹窗两处入口共用） ---------- */

const {
  activeServer: activeMcpServer,
  openFromSnapshot: openMcpCapability,
  openFromAgentPanel: openMcpFromAgentPanel,
  close: closeMcpCapability,
} = useMcpCapabilityDialog({
  // 037：弹窗打开期间 SSE / 预热推送的新快照就地刷新当前数字人的服务内容
  liveServers: () => agents.mcpServers.value,
})

function onAgentPanelMcp(agentName: string, server: Parameters<typeof openMcpFromAgentPanel>[1]): void {
  openMcpFromAgentPanel(
    agentName,
    server,
    agents.currentAgent.value?.agent_name ?? null,
    agents.mcpServers.value,
  )
}
</script>

<template>
  <section class="chat-panel">
    <!-- 头部：账号菜单 + 数字人名称 + MCP 状态 + 右上角按钮位（US6） -->
    <ChatHeader
      :agent="agents.currentAgent.value"
      :mcp-servers="agents.mcpServers.value"
      :search-open="search.isOpen.value"
      :workspace-open="workspaceOpen"
      :actions-disabled="agentAccessState !== 'ready'"
      :agent-switch-enabled="agentAccessState === 'ready'"
      @toggle-search="onToggleSearch"
      @toggle-workspace="onToggleWorkspace"
      @open-agent="onOpenAgentPanel"
      @select-mcp="openMcpCapability"
    >
      <!-- 后台产出铃铛（R11）：自带数据与面板，故不走上面对动作位的 toggle / open 通道 -->
      <template #actions-extra>
        <!-- 015：定时任务入口放在铃铛之前（次级入口，先于"产出提醒"） -->
        <ScheduleEntryButton
          :open="schedule.panelOpen.value"
          :disabled="!agentSelected"
          disabled-reason="请先选择数字人"
          @open="schedule.openPanel()"
        />
        <ProducedBell @open-view="onOpenView" />
      </template>
    </ChatHeader>

    <p
      v-if="agentAccessState === 'idle' || agentAccessState === 'loading'"
      class="chat-panel__access-loading"
      role="status"
    >
      正在加载可用数字人…
    </p>

    <section v-else-if="agentAccessBlocked" class="chat-panel__blocked" role="alert">
      <h2>{{ agentAccessState === 'error' ? '数字人加载失败' : '暂无可用数字人' }}</h2>
      <p>{{ agentAccessMessage }}</p>
    </section>

    <template v-else>
      <!-- 会话内搜索栏（US8）：命中高亮由 MessageContent 经 segments 统一渲染 -->
      <SessionSearch
        :open="search.isOpen.value"
        :keyword="search.keyword.value"
        :total="search.total.value"
        :active-index="search.activeIndex.value"
        @update:keyword="onSearchKeyword"
        @next="search.next"
        @close="search.close"
      />

      <div v-if="showList" class="chat-panel__body">
        <MessageList
          :thread-id="threads.activeId.value"
          :source="threads.activeSource.value"
          :messages="threads.messages.value"
          :streaming="streaming"
          :pending-user="pendingUserMessage"
          :search-keyword="search.keyword.value"
          :active-match-index="search.activeIndex.value"
          :has-more="threads.hasMore.value"
          :next-steps="nextSteps.steps.value"
          @load-more="onLoadMore"
          @feedback="onFeedback"
          @regenerate="onRegenerate"
          @retry="onRetryTurn"
          @send-suggestion="onPickNextStep"
          @open-link="onOpenLink"
          @open-file="onOpenFile"
          @open-view="onOpenView"
        />
      </div>

      <!-- 首屏引导（004）：欢迎语与问题卡片全部来自当前数字人，本体在 `ChatHero.vue` -->
      <ChatHero
        v-else
        :welcome="heroWelcome"
        :starters="heroStarters"
        :agent-selected="agentSelected"
        :busy="streaming !== null"
        @select="onStarterClick"
      />

      <!--
      本轮失败提示（TR-58 分流）：本轮用户消息还在缓存里（服务端已终局）→「重试本轮」真正重发；
      缓存不可用（断连/传输层失败：后端那一轮可能仍在跑）→ 保持「重新获取」重拉历史。
      分流的**判断**在 `onRetryFailedRun` 里——模板里不能写 `@retry="a ? f : g"`（编译成语句，点了没反应）
    -->
      <ErrorNotice
        v-if="isFailed && errorInfo"
        class="chat-panel__error"
        :error="errorInfo"
        :hint="degradedAgentHint"
        context="send-message"
        :retry-label="streaming?.canRegenerate ? '重试本轮' : '重新获取'"
        @retry="onRetryFailedRun"
      />

      <!-- 034：刷新后重进的两态提示（进行中可停止 / 未完成可重试） -->
      <TurnRecoveryNotice
        v-if="runningWithoutStream"
        class="chat-panel__recovery"
        mode="running"
        @stop="onStopRecovery"
      />
      <TurnRecoveryNotice
        v-else-if="unfinishedTurn"
        class="chat-panel__recovery"
        mode="unfinished"
        :pending="cancelling"
        @retry="onRetryUnfinished"
        @cancel="onCancelUnfinished"
      />

      <!-- 028 FR-034：计划进度条（单行，贴输入区；本轮结束淡出，不进历史） -->
      <PlanProgressBar :items="chat.planProgress.value" :active="sending" />

      <!-- 加号上传入口：目录树一律取自 workspace 接口（三空间，scenario 定义子目录） -->
      <UploadMenu
        class="chat-panel__upload"
        :open="uploadOpen"
        :spaces="workspace.spaces.value"
        :uploads="uploads.items.value"
        @pick="onPickFiles"
        @retry="onRetryUpload"
        @close="onCloseUpload"
      />

      <!-- 发送前的 MCP 就绪等待（2026-10-18）：必须可见，否则"点了没反应"会被当成卡死 -->
      <p v-if="preparing" class="chat-panel__mcp-pending" role="status">{{ preparingHint }}</p>

      <Composer
        :model-value="chat.draft.value"
        :sending="sending"
        :disabled="sending || preparing || runningWithoutStream || unfinishedTurn !== null"
        :references="mention.references.value"
        :mention-open="mention.open.value"
        :skill="skill.selected.value"
        :skill-open="skill.open.value"
        @update:model-value="onUpdateDraft"
        @input-text="onInputText"
        @mention-key="onMentionKey"
        @remove-reference="onRemoveReference"
        @skill-key="onSkillKey"
        @remove-skill="onRemoveSkill"
        @paste-files="onPasteFiles"
        @send="onSend"
        @stop="onStop"
      >
        <template #mention="{ anchor }">
          <MentionPopup
            class="chat-panel__mention"
            :open="mention.open.value"
            :anchor="anchor"
            :caret="mention.caret.value"
            @close="mention.close"
          >
            <MentionPicker
              :open="mention.open.value"
              :spaces="mention.spaces.value"
              :column="mention.column.value"
              :active-space="mention.activeSpace.value"
              :active-dir="mention.activeDir.value"
              :dirs="mention.dirs.value"
              :files="mention.files.value"
              :active-index="mention.activeIndex.value"
              :loading="workspace.loading.value"
              @pick-space="onPickSpace"
              @pick-dir="onPickDir"
              @pick-file="onPickFile"
              @close="mention.close"
              @move="mention.move"
              @confirm="onConfirmMention"
              @back="mention.back"
            />
          </MentionPopup>
        </template>

        <template #skill="{ anchor }">
          <MentionPopup
            class="chat-panel__mention"
            :open="skill.open.value"
            :anchor="anchor"
            :caret="skill.caret.value"
            @close="skill.close"
          >
            <SkillPicker
              :open="skill.open.value"
              :skills="skill.filtered.value"
              :active-index="skill.activeIndex.value"
              :loading="skill.loading.value"
              :error="skill.error.value"
              :selected="skill.selected.value"
              @pick="onPickSkill"
              @close="skill.close"
              @move="skill.move"
              @confirm="onConfirmSkill"
            />
          </MentionPopup>
        </template>

        <!-- 026 / 2026-11-20：发送判据统一走 `toolbarCanSend`（与 `Composer` 的 Enter 同源），
           不再出现"Enter 被拦、按钮可点"的分裂 -->
        <template #toolbar>
          <ComposerToolbar
            :thinking="chat.thinkingEnabled.value"
            :model="models.current.value"
            :models="models.models.value"
            :can-send="toolbarCanSend"
            :streaming="sending"
            :upload-disabled="sending"
            @toggle-thinking="onToggleThinking"
            @select-model="onSelectModel"
            @send="onSendFromToolbar"
            @stop="onStop"
            @toggle-upload="onToggleUpload"
          >
            <!-- 014：切换数字人后「数据准备」全空 ⇒ 在「+」上提示上传；文案是界面常量 -->
            <template #upload-hint>
              <UploadHintBubble
                v-if="emptyHint.visible.value"
                :text="EMPTY_DATA_HINT_TEXT"
                @close="emptyHint.dismiss"
              />
            </template>
          </ComposerToolbar>
        </template>
      </Composer>

      <AgentPanel
        :open="agentPanelOpen"
        :current="agents.currentAgent.value"
        :candidates="agents.candidates.value"
        :switching-disabled="agents.switchingDisabled.value"
        :switching-disabled-reason="agents.switchingDisabledReason.value"
        :busy="agents.switching.value"
        @close="onCloseAgentPanel"
        @switch="onSwitchAgent"
        @open-mcp-capability="onAgentPanelMcp"
      />

      <!-- 037：MCP 服务能力全景（两处入口共用同一弹窗；关闭即卸载并归还焦点） -->
      <McpCapabilityDialog
        v-if="activeMcpServer !== null"
        :open="true"
        :server="activeMcpServer"
        @close="closeMcpCapability"
      />

      <!-- HITL：工具调用人工确认（Schema 驱动通用表单，与服务解耦） -->
      <InteractionDialog
        v-if="pendingInteraction"
        :request="pendingInteraction"
        :server-error="interactionError"
        @submit="onSubmitInteraction"
        @reject="onRejectInteraction"
      />

      <!-- 031：意图澄清（候选只渲染中文标题；倒计时归零按跳过收尾） -->
      <IntentClarifyDialog
        v-if="pendingClarification"
        :clarification="pendingClarification"
        :remaining-seconds="clarificationRemainingSeconds"
        :server-error="clarificationError"
        @submit="onSubmitClarification"
        @skip="onSkipClarification"
      />

      <!-- 018：术语替换确认（只有手动输入且真的发生替换时才打开） -->
      <TermNormalizeDialog
        v-if="pendingTerm"
        :open="true"
        :original="pendingTerm?.original ?? ''"
        :normalized="pendingTerm?.normalized ?? ''"
        :matches="pendingTerm?.matches ?? []"
        :busy="termSending"
        @use-replacement="onUseReplacement"
        @keep-original="onKeepOriginal"
      />

      <!-- 007 US2：点卡片先经二次确认（正文为提示词全文），确认后才经既有链路发送 -->
      <ConfirmDialog
        :open="pendingSuggestion !== null"
        title="发送下一步动作"
        :message="pendingSuggestion?.prompt ?? ''"
        confirm-label="发送"
        :busy="suggestionSending"
        @confirm="onConfirmSuggestion"
        @cancel="onCancelSuggestion"
      />
    </template>
  </section>
</template>

<style scoped src="./chat-panel.css"></style>
