import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { emptyNextSteps } from '../api/next-steps'
import type { FileReference } from '../api/types'
import { RUN_PHASE } from '../constants/events'

const h_state = vi.hoisted(() => ({ session: null as unknown }))

vi.mock('./useAppSession', () => ({ useSession: () => h_state.session }))

const { useChatPanel } = await import('./useChatPanel')

const ATTACHMENT: FileReference = { dir: '数据准备/生产计划', filename: 'plan.csv' }

interface Harness {
  session: Record<string, unknown>
  panel: ReturnType<typeof useChatPanel>
}

function makeSession() {
  const noop = vi.fn()
  const send = vi.fn(async () => undefined)
  const recover = vi.fn()
  return {
    // 034 v1.4：`onSend` 的未完成守卫会读它（默认不命中，即"没有未完成的轮次"）
    runningWatch: { unfinished: ref(null) },
    chat: {
      draft: ref(''),
      phase: ref<string>(RUN_PHASE.IDLE),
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
      beginPreparing: vi.fn(),
      clearPreparing: vi.fn(),
      stop: noop,
      recover,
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
      activeId: ref<string | null>('th_1'),
      hasMore: ref(false),
      pendingInteraction: ref(null),
      refresh: vi.fn(async () => undefined),
      create: vi.fn(async () => undefined),
      cancelUnfinishedTurn: vi.fn(async () => true),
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
    files: {},
    now: () => 0,
    initialThreadId: null,
    rememberActiveThread: noop,
  }
}

/** 承载 `useChatPanel()` 的最小组件（组合式函数必须在 `setup()` 内调用） */
function mountHarness(session: Record<string, unknown>): Harness {
  h_state.session = session
  let panel: ReturnType<typeof useChatPanel> | null = null
  const Harness = defineComponent({
    setup() {
      panel = useChatPanel()
      return () => h('div')
    },
  })
  mount(Harness)
  return { session, panel: panel! }
}

const flush = (): Promise<void> => Promise.resolve().then(() => Promise.resolve())

beforeEach(() => {
  h_state.session = null
})

describe('useChatPanel —— 历史失败轮「重试本轮」（TR-58）', () => {
  it('一次点击 = 恰好一次 chat.send，载荷是**该轮的用户消息**（正文 + 引用）', async () => {
    const { panel, session } = mountHarness(makeSession())
    const chat = session.chat as { send: ReturnType<typeof vi.fn> }

    panel.onRetryTurn({ content: '帮我看看这份计划', attachments: [ATTACHMENT] })
    await flush()

    expect(chat.send).toHaveBeenCalledTimes(1)
    expect(chat.send).toHaveBeenCalledWith({
      content: '帮我看看这份计划',
      attachments: [ATTACHMENT],
    })
  })

  it('本轮进行中不响应：既不发，也不清掉用户正在输入的草稿', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as { send: ReturnType<typeof vi.fn>; draft: { value: string } }
    chat.draft.value = '我正在输入的内容'
    ;(session.chat as { phase: { value: string } }).phase.value = RUN_PHASE.STREAMING

    panel.onRetryTurn({ content: '旧内容', attachments: [] })
    await flush()

    expect(chat.send).not.toHaveBeenCalled()
    // 关键：`onSend` 会先清草稿再被 `chat.send` 的并发校验挡下，故这里必须在更早处拦掉
    expect(chat.draft.value).toBe('我正在输入的内容')
  })
})

/**
 * 034：刷新后本端未接流，但服务端那一轮还在跑 —— 同一会话不能并发起第二轮。
 * 判据由 `blockedByRunningTurn` 单点提供（纯函数另有单测）。
 */
describe('useChatPanel —— 034 服务端在跑时的发送守卫', () => {
  it('running=true 且本端空闲：拦下、不发请求、保留草稿', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as {
      draft: { value: string }
      send: ReturnType<typeof vi.fn>
      phase: { value: string }
    }
    ;(session.threads as unknown as { running: { value: boolean } }).running.value = true
    chat.phase.value = RUN_PHASE.IDLE
    chat.draft.value = '新问题'

    const ok = await panel.onSend({ content: '新问题', attachments: [] })

    expect(ok).toBe(false)
    expect(chat.send).not.toHaveBeenCalled()
    expect(chat.draft.value).toBe('新问题')
  })

  it('running=true 但本端在流式中：不拦（那是同一轮，Esc 走 stop）', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as {
      send: ReturnType<typeof vi.fn>
      phase: { value: string }
    }
    ;(session.threads as unknown as { running: { value: boolean } }).running.value = true
    chat.phase.value = RUN_PHASE.STREAMING

    await panel.onSend({ content: '新问题', attachments: [] })
    await flush()

    // 流式中由 `chat.send` 自身拒绝重复发送，但守卫不额外拦
    expect(chat.send).toHaveBeenCalledTimes(1)
  })
})

/**
 * 面板级失败块的分流判据（TR-58）：本轮用户消息还在缓存里 →「重试本轮」真正重发；
 * 缓存不可用（断连：后端那一轮可能仍在跑）→ 保持「重新获取」重拉历史。
 */
describe('useChatPanel —— 失败块「重试本轮」的可用性（TR-58）', () => {
  interface ChatState {
    phase: { value: string }
    lastRetryableTurn: { value: { content: string; attachments: FileReference[] } | null }
    send: ReturnType<typeof vi.fn>
  }

  it('失败轮 + 缓存可用：canRegenerate 为真，`onRegenerate()` 复用 onSend 全链路重发该轮', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as ChatState
    chat.phase.value = RUN_PHASE.FAILED
    chat.lastRetryableTurn.value = { content: '帮我看看这份计划', attachments: [ATTACHMENT] }

    expect(panel.streaming.value?.canRegenerate).toBe(true)

    await panel.onRegenerate()
    await flush()

    expect(chat.send).toHaveBeenCalledTimes(1)
    expect(chat.send).toHaveBeenCalledWith({
      content: '帮我看看这份计划',
      attachments: [ATTACHMENT],
    })
  })

  it('断连型失败（缓存未置位）：canRegenerate 为假 → 按钮落回「重新获取」', () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as ChatState
    chat.phase.value = RUN_PHASE.FAILED
    chat.lastRetryableTurn.value = null

    expect(panel.isFailed.value).toBe(true)
    expect(panel.streaming.value?.canRegenerate).toBe(false)
  })

  it('面板级入口：本轮可重发 → 真正重发（一次 chat.send）', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as ChatState
    chat.phase.value = RUN_PHASE.FAILED
    chat.lastRetryableTurn.value = { content: '帮我看看这份计划', attachments: [ATTACHMENT] }

    panel.onRetryFailedRun()
    await flush()

    expect(chat.send).toHaveBeenCalledTimes(1)
    expect(chat.send).toHaveBeenCalledWith({
      content: '帮我看看这份计划',
      attachments: [ATTACHMENT],
    })
    expect((session.chat as { recover: ReturnType<typeof vi.fn> }).recover).not.toHaveBeenCalled()
  })

  it('面板级入口：本轮不可重发（断连）→ 不重发，走 recover 重拉历史', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as ChatState
    chat.phase.value = RUN_PHASE.FAILED
    chat.lastRetryableTurn.value = null

    panel.onRetryFailedRun()
    await flush()

    expect(chat.send).not.toHaveBeenCalled()
    expect((session.chat as { recover: ReturnType<typeof vi.fn> }).recover).toHaveBeenCalledTimes(1)
  })
})

/**
 * 发送前的 MCP 就绪门（2026-10-18）：灰 → 有连接结果 → 才提交。
 *
 * 断言的是**顺序**与**次数**，不是"函数被调用过"：
 * ① 有灰时必须先等（`ensureMcpReady` 先于 `chat.send`）；
 * ② 无灰时零等待（稳态不能凭空多出延迟）；
 * ③ 等待期间重复点击只发一次（否则会排队发两轮）。
 */
describe('useChatPanel —— 发送前 MCP 就绪门（2026-10-18）', () => {
  interface GateAgents {
    mcpPending: { value: boolean }
    ensureMcpReady: ReturnType<typeof vi.fn>
  }

  it('仍有灰：先等出连接结果，再提交', async () => {
    const session = makeSession()
    const agents = session.agents as unknown as GateAgents
    const chat = session.chat as unknown as { send: ReturnType<typeof vi.fn> }
    const order: string[] = []
    agents.mcpPending.value = true
    agents.ensureMcpReady.mockImplementation(async () => {
      order.push('wait')
      return true
    })
    chat.send.mockImplementation(async () => {
      order.push('send')
    })
    const { panel } = mountHarness(session)

    await panel.onSend({ content: '帮我看看产能', attachments: [] })

    expect(order).toEqual(['wait', 'send'])
  })

  it('无灰（已全部有结果 / 未配 MCP）：零等待直接提交', async () => {
    const session = makeSession()
    const agents = session.agents as unknown as GateAgents
    const chat = session.chat as unknown as { send: ReturnType<typeof vi.fn> }
    const { panel } = mountHarness(session)

    await panel.onSend({ content: '帮我看看产能', attachments: [] })

    expect(agents.ensureMcpReady).not.toHaveBeenCalled()
    expect(chat.send).toHaveBeenCalledTimes(1)
  })

  it('等待期间重复点击：只提交一次', async () => {
    const session = makeSession()
    const agents = session.agents as unknown as GateAgents
    const chat = session.chat as unknown as { send: ReturnType<typeof vi.fn> }
    agents.mcpPending.value = true
    let settle: ((ready: boolean) => void) | undefined
    agents.ensureMcpReady.mockReturnValue(
      new Promise<boolean>((resolve) => {
        settle = resolve
      }),
    )
    const { panel } = mountHarness(session)

    const first = panel.onSend({ content: '帮我看看产能', attachments: [] })
    await flush()
    const second = await panel.onSend({ content: '帮我看看产能', attachments: [] })
    settle?.(true)
    await first

    expect(second).toBe(false)
    expect(chat.send).toHaveBeenCalledTimes(1)
  })

  it('等到超时：仍然提交，并给出可感知提示（不因 MCP 挂掉而阻断聊天）', async () => {
    const session = makeSession()
    const agents = session.agents as unknown as GateAgents
    const chat = session.chat as unknown as { send: ReturnType<typeof vi.fn> }
    const toast = session.toast as { push: ReturnType<typeof vi.fn> }
    agents.mcpPending.value = true
    agents.ensureMcpReady.mockResolvedValue(false)
    const { panel } = mountHarness(session)

    await panel.onSend({ content: '帮我看看产能', attachments: [] })

    expect(chat.send).toHaveBeenCalledTimes(1)
    expect(toast.push).toHaveBeenCalledWith('info', 'MCP 服务连接超时，本轮可能缺少相关工具')
  })
})

/**
 * 033：同一次意图共用同一个幂等键——重试复用，重新生成换新。
 * 复用值来自 `lastRetryableTurn`，即「这一轮的用户消息」自身携带的键。
 */
describe('useChatPanel —— 033 幂等键的复用边界', () => {
  interface ChatState {
    phase: { value: string }
    lastRetryableTurn: { value: { content: string; attachments: FileReference[]; clientMessageId?: string } | null }
    send: ReturnType<typeof vi.fn>
  }

  it('「重试本轮」复用该轮的键', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as ChatState
    chat.lastRetryableTurn.value = {
      content: '帮我看看这份计划',
      attachments: [ATTACHMENT],
      clientMessageId: 'c_retry_0001',
    }

    panel.onRetryTurn({ content: '帮我看看这份计划', attachments: [ATTACHMENT] })
    await flush()

    expect(chat.send).toHaveBeenCalledWith(
      expect.objectContaining({ clientMessageId: 'c_retry_0001' }),
    )
  })

  it('「重新生成」不带旧键（服务端据此开新轮，而不是回放上一轮）', async () => {
    const session = makeSession()
    const { panel } = mountHarness(session)
    const chat = session.chat as unknown as ChatState
    chat.phase.value = RUN_PHASE.FAILED
    chat.lastRetryableTurn.value = {
      content: '帮我看看这份计划',
      attachments: [ATTACHMENT],
      clientMessageId: 'c_old_0001',
    }

    await panel.onRegenerate()
    await flush()

    expect(chat.send).toHaveBeenCalledWith({
      content: '帮我看看这份计划',
      attachments: [ATTACHMENT],
    })
  })
})

/**
 * 034 v1.4：未完成态只留两个出口（重试 / 取消），输入口必须锁死。
 *
 * 放行的代价不是"多一轮"，而是那条无人回答的 user 行会留在历史里，被下一轮重新读进上下文。
 */
describe('useChatPanel —— 034 v1.4 未完成轮次的锁输入与取消', () => {
  const UNFINISHED = { id: 'm_u', role: 'user', content: '旧问题', ts: '', feedback: null }

  function withUnfinished(session: Record<string, unknown>): void {
    ;(session.runningWatch as { unfinished: { value: unknown } }).unfinished.value = UNFINISHED
  }

  it('未完成态：onSend 被拦下，不发请求、保留草稿', async () => {
    const session = makeSession()
    withUnfinished(session)
    const { panel } = mountHarness(session)
    const chat = session.chat as { draft: { value: string }; send: ReturnType<typeof vi.fn> }
    const toast = session.toast as { push: ReturnType<typeof vi.fn> }
    chat.draft.value = '这是新问题'

    const ok = await panel.onSend({ content: '这是新问题', attachments: [] })

    expect(ok).toBe(false)
    expect(chat.send).not.toHaveBeenCalled()
    expect(chat.draft.value).toBe('这是新问题')
    expect(toast.push).toHaveBeenCalledWith('info', expect.stringContaining('重试'))
  })

  it('重试是合法出口：豁免守卫，照常把旧提问发出去', async () => {
    const session = makeSession()
    withUnfinished(session)
    const { panel } = mountHarness(session)
    const chat = session.chat as { send: ReturnType<typeof vi.fn> }

    panel.onRetryUnfinished()
    await flush()

    expect(chat.send).toHaveBeenCalledTimes(1)
    expect(chat.send).toHaveBeenCalledWith({ content: '旧问题', attachments: [] })
  })

  it('取消：调一次 cancelUnfinishedTurn，结束回到非取消中', async () => {
    const session = makeSession()
    withUnfinished(session)
    const { panel } = mountHarness(session)
    const threads = session.threads as { cancelUnfinishedTurn: ReturnType<typeof vi.fn> }

    const pending = panel.onCancelUnfinished()
    expect(panel.cancelling.value).toBe(true)
    await pending

    expect(threads.cancelUnfinishedTurn).toHaveBeenCalledTimes(1)
    expect(panel.cancelling.value).toBe(false)
  })

  it('取消失败：不抛、退出取消中，标记由权威数据决定（本地不擅自清掉）', async () => {
    const session = makeSession()
    withUnfinished(session)
    const threads = session.threads as { cancelUnfinishedTurn: ReturnType<typeof vi.fn> }
    threads.cancelUnfinishedTurn.mockResolvedValue(false)
    const { panel } = mountHarness(session)

    await panel.onCancelUnfinished()

    expect(panel.cancelling.value).toBe(false)
    expect(panel.unfinishedTurn.value).toEqual(UNFINISHED)
  })
})
