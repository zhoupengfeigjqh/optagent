import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ThinkingBlock from './ThinkingBlock.vue'

describe('ThinkingBlock —— 思考过程提示', () => {
  it('思考流未结束 → 摘要显示「推理中」', () => {
    const wrapper = mount(ThinkingBlock, { props: { text: '先确认库存口径', streaming: true } })

    expect(wrapper.text()).toContain('思考过程')
    expect(wrapper.find('.thinking-block__hint').text()).toBe('推理中')
  })

  it('思考流结束 → 不再显示「推理中」', () => {
    const wrapper = mount(ThinkingBlock, { props: { text: '先确认库存口径' } })

    expect(wrapper.find('.thinking-block__hint').exists()).toBe(false)
  })
})
