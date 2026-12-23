import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import IntentFocusModeField from './IntentFocusModeField.vue'
import type { IntentFocusMode } from '../../api/soul'

function mountField(modelValue: IntentFocusMode = 'non_llm', disabled = false) {
  return mount(IntentFocusModeField, {
    props: { modelValue, disabled },
  })
}

describe('IntentFocusModeField —— 意图聚焦模式单选（039）', () => {
  it('渲染两个原生 radio，标签为「非 LLM 聚焦 / LLM 聚焦」，缺省选中 non_llm', () => {
    const wrapper = mountField()

    const nonLlm = wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-non_llm"]')
    const llmLlm = wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-llm"]')
    expect(nonLlm.exists()).toBe(true)
    expect(llmLlm.exists()).toBe(true)
    expect(nonLlm.element.type).toBe('radio')
    expect(llmLlm.element.type).toBe('radio')
    expect(nonLlm.element.checked).toBe(true)
    expect(llmLlm.element.checked).toBe(false)
    expect(wrapper.text()).toContain('非 LLM 聚焦')
    expect(wrapper.text()).toContain('LLM 聚焦')
    expect(wrapper.find('fieldset legend').text()).toBe('意图聚焦模式')
  })

  it('选中 llm → 触发 update:intentFocusMode 携带 llm', async () => {
    const wrapper = mountField('non_llm')

    await wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-llm"]').setValue(true)

    expect(wrapper.emitted('update:intentFocusMode')?.at(-1)).toEqual(['llm'])
  })

  it('已选值回显且不重复触发事件', async () => {
    const wrapper = mountField('llm')
    expect(wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-llm"]').element.checked).toBe(
      true,
    )
    expect(
      wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-non_llm"]').element.checked,
    ).toBe(false)
    await wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-llm"]').trigger('change')
    expect(wrapper.emitted('update:intentFocusMode')).toBeUndefined()
  })

  it('disabled：原生 disabled 且置灰保留值，不触发切换', async () => {
    const wrapper = mountField('llm', true)

    const llm = wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-llm"]')
    const nonLlm = wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-non_llm"]')
    expect(llm.element.disabled).toBe(true)
    expect(nonLlm.element.disabled).toBe(true)
    expect(llm.element.checked).toBe(true)
    expect(wrapper.find('.intent-focus-mode--off').exists()).toBe(true)
    expect(wrapper.emitted('update:intentFocusMode')).toBeUndefined()
  })

  it('无障碍：字段集与说明通过 aria-describedby 关联，键盘可切换到另一项', async () => {
    const wrapper = mountField('non_llm', false)

    const group = wrapper.find('[data-test="intent-focus-mode-group"]')
    expect(group.element.tagName).toBe('FIELDSET')
    expect(group.attributes('aria-describedby')).toBe('intent-focus-mode-desc')
    expect(wrapper.find('#intent-focus-mode-desc').exists()).toBe(true)
    expect(wrapper.find('[data-test="intent-focus-mode-hint"]').text()).toContain('不触发意图澄清')

    // 原生 radio 同 name：方向键 / Tab 由浏览器与 jsdom 处理；这里验证能通过选中切换
    const llm = wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-llm"]')
    expect(llm.element.closest('fieldset')).toBe(group.element)
    await llm.setValue(true)
    expect(wrapper.emitted('update:intentFocusMode')?.at(-1)).toEqual(['llm'])
  })

  it('非法 modelValue 回退显示 non_llm', () => {
    const wrapper = mountField('LLM' as IntentFocusMode)
    expect(
      wrapper.find<HTMLInputElement>('[data-test="intent-focus-mode-non_llm"]').element.checked,
    ).toBe(true)
  })
})
