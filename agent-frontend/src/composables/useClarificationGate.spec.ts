/**
 * 单元测试：意图澄清闸门（031）。
 *
 * 两条最要紧的：
 * 1. 终验失败（CLARIFICATION_INVALID）时**弹窗必须保持打开**且**已选不丢**；
 * 2. 倒计时归零 = 用户没选 = 按跳过收尾，不能让本轮永远挂起。
 */
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import type {
  ClarificationSubmitRequest,
  ClarificationSubmitResponse,
  IntentClarificationSnapshot,
} from '../api/clarification-types'
import { createToastStore } from './useToast'
import { useClarificationGate, validateClarificationSelection } from './useClarificationGate'

function snapshot(
  overrides: Partial<IntentClarificationSnapshot> = {},
): IntentClarificationSnapshot {
  return {
    clarification_id: 'c_1',
    title: '请问你想聚焦哪方面信息（可多选）',
    options: [
      { id: 'b:1::B1', label: '创建采购单' },
      { id: 'b:1::B2', label: '查询原材料库存' },
    ],
    min_select: 1,
    allow_skip: true,
    timeout_seconds: 300,
    remaining_seconds: 300,
    ...overrides,
  }
}

function setup(
  options: {
    threadId?: string | null
    withSubmit?: boolean
    submitImpl?: (
      threadId: string,
      body: ClarificationSubmitRequest,
    ) => Promise<ClarificationSubmitResponse>
  } = {},
) {
  const pendingClarification = ref<IntentClarificationSnapshot | null>(null)
  const activeThreadId = ref<string | null>(
    options.threadId === undefined ? 'th_1' : options.threadId,
  )
  const submit = vi.fn(
    options.submitImpl ?? (async () => ({ accepted: true, result: 'settled' as const })),
  )
  const toast = createToastStore()
  const gate = useClarificationGate({
    pendingClarification,
    activeThreadId,
    submit: options.withSubmit === false ? undefined : submit,
    toast,
  })
  return { gate, pendingClarification, activeThreadId, submit, toast }
}

describe('validateClarificationSelection', () => {
  it('满足最少选择数 → 无错误', () => {
    expect(
      validateClarificationSelection(
        { options: [{ id: 'a', label: 'A' }], min_select: 1 },
        ['a'],
      ),
    ).toEqual([])
  })

  it('未选够 → 提示至少选择 N 项', () => {
    expect(
      validateClarificationSelection(
        { options: [{ id: 'a', label: 'A' }], min_select: 1 },
        [],
      ),
    ).toContain('请至少选择 1 个聚焦点')
  })

  it('含未知候选 → 指出无效候选', () => {
    const errors = validateClarificationSelection(
      { options: [{ id: 'a', label: 'A' }], min_select: 1 },
      ['a', 'x'],
    )
    expect(errors.some((error) => error.includes('x'))).toBe(true)
  })

  it('重复选择同一项只计一次', () => {
    expect(
      validateClarificationSelection(
        { options: [{ id: 'a', label: 'A' }], min_select: 1 },
        ['a', 'a'],
      ),
    ).toEqual([])
  })
})

describe('useClarificationGate', () => {
  it('提交选择成功 → 关闭并清空挂起', async () => {
    const { gate, pendingClarification, submit } = setup()
    pendingClarification.value = snapshot()

    const result = await gate.submitClarification(['b:1::B1'])

    expect(result.close).toBe(true)
    expect(pendingClarification.value).toBeNull()
    expect(submit).toHaveBeenCalledWith('th_1', {
      clarification_id: 'c_1',
      action: 'submit',
      selected: ['b:1::B1'],
    })
  })

  it('未选够 → 不发请求，保留挂起并给出原因', async () => {
    const { gate, pendingClarification, submit } = setup()
    pendingClarification.value = snapshot()

    const result = await gate.submitClarification([])

    expect(result.close).toBe(false)
    expect(result.message).toContain('请至少选择 1 个聚焦点')
    expect(pendingClarification.value).not.toBeNull()
    expect(submit).not.toHaveBeenCalled()
  })

  it('终验失败（CLARIFICATION_INVALID）→ 保留弹窗与已选，回传原因', async () => {
    const { gate, pendingClarification } = setup({
      submitImpl: async () => {
        const error = new Error('请至少选择 1 个聚焦点') as Error & { code: string }
        error.code = 'CLARIFICATION_INVALID'
        throw error
      },
    })
    pendingClarification.value = snapshot()

    const result = await gate.submitClarification(['b:1::B1'])

    expect(result.close).toBe(false)
    expect(result.message).toContain('请至少选择 1 个聚焦点')
    expect(pendingClarification.value).not.toBeNull()
  })

  it('终验失败（CLARIFICATION_INVALID）→ 已选保持不变', async () => {
    const { gate, pendingClarification } = setup({
      submitImpl: async () => {
        const error = new Error('无效候选') as Error & { code: string }
        error.code = 'CLARIFICATION_INVALID'
        throw error
      },
    })
    pendingClarification.value = snapshot()

    await gate.submitClarification(['b:1::B1'])

    expect(pendingClarification.value).not.toBeNull()
    expect(gate.canSubmit(['b:1::B1'])).toBe(true)
  })

  it('其他错误（404 / 409）→ 关闭挂起并提示', async () => {
    const { gate, pendingClarification, toast } = setup({
      submitImpl: async () => {
        const error = new Error('澄清已超时') as Error & { code: string }
        error.code = 'CLARIFICATION_EXPIRED'
        throw error
      },
    })
    pendingClarification.value = snapshot()

    const result = await gate.submitClarification(['b:1::B1'])

    expect(result.close).toBe(true)
    expect(pendingClarification.value).toBeNull()
    expect(toast.items.value.some((item) => item.level === 'error')).toBe(true)
  })

  it('跳过 → 发 reject 且不携带 selected', async () => {
    const { gate, pendingClarification, submit } = setup()
    pendingClarification.value = snapshot()

    await gate.skipClarification()

    expect(submit).toHaveBeenCalledWith('th_1', {
      clarification_id: 'c_1',
      action: 'reject',
    })
    expect(pendingClarification.value).toBeNull()
  })

  it('恢复挂起（断连 / 刷新页面后回填）→ 只在当前无挂起时生效', () => {
    const { gate, pendingClarification } = setup()

    gate.restoreClarification(snapshot())
    expect(pendingClarification.value?.clarification_id).toBe('c_1')

    gate.restoreClarification(snapshot({ clarification_id: 'c_2' }))
    expect(pendingClarification.value?.clarification_id).toBe('c_1')
  })

  it('无线程或无提交通道 → 视为已处理，直接关闭', async () => {
    const { gate, pendingClarification } = setup({ threadId: null })
    pendingClarification.value = snapshot()

    const result = await gate.submitClarification(['b:1::B1'])

    expect(result.close).toBe(true)
  })

  it('倒计时：逐秒递减到 0 并回调 onExpired', async () => {
    vi.useFakeTimers()
    try {
      const pendingClarification = ref<IntentClarificationSnapshot | null>(null)
      const onExpired = vi.fn()
      const gate = useClarificationGate({
        pendingClarification,
        activeThreadId: ref<string | null>('th_1'),
        onExpired,
        now: () => Date.now(),
      })

      gate.startCountdown(3)
      expect(gate.remainingSeconds.value).toBe(3)

      vi.advanceTimersByTime(1000)
      expect(gate.remainingSeconds.value).toBe(2)

      vi.advanceTimersByTime(2000)
      expect(gate.remainingSeconds.value).toBe(0)
      expect(onExpired).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
describe('useClarificationGate —— 边界与降级', () => {
  it('无提交通道 → 视为已处理，直接关闭', async () => {
    const pendingClarification = ref<IntentClarificationSnapshot | null>(snapshot())
    const gate = useClarificationGate({
      pendingClarification,
      activeThreadId: ref<string | null>('th_1'),
    })

    const result = await gate.submitClarification(['b:1::B1'])

    expect(result.close).toBe(true)
  })

  it('无挂起时跳过 → 不发请求', async () => {
    const submit = vi.fn()
    const gate = useClarificationGate({
      pendingClarification: ref<IntentClarificationSnapshot | null>(null),
      activeThreadId: ref<string | null>('th_1'),
      submit,
    })

    await gate.skipClarification()

    expect(submit).not.toHaveBeenCalled()
  })

  it('倒计时起点为 0 → 立即回调 onExpired', () => {
    const onExpired = vi.fn()
    const gate = useClarificationGate({
      pendingClarification: ref<IntentClarificationSnapshot | null>(null),
      activeThreadId: ref<string | null>('th_1'),
      onExpired,
    })

    gate.startCountdown(0)

    expect(onExpired).toHaveBeenCalled()
    expect(gate.remainingSeconds.value).toBe(0)
  })

  it('无 toast 通道时错误不抛出（仍清挂起）', async () => {
    const pendingClarification = ref<IntentClarificationSnapshot | null>(snapshot())
    const gate = useClarificationGate({
      pendingClarification,
      activeThreadId: ref<string | null>('th_1'),
      submit: async () => {
        const error = new Error('boom') as Error & { code: string }
        error.code = 'CLARIFICATION_EXPIRED'
        throw error
      },
    })

    const result = await gate.submitClarification(['b:1::B1'])

    expect(result.close).toBe(true)
    expect(pendingClarification.value).toBeNull()
  })

  it('跳过失败（已超时）→ 不抛出，提示走 toast', async () => {
    const { gate, pendingClarification, toast } = setup({
      submitImpl: async () => {
        const error = new Error('已超时') as Error & { code: string }
        error.code = 'CLARIFICATION_EXPIRED'
        throw error
      },
    })
    pendingClarification.value = snapshot()

    await expect(gate.skipClarification()).resolves.toBeUndefined()
    expect(toast.items.value.some((item) => item.level === 'error')).toBe(true)
  })

  it('无挂起时判定为不可提交', () => {
    const { gate } = setup()

    expect(gate.canSubmit(['b:1::B1'])).toBe(false)
    expect(gate.submitDisabledReason([])).toBe('没有待澄清的问题')
  })
})