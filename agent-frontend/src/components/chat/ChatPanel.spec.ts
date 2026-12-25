import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { emptyNextSteps } from '../../api/next-steps'
import type { ErrorInfo, Message } from '../../api/types'
import ChatPanel from './ChatPanel.vue'
import McpCapabilityDialog from './McpCapabilityDialog.vue'
import Composer from './Composer.vue'
import ComposerToolbar from './ComposerToolbar.vue'
import TurnRecoveryNotice from './TurnRecoveryNotice.vue'

const h = vi.hoisted(() => ({ panel: null as unknown }))

vi.mock('../../composables/useChatPanel', () => ({ useChatPanel: () => h.panel }))

const STUBS = {
  ChatHeader: true,
  SessionSearch: true,
  MessageList: true,
  UploadMenu: true,
  AgentPanel: true,
  InteractionDialog: true,
  ProducedBell: true,
}

function makePanel(
  options: {
    draft?: string
    references?: Array<{ dir: string; filename: string }>
    onRemoveReference?: ReturnType<typeof vi.fn>
    accessState?: 'idle' | 'loading' | 'ready' | 'blocked' | 'error'
    runningWithoutStream?: boolean
    unfinished?: Message | null
    cancelling?: boolean
  } = {},
) {
  const noop = vi.fn()
  return {
    chat: {
      draft: ref(options.draft ?? ''),
      thinkingEnabled: ref(false),
      // 028 FR-034：计划进度条的数据源（缺省空 → 不渲染任何 DOM）
      planProgress: ref([]),
    },
    threads: {
      activeId: ref(null),
      activeSource: ref(null),
      messages: ref([]),
      hasMore: ref(false),
    },
    search: {
      isOpen: ref(false),
      keyword: ref(''),
      total: ref(0),
      activeIndex: ref(0),
      next: noop,
      close: noop,
    },
    models: { current: ref(null), models: ref([]) },
    uploads: { items: ref([]) },
    mention: {
      references: ref(options.references ?? []),
      open: ref(false),
      caret: ref(0),
      spaces: ref([]),
      column: ref('space'),
      activeSpace: ref(null),
      activeDir: ref(null),
      dirs: ref([]),
      files: ref([]),
      activeIndex: ref(0),
      close: noop,
      move: noop,
      back: noop,
    },
    workspace: { spaces: ref([]), loading: ref(false) },
    emptyHint: { visible: ref(false), dismiss: noop },
    agents: {
      currentAgent: ref(null),
      accessState: ref(options.accessState ?? 'ready'),
      error: ref(null),
      candidates: ref<Array<{ agent_name: string }>>([]),
      mcpServers: ref([]),
      switchingDisabled: ref(false),
      switchingDisabledReason: ref(null),
      switching: ref(false),
      // 009：陈旧数字人降级时面板会主动拉一次候选清单（用于"现在还能选谁"）
      loadCandidates: noop,
    },
    schedule: { panelOpen: ref(false), openPanel: noop },
    uploadOpen: ref(false),
    agentPanelOpen: ref(false),
    workspaceOpen: ref(false),
    streaming: ref<{ phase: string; canRegenerate: boolean } | null>(null),
    isFailed: ref(false),
    errorInfo: ref<ErrorInfo | null>(null),
    sending: ref(false),
    preparing: ref(false),
    hasMessages: ref(false),
    // 034：刷新后本端未接流的两态（默认都不命中）
    runningWithoutStream: ref(options.runningWithoutStream ?? false),
    unfinishedTurn: ref(options.unfinished ?? null),
    cancelling: ref(options.cancelling ?? false),
    onStopRecovery: noop,
    onRetryUnfinished: noop,
    // 单独的 spy：与 onRetryUnfinished 共用同一个 `noop` 会让「点重试再点取消」的断言串味
    onCancelUnfinished: vi.fn(),
    pendingUserMessage: ref(null),
    pendingInteraction: ref(null),
    interactionError: ref(null),
    onSubmitInteraction: noop,
    onRejectInteraction: noop,
    onSend: noop,
    onStop: noop,
    onRegenerate: noop,
    onRetryTurn: noop,
    onRetryFailedRun: noop,
    nextSteps: { steps: ref(emptyNextSteps()) },
    pendingSuggestion: ref(null),
    suggestionSending: ref(false),
    onPickNextStep: noop,
    onCancelSuggestion: noop,
    onConfirmSuggestion: noop,
    onLoadMore: noop,
    onRecover: noop,
    onFeedback: noop,
    onToggleThinking: noop,
    onSelectModel: noop,
    onToggleUpload: noop,
    onCloseUpload: noop,
    onPickFiles: noop,
    onPasteFiles: noop,
    onRetryUpload: noop,
    onToggleSearch: noop,
    onToggleWorkspace: noop,
    onSearchKeyword: noop,
    onOpenAgentPanel: noop,
    onCloseAgentPanel: noop,
    onSwitchAgent: noop,
    onOpenLink: noop,
    onOpenFile: noop,
    onUpdateDraft: noop,
    onSendFromToolbar: noop,
    onInputText: noop,
    onPickSpace: noop,
    onPickDir: noop,
    onPickFile: noop,
    onConfirmMention: noop,
    onMentionKey: noop,
    onRemoveReference: options.onRemoveReference ?? noop,
    skill: {
      selected: ref<string | null>(null),
      open: ref(false),
      caret: ref(0),
      filtered: ref([]),
      loading: ref(false),
      error: ref(''),
      activeIndex: ref(0),
      close: noop,
      move: noop,
    },
    onPickSkill: noop,
    onConfirmSkill: noop,
    onSkillKey: noop,
    onRemoveSkill: noop,
  }
}

type Panel = ReturnType<typeof makePanel>

const REAL_LIST_STUBS = { ...STUBS, MessageList: false }

function setup(options: Parameters<typeof makePanel>[0] = {}, stubs: typeof STUBS = STUBS) {
  const panel = makePanel(options)
  h.panel = panel
  const wrapper = mount(ChatPanel, { props: { expanded: false }, global: { stubs } })
  return { wrapper, panel }
}

function rectOf(element: Element): { left: number; top: number; width: number; height: number } {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

beforeEach(() => {
  h.panel = null
})

describe('ChatPanel —— 无可用数字人阻断', () => {
  it('blocked 时只显示阻断说明，不渲染搜索、消息和输入区', () => {
    const { wrapper } = setup({ accessState: 'blocked' })

    expect(wrapper.text()).toContain('暂无可用数字人')
    expect(wrapper.text()).toContain('尚未绑定数字人')
    expect(wrapper.find('.composer__input').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'SessionSearch' }).exists()).toBe(false)
  })

  it('加载中时不暴露任何工作台控件', () => {
    const { wrapper } = setup({ accessState: 'loading' })

    expect(wrapper.text()).toContain('正在加载可用数字人')
    expect(wrapper.find('.composer__input').exists()).toBe(false)
  })
})

describe('ChatPanel —— @ 引用浮层（006）', () => {
  it('浮层经 #mention 插槽就地挂载：坐标由脚本写入，锚点矩形不被推挤', async () => {
    const { wrapper, panel } = setup()

    const anchor = wrapper.find('.composer__input')
    expect(anchor.exists()).toBe(true)
    const before = rectOf(anchor.element)
    expect(wrapper.find('.mention-popup').exists()).toBe(false)

    ;(panel as Panel).mention.open.value = true
    await nextTick()
    await nextTick()

    const popup = wrapper.find('.mention-popup')
    expect(popup.exists()).toBe(true)
    expect(popup.element.closest('.composer')).not.toBeNull()
    expect(popup.attributes('style')).toContain('left:')
    expect(popup.attributes('style')).toContain('top:')
    expect(rectOf(anchor.element)).toEqual(before)

    wrapper.unmount()
  })

  it('引用胶囊接线：正文里的 `@文件名` + 移除按钮，点击上报原引用（I-1）', async () => {
    const reference = { dir: '数据准备/生产计划', filename: 'plan.csv' }
    const onRemoveReference = vi.fn()
    const { wrapper } = setup({
      draft: '看下 @plan.csv 的数据',
      references: [reference],
      onRemoveReference,
    })

    expect(wrapper.findAll('.composer__mention')).toHaveLength(1)
    expect(wrapper.find('.composer__mention').text()).toBe('@plan.csv')
    expect(wrapper.find('.composer__refs').exists()).toBe(false)

    await wrapper.find('.composer__mention-remove').trigger('click')

    expect(onRemoveReference).toHaveBeenCalledWith(reference)

    wrapper.unmount()
  })
})

describe('ChatPanel —— 失败轮「重试本轮」的接线', () => {
  it('气泡里的重试入口把该轮的用户消息交给装配层（不再是点了没反应的按钮）', async () => {
    const { wrapper, panel } = setup({}, REAL_LIST_STUBS)
    const threads = (panel as Panel).threads as { messages: { value: Message[] } }
    const retryTurn = (panel as Panel).onRetryTurn as unknown as ReturnType<typeof vi.fn>

    threads.messages.value = [
      {
        id: 'm_u1',
        role: 'user',
        content: '帮我看看这份计划',
        ts: '2026-10-15T09:00:00Z',
        feedback: null,
        attachments: [{ dir: '数据准备/生产计划', filename: 'plan.csv' }],
      },
      {
        id: 'm_a1',
        role: 'assistant',
        content: '',
        ts: '2026-10-15T09:00:01Z',
        feedback: null,
        status: 'failed',
        error: { code: 'LLM_UNAVAILABLE', message: 'upstream 503' },
      },
    ]
    ;(panel as Panel).hasMessages.value = true
    await nextTick()

    const retry = wrapper.find('.error-notice__retry')
    expect(retry.exists()).toBe(true)
    await retry.trigger('click')

    expect(retryTurn).toHaveBeenCalledWith({
      content: '帮我看看这份计划',
      attachments: [{ dir: '数据准备/生产计划', filename: 'plan.csv' }],
    })

    wrapper.unmount()
  })
})

describe('ChatPanel —— 面板级失败块的按钮分流', () => {
  it('本轮可重发：按钮是「重试本轮」，点击落到面板重试入口', async () => {
    const { wrapper, panel } = setup()

    ;(panel as Panel).isFailed.value = true
    ;(panel as Panel).errorInfo.value = { code: 'LLM_UNAVAILABLE', message: '' }
    ;(panel as Panel).streaming.value = { phase: 'failed', canRegenerate: true }
    await nextTick()

    const retry = wrapper.find('.chat-panel__error .error-notice__retry')
    expect(retry.exists()).toBe(true)
    expect(retry.text()).toBe('重试本轮')

    await retry.trigger('click')

    expect((panel as Panel).onRetryFailedRun).toHaveBeenCalledTimes(1)
  })

  it('本轮不可重发（断连，缓存未置位）：按钮仍是「重新获取」，点击同样落到面板重试入口', async () => {
    const { wrapper, panel } = setup()

    ;(panel as Panel).isFailed.value = true
    ;(panel as Panel).errorInfo.value = { code: 'NETWORK_ERROR', message: '' }
    ;(panel as Panel).streaming.value = { phase: 'failed', canRegenerate: false }
    await nextTick()

    const retry = wrapper.find('.chat-panel__error .error-notice__retry')
    expect(retry.text()).toBe('重新获取')

    await retry.trigger('click')

    expect((panel as Panel).onRetryFailedRun).toHaveBeenCalledTimes(1)
  })
})

/**
 * 009 FR-032 / FR-052：数字人不可用的降级必须**用户可感知**。
 *
 * 落在既有 `ErrorNotice` 提示位（不新增控件）：第一行给"为什么失败"，
 * 第二行（`hint`）给"现在还能选谁"。
 */
describe('ChatPanel —— 数字人不可用的降级呈现（009）', () => {
  it('陈旧数字人：错误态给出原因文案 + 当前可用数字人清单，并主动拉一次候选', async () => {
    const { wrapper, panel } = setup()
    const agents = (panel as Panel).agents as {
      candidates: { value: unknown[] }
      loadCandidates: ReturnType<typeof vi.fn>
    }
    agents.candidates.value = [{ agent_name: 'agent-a' }, { agent_name: 'agent-b' }]

    ;(panel as Panel).isFailed.value = true
    ;(panel as Panel).errorInfo.value = { code: 'AGENT_NOT_AVAILABLE', message: '' }
    await nextTick()

    const notice = wrapper.find('.error-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('不可用')
    expect(wrapper.find('.error-notice__hint').text()).toBe('可切换的数字人：agent-a、agent-b')
    expect(agents.loadCandidates).toHaveBeenCalled()

    wrapper.unmount()
  })

  it('候选清单尚未加载：hint 回落到"请重新选择数字人"（不显示空提示）', async () => {
    const { wrapper, panel } = setup()

    ;(panel as Panel).isFailed.value = true
    ;(panel as Panel).errorInfo.value = { code: 'AGENT_NOT_AVAILABLE', message: '' }
    await nextTick()

    expect(wrapper.find('.error-notice__hint').text()).toBe('请重新选择数字人')

    wrapper.unmount()
  })

  it('其它错误码：不出现 hint 行（不把所有错误都说成"数字人不可用"）', async () => {
    const { wrapper, panel } = setup()

    ;(panel as Panel).isFailed.value = true
    ;(panel as Panel).errorInfo.value = { code: 'THREAD_NOT_FOUND', message: '' }
    await nextTick()

    expect(wrapper.find('.error-notice').exists()).toBe(true)
    expect(wrapper.find('.error-notice__hint').exists()).toBe(false)

    wrapper.unmount()
  })
})

describe('ChatPanel —— Esc 中断本轮（2026-10-16）', () => {
  function pressEscape(): void {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  }

  it('流式进行中按 Esc：落到中断入口（等价于点「终止」）', async () => {
    const { wrapper, panel } = setup()
    ;(panel as Panel).sending.value = true
    await nextTick()

    pressEscape()

    expect((panel as Panel).onStop).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('本轮未在流式：Esc 不触发中断（不产生无意义的 stop 请求）', async () => {
    const { wrapper, panel } = setup()
    await nextTick()

    pressEscape()

    expect((panel as Panel).onStop).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('原生弹窗打开：Esc 让给弹窗关闭（优先级 1），不中断本轮', async () => {
    const { wrapper, panel } = setup()
    ;(panel as Panel).sending.value = true
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.append(dialog)
    await nextTick()

    pressEscape()

    expect((panel as Panel).onStop).not.toHaveBeenCalled()
    dialog.remove()
    wrapper.unmount()
  })

  it('`@引用`面板打开：Esc 归面板（优先级 2），不重复消费也不中断本轮', async () => {
    const { wrapper, panel } = setup()
    ;(panel as Panel).sending.value = true
    ;(panel as Panel).mention.open.value = true
    await nextTick()

    pressEscape()

    expect((panel as Panel).onStop).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('卸载后不再响应 Esc（监听已摘除，不留悬挂回调）', async () => {
    const { wrapper, panel } = setup()
    ;(panel as Panel).sending.value = true
    await nextTick()
    wrapper.unmount()

    pressEscape()

    expect((panel as Panel).onStop).not.toHaveBeenCalled()
  })
})

describe('ChatPanel —— 空数据引导气泡（014）', () => {
  it('visible 为真时气泡挂在「+」所在分组内，展示固定文案且不遮住上传入口', async () => {
    const { wrapper, panel } = setup()
    ;(panel as Panel).emptyHint.visible.value = true
    await nextTick()

    const bubble = wrapper.find('.upload-hint')
    expect(bubble.exists()).toBe(true)
    expect(bubble.text()).toContain('当前您还没有准备数据，请点击 “+” 上传吧。')
    expect(bubble.element.closest('.composer-toolbar__left')).not.toBeNull()
    expect(wrapper.find('[aria-label="上传文件"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('visible 为假时不渲染任何提示 DOM', () => {
    const { wrapper } = setup()

    expect(wrapper.find('.upload-hint').exists()).toBe(false)

    wrapper.unmount()
  })

  it('点「×」只上抛 dismiss', async () => {
    const { wrapper, panel } = setup()
    ;(panel as Panel).emptyHint.visible.value = true
    await nextTick()

    await wrapper.get('.upload-hint__close').trigger('click')

    expect((panel as Panel).emptyHint.dismiss).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})

describe('ChatPanel —— 工具栏发送判据接线', () => {
  function canSendOf(wrapper: ReturnType<typeof setup>['wrapper']): boolean {
    return wrapper.getComponent(ComposerToolbar).props('canSend') === true
  }

  it('正文非空 → 可发（基线）', async () => {
    const { wrapper } = setup({ draft: '看看华东区的交付风险' })
    await nextTick()

    expect(canSendOf(wrapper)).toBe(true)
  })

  it('只选技能、正文只剩 `/技能名` → 不可发（剥标记后为空）', async () => {
    const { wrapper, panel } = setup({ draft: '/demo ' })
    panel.skill.selected.value = 'demo'
    await nextTick()

    expect(canSendOf(wrapper)).toBe(false)
  })

  it('同一草稿 + 一条 `@` 引用 → 可发（引用独立放行）', async () => {
    const { wrapper, panel } = setup({
      draft: '/demo ',
      references: [{ dir: '数据准备', filename: 'a.csv' }],
    })
    panel.skill.selected.value = 'demo'
    await nextTick()

    expect(canSendOf(wrapper)).toBe(true)
  })

  it('本轮流式中 → 发送位换成「中断本轮」', async () => {
    const { wrapper, panel } = setup({ draft: '你好' })
    panel.sending.value = true
    await nextTick()

    expect(wrapper.find('[aria-label="中断本轮"]').exists()).toBe(true)
  })

  it('MCP 就绪等待中 → 不可发（`preparing` 也进了同一判据）', async () => {
    const { wrapper, panel } = setup({ draft: '你好' })
    panel.preparing.value = true
    await nextTick()

    expect(canSendOf(wrapper)).toBe(false)
  })
})

describe('034 —— 刷新后未接流的两态提示（US1 / US5）', () => {
  function mountWith(panel: Panel) {
    h.panel = panel
    return mount(ChatPanel, { global: { stubs: STUBS } })
  }

  it('服务端在跑、本端未接流 → 渲染「生成中」，输入禁用，点停止转到 stopRun', async () => {
    const panel = makePanel({ runningWithoutStream: true })
    const wrapper = mountWith(panel)
    await nextTick()

    const notice = wrapper.findComponent(TurnRecoveryNotice)
    expect(notice.props('mode')).toBe('running')
    expect(wrapper.text()).toContain('本轮仍在生成中')
    expect(wrapper.findComponent(Composer).props('disabled')).toBe(true)

    await notice.get('button').trigger('click')
    expect(panel.onStopRecovery).toHaveBeenCalledTimes(1)
  })

  it('未完成轮次 → 渲染「未生成回复」，点重试转到 onRetryUnfinished，点取消转到 onCancelUnfinished', async () => {
    const unfinished = { id: 'm_user', role: 'user', content: '你好', ts: '', feedback: null }
    const panel = makePanel({ unfinished: unfinished as Message })
    const wrapper = mountWith(panel)
    await nextTick()

    const notice = wrapper.findComponent(TurnRecoveryNotice)
    expect(notice.props('mode')).toBe('unfinished')
    expect(wrapper.text()).toContain('本轮未生成回复')
    // 034 v1.4：未完成态锁输入——只能走「重试」或「取消」
    expect(wrapper.findComponent(Composer).props('disabled')).toBe(true)

    const [retry, cancel] = notice.findAll('button')
    await retry!.trigger('click')
    expect(panel.onRetryUnfinished).toHaveBeenCalledTimes(1)

    await cancel!.trigger('click')
    expect(panel.onCancelUnfinished).toHaveBeenCalledTimes(1)
  })

  it('取消中 → 两个动作都禁用，文案改为「取消中…」', async () => {
    const unfinished = { id: 'm_user', role: 'user', content: '你好', ts: '', feedback: null }
    const wrapper = mountWith(makePanel({ unfinished: unfinished as Message, cancelling: true }))
    await nextTick()

    const buttons = wrapper.findComponent(TurnRecoveryNotice).findAll('button')
    expect(buttons.map((button) => button.attributes('disabled'))).toEqual(['', ''])
    expect(buttons[1]!.text()).toBe('取消中…')
  })

  it('两态都不命中 → 不渲染提示，输入不被锁', async () => {
    const wrapper = mountWith(makePanel())
    await nextTick()

    expect(wrapper.findComponent(TurnRecoveryNotice).exists()).toBe(false)
    expect(wrapper.findComponent(Composer).props('disabled')).toBe(false)
  })
})

describe('037 —— MCP 服务能力全景弹窗（两处入口共用唯一弹窗）', () => {
  const liveServer = {
    name: 'jev_agent',
    transport: 'http',
    status: 'connected' as const,
    title: '实时中文名',
    description: '实时介绍',
    tool_count: 1,
    tools: [{ name: 'run_pipeline', label: '启动推演', description: '实时说明' }],
  }
  const detailServer = {
    name: 'jev_agent',
    transport: 'http',
    title: '详情中文名',
    description: '详情介绍',
    tool_count: 1,
    tools: [{ name: 'run_pipeline', label: '启动推演', description: '' }],
  }
  const currentAgent = {
    agent_name: 'agent-a',
    mcp_servers: [detailServer],
  }

  const ChatHeaderStub = {
    name: 'ChatHeader',
    props: { agent: { type: Object, default: null }, mcpServers: { type: Array, default: () => [] } },
    emits: ['select-mcp'],
    template: '<button class="test-header-mcp" @click="$emit(\'select-mcp\', mcpServers[0])">头部MCP</button>',
  }
  const AgentPanelStub = {
    name: 'AgentPanel',
    props: { current: { type: Object, default: null } },
    emits: ['open-mcp-capability'],
    template:
      '<button class="test-agent-mcp" @click="$emit(\'open-mcp-capability\', \'agent-a\', current.mcp_servers[0])">数字人MCP</button>',
  }

  function setupMcp() {
    const panel = makePanel()
    const agents = panel.agents as unknown as {
      currentAgent: { value: unknown }
      candidates: { value: unknown[] }
      mcpServers: { value: unknown[] }
    }
    agents.currentAgent.value = currentAgent
    agents.mcpServers.value = [liveServer]
    h.panel = panel
    const wrapper = mount(ChatPanel, {
      props: { expanded: false },
      global: {
        stubs: {
          ...STUBS,
          ChatHeader: ChatHeaderStub,
          AgentPanel: AgentPanelStub,
        },
      },
    })
    return { wrapper, panel }
  }

  it('聊天头部点击：立即打开弹窗且不发起网络请求', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { wrapper } = setupMcp()

    await wrapper.get('.test-header-mcp').trigger('click')
    await nextTick()

    expect(wrapper.findAllComponents(McpCapabilityDialog)).toHaveLength(1)
    const dialog = wrapper.getComponent(McpCapabilityDialog)
    expect(dialog.get('.base-dialog__title').text()).toBe('实时中文名 能力全景')
    expect(wrapper.get('.mcp-cap__intro').text()).toBe('实时介绍')
    expect(wrapper.get('.mcp-cap__section-title').text()).toBe('工具服务')
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('数字人弹窗点击当前数字人的服务：优先采用实时快照（与头部一致）', async () => {
    const { wrapper } = setupMcp()

    await wrapper.get('.test-agent-mcp').trigger('click')
    await nextTick()

    expect(wrapper.getComponent(McpCapabilityDialog).get('.base-dialog__title').text()).toBe(
      '实时中文名 能力全景',
    )
    expect(wrapper.get('.mcp-cap__intro').text()).toBe('实时介绍')
    expect(wrapper.get('.mcp-cap__status').text()).toContain('连接正常')
  })

  it('切换点击不同服务只保留一个弹窗且内容替换无残留；关闭后弹窗卸载', async () => {
    const { wrapper, panel } = setupMcp()
    const agents = panel.agents as unknown as { mcpServers: { value: unknown[] } }

    await wrapper.get('.test-header-mcp').trigger('click')
    await nextTick()
    agents.mcpServers.value = [
      { ...liveServer, name: 'bom_agent', title: '另一个服务', description: '另一段介绍' },
    ]
    await nextTick()
    await wrapper.get('.test-header-mcp').trigger('click')
    await nextTick()

    expect(wrapper.findAllComponents(McpCapabilityDialog)).toHaveLength(1)
    const dialog = wrapper.getComponent(McpCapabilityDialog)
    expect(dialog.get('.base-dialog__title').text()).toBe('另一个服务 能力全景')
    expect(wrapper.text()).not.toContain('实时中文名')

    await dialog.get('.base-dialog__close').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(McpCapabilityDialog).exists()).toBe(false)
  })

  it('非当前数字人的服务：使用详情数据，状态显示未知', async () => {
    const panel = makePanel()
    const agents = panel.agents as unknown as {
      currentAgent: { value: unknown }
      candidates: { value: unknown[] }
      mcpServers: { value: unknown[] }
    }
    agents.currentAgent.value = currentAgent
    agents.mcpServers.value = [liveServer]
    h.panel = panel
    const wrapper = mount(ChatPanel, {
      global: {
        stubs: {
          ...STUBS,
          ChatHeader: ChatHeaderStub,
          AgentPanel: {
            ...AgentPanelStub,
            template:
              '<button class="test-agent-mcp-other" @click="$emit(\'open-mcp-capability\', \'agent-b\', { name: \'jev_agent\', transport: \'http\', title: \'候选服务\', description: \'候选介绍\', tool_count: null, tools: [] })">其他</button>',
          },
        },
      },
    })
    await wrapper.get('.test-agent-mcp-other').trigger('click')
    await nextTick()

    expect(wrapper.getComponent(McpCapabilityDialog).get('.base-dialog__title').text()).toBe(
      '候选服务 能力全景',
    )
    expect(wrapper.get('.mcp-cap__status').text()).toContain('未知')
    expect(wrapper.get('.mcp-cap__metric-hint').text()).toBe('未配置工具白名单，连接后可查看')
  })

  it('弹窗打开期间快照更新：当前数字人的服务内容就地刷新', async () => {
    const { wrapper, panel } = setupMcp()
    const agents = panel.agents as unknown as { mcpServers: { value: unknown[] } }

    await wrapper.get('.test-header-mcp').trigger('click')
    await nextTick()
    expect(wrapper.getComponent(McpCapabilityDialog).get('.base-dialog__title').text()).toBe(
      '实时中文名 能力全景',
    )

    agents.mcpServers.value = [
      {
        ...liveServer,
        status: 'failed',
        title: '更新后中文名',
        description: '更新后介绍',
        tool_count: 1,
        tools: [{ name: 'run_pipeline', label: '启动推演', description: '更新后说明' }],
      },
    ]
    await nextTick()

    expect(wrapper.findAllComponents(McpCapabilityDialog)).toHaveLength(1)
    const dialog = wrapper.getComponent(McpCapabilityDialog)
    expect(dialog.get('.base-dialog__title').text()).toBe('更新后中文名 能力全景')
    expect(wrapper.get('.mcp-cap__intro').text()).toBe('更新后介绍')
    expect(wrapper.get('.mcp-cap__card-desc').text()).toBe('更新后说明')
    expect(wrapper.get('.mcp-cap__status').text()).toContain('连接失败')
  })

  it('弹窗打开期间快照更新：非当前数字人的详情内容保持不变', async () => {
    const panel = makePanel()
    const agents = panel.agents as unknown as {
      currentAgent: { value: unknown }
      candidates: { value: unknown[] }
      mcpServers: { value: unknown[] }
    }
    agents.currentAgent.value = currentAgent
    agents.mcpServers.value = [liveServer]
    h.panel = panel
    const wrapper = mount(ChatPanel, {
      global: {
        stubs: {
          ...STUBS,
          ChatHeader: ChatHeaderStub,
          AgentPanel: {
            ...AgentPanelStub,
            template:
              '<button class="test-agent-mcp-other" @click="$emit(\'open-mcp-capability\', \'agent-b\', { name: \'jev_agent\', transport: \'http\', title: \'候选服务\', description: \'候选介绍\', tool_count: null, tools: [] })">其他</button>',
          },
        },
      },
    })
    await wrapper.get('.test-agent-mcp-other').trigger('click')
    await nextTick()

    agents.mcpServers.value = [
      { ...liveServer, title: '后续变化', description: '后续介绍', status: 'connected' },
    ]
    await nextTick()

    expect(wrapper.getComponent(McpCapabilityDialog).get('.base-dialog__title').text()).toBe(
      '候选服务 能力全景',
    )
    expect(wrapper.get('.mcp-cap__intro').text()).toBe('候选介绍')
    expect(wrapper.get('.mcp-cap__status').text()).toContain('未知')
  })
})
