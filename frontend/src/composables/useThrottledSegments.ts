import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

import type { StreamSegment } from './useChatStream.types'
import { STREAM_TEXT_INTERVAL_MS } from './useThrottledText'

/**
 * 流式正文分段的渲染节流（032）。
 *
 * 为什么需要单独一个：`streamingText` 早已走 `useThrottledText`，但气泡优先渲染
 * `segments`，而 `segments` 是原始 ref —— 等于节流在真正的渲染路径上失效，
 * 每个 SSE 增量都会让 markdown 全量重解析一遍。
 *
 * 与纯文本节流的唯一区别：**结构变化立即落定**（分段数变化 = 新工具段或整轮清空），
 * 工具卡片不允许晚出现，清空也不允许残留上一轮内容。
 */
export function useThrottledSegments(source: Readonly<Ref<StreamSegment[]>>): Ref<StreamSegment[]> {
  const view = ref(source.value) as Ref<StreamSegment[]>
  let timer: ReturnType<typeof setTimeout> | null = null

  function flush(): void {
    timer = null
    view.value = source.value
  }

  watch(
    () => source.value,
    (value) => {
      if (value.length !== view.value.length) {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        view.value = value
        return
      }
      if (timer !== null) return
      timer = setTimeout(flush, STREAM_TEXT_INTERVAL_MS)
    },
  )

  onBeforeUnmount(() => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  })

  return view
}
