import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { emptyNextSteps } from '../api/next-steps'
import { RUN_PHASE } from '../constants/events'

const h_state = vi.hoisted(() => ({ session: null as unknown }))

vi.mock('./useAppSession', () => ({ useSession: () => h_state.session }))

const { useChatPanel } = await import('./useChatPanel')

/** 033 预检窗口：phase 由 mock 的 begin/clear 驱动，才能验证「第二次进来被挡」 */
function makeSession(options: { activeThread?: string | null } = {}) {
  const noop = vi.fn()
  const send = vi.fn(async () => undefined)
  const phase = ref<string>(RUN_PHASE.IDLE)
  return {
    // 034 v1.4：`onSend` 的未完成守卫会读它
    runningWatch: { unfinished: ref(null) },
    chat: {
      draft: ref(''),
      phase,
      streamingText: ref(''),
      streamingThinking: ref(''),
      streamingAgentName: ref(null),
      toolCalls: ref([]),
      stalled: ref(false),
      segments: ref([]),
      error: ref(null),
      lastRetryableTurn: ref(null),
      pendingInteraction: ref(null),
      send,
      beginPreparing: vi.fn(() => {
        if (phase.value === RUN_PHASE.IDLE) phase.value = RUN_PHASE.PREPARING
      }),
      clearPreparing: vi.fn(() => {
        if (phase.value === RUN_PHASE.PREPARING) phase.value = RUN_PHASE.IDLE
      }),
      stop: noop,
      recover: vi.fn(),
      submitFeedback: noop,
      submitInteraction: noop,
      rejectInteraction: noop,
      restoreInteraction: noop,
      setThinking: noop,
      thinkingEnabled: ref(false),
    },
    threads: {
      messages: ref([]),
      // 034：发送守卫的判据之一（缺省会读 undefined.value）
      running: ref(false),
      activeId: ref<string | null>(options.activeThread === undefined ? 'th_1' : options.activeThread),
      hasMore: ref(false),
      pendingInteraction: ref(null),
      refresh: vi.fn(async () => undefined),
      create: vi.fn(async (): Promise<void> => undefined),
      loadMore: noop,
    },
    search: {
      isOpen: ref(false),
      keyword: ref(''),
      total: ref(0),
      activeIndex: ref(0),
      next: noop,
      close: noop,
      open: noop,
    },
    models: {
      current: ref(null),
      models: ref([]),
      load: vi.fn(async () => undefined),
      select: noop,
    },
    uploads: { items: ref([]), upload: noop, retry: noop },
    mention: {
      references: ref([]),
      open: ref(false),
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
      reset: noop,
      remove: noop,
      buildAttachments: () => [],
      handleInput: noop,
      pickSpace: noop,
      pickDir: noop,
      pickFile: noop,
      confirmActive: () => null,
    },
    workspace: {
      spaces: ref([]),
      loading: ref(false),
      exists: () => true,
      load: vi.fn(async () => undefined),
      uploadExtensionsOf: () => [],
    },
    agents: {
      currentAgent: ref({ agent_name: 'demo' }),
      accessState: ref('ready'),
      candidates: ref([]),
      mcpServers: ref([]),
      mcpPending: ref(false),
      ensureMcpReady: vi.fn(async () => true),
      warmMcp: vi.fn(async () => undefined),
      switchingDisabled: ref(false),
      switching: ref(false),
      loadCurrent: vi.fn(async () => undefined),
      loadCandidates: vi.fn(async () => undefined),
      switchTo: vi.fn(async () => undefined),
      startMcpSubscription: vi.fn(),
      stopMcpSubscription: vi.fn(),
    },
    preview: {
      open: ref(false),
      view: ref('list'),
      close: noop,
      openList: noop,
      openFile: noop,
      openLink: noop,
    },
    nextSteps: { steps: ref(emptyNextSteps()), start: vi.fn(), reset: vi.fn() },
    skillMention: {
      selected: ref<string | null>(null),
      open: ref(false),
      sync: vi.fn(),
      reset: vi.fn(),
    },
    produced: { unreadCount: ref(0) },
    toast: { push: vi.fn() },
    termNormalize: { review: vi.fn(async () => ({ items: [] })) },
    files: {},
    now: () => 0,
    initialThreadId: null,
    rememberActiveThread: noop,
  }
}

function mountHarness(session: Record<string, unknown>) {
  h_state.session = session
  let panel: ReturnType<typeof useChatPanel> | null = null
  const Harness = defineComponent({
    setup() {
      panel = useChatPanel()
      return () => h('div')
    },
  })
  mount(Harness)
  return { panel: panel! }
}

beforeEach(() => {
  h_state.session = null
})

describe('useChatPanel —— 033 发送预检窗口不可重入', () => {
  it('建会话挂起期间：第二次 onSend 被拒，副作用只发生一次', async () => {
    const session = makeSession({ activeThread: null })
    const chat = session.chat as unknown as {
      phase: { value: string }
      send: ReturnType<typeof vi.fn>
    }
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const create = vi.fn(async () => {
      await gate
      session.threads.activeId.value = 'th_new'
    })
    session.threads.create = create
    const { panel } = mountHarness(session)

    const first = panel.onSend({ content: '你好', attachments: [] })
    // 预检要穿过多层 await（术语预检 / MCP 门 / 附件落盘）才走到建会话
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(chat.phase.value).toBe(RUN_PHASE.PREPARING)
    expect(panel.preparing.value).toBe(true)

    const second = await panel.onSend({ content: '你好', attachments: [] })
    expect(second).toBe(false)
    expect(create).toHaveBeenCalledTimes(1)

    release?.()
    await expect(first).resolves.toBe(true)
    expect(chat.send).toHaveBeenCalledTimes(1)
    expect(chat.phase.value).toBe(RUN_PHASE.IDLE)
  })

  it('建会话失败（会话仍为空）：不发送，相位回到 idle 而不是挂在 preparing', async () => {
    const session = makeSession({ activeThread: null })
    const chat = session.chat as unknown as {
      phase: { value: string }
      send: ReturnType<typeof vi.fn>
    }
    session.threads.create = vi.fn(async (): Promise<void> => undefined)
    const { panel } = mountHarness(session)

    const ok = await panel.onSend({ content: '你好', attachments: [] })

    expect(ok).toBe(false)
    expect(chat.send).not.toHaveBeenCalled()
    expect(chat.phase.value).toBe(RUN_PHASE.IDLE)
    expect(panel.preparing.value).toBe(false)
  })
})
