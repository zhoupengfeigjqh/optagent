import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick, ref, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useThrottledSegments } from './useThrottledSegments'
import type { StreamSegment } from './useChatStream.types'
import { STREAM_TEXT_INTERVAL_MS } from './useThrottledText'

function mountThrottled(source: Ref<StreamSegment[]>): {
  view: Ref<StreamSegment[]>
  wrapper: VueWrapper
} {
  let view: Ref<StreamSegment[]> | null = null
  const wrapper = mount(
    defineComponent({
      setup() {
        view = useThrottledSegments(source)
        return () => null
      },
    }),
  )
  if (view === null) throw new Error('组合式函数未执行')
  return { view, wrapper }
}

const textOf = (segments: readonly StreamSegment[]): string =>
  segments.map((s) => (s.kind === 'text' ? s.text : '[tool]')).join('|')

describe('useThrottledSegments —— 流式正文分段的渲染节流（032）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('窗口内多次续写合并成一次更新（同一段文字不逐帧重渲染）', async () => {
    const source = ref<StreamSegment[]>([{ kind: 'text', text: '' }])
    const { view, wrapper } = mountThrottled(source)

    source.value = [{ kind: 'text', text: '一' }]
    await nextTick()
    source.value = [{ kind: 'text', text: '一二' }]
    await nextTick()
    source.value = [{ kind: 'text', text: '一二三' }]
    await nextTick()

    expect(textOf(view.value)).toBe('')
    vi.advanceTimersByTime(STREAM_TEXT_INTERVAL_MS)
    expect(textOf(view.value)).toBe('一二三')

    wrapper.unmount()
  })

  it('分段数变化（新工具段）立即落定：工具卡片不允许晚出现', async () => {
    const source = ref<StreamSegment[]>([{ kind: 'text', text: '先说话' }])
    const { view, wrapper } = mountThrottled(source)

    source.value = [
      { kind: 'text', text: '先说话' },
      {
        kind: 'tool',
        call: { call_id: 'c1', name: 'read_file', status: 'running' },
      },
    ]
    await nextTick()

    expect(textOf(view.value)).toBe('先说话|[tool]')
    wrapper.unmount()
  })

  it('整轮清空立即落定：不让上一轮内容在气泡里残留', async () => {
    const source = ref<StreamSegment[]>([{ kind: 'text', text: '上一轮' }])
    const { view, wrapper } = mountThrottled(source)

    source.value = []
    await nextTick()

    expect(view.value).toEqual([])
    wrapper.unmount()
  })

  it('卸载时清掉待落定时器（不留悬挂回调写已销毁视图）', async () => {
    const source = ref<StreamSegment[]>([{ kind: 'text', text: '' }])
    const { view, wrapper } = mountThrottled(source)

    source.value = [{ kind: 'text', text: '半截' }]
    await nextTick()
    wrapper.unmount()

    vi.advanceTimersByTime(STREAM_TEXT_INTERVAL_MS * 4)

    expect(textOf(view.value)).toBe('')
  })
})
