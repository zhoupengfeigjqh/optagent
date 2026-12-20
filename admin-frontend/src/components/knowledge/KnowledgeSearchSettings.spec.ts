import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import KnowledgeSearchSettings from './KnowledgeSearchSettings.vue'

function mountSettings(props: Partial<{
  mode: 'keyword' | 'vector' | 'hybrid'
  topK: number
  summaryThreshold: number
  textThreshold: number
}> = {}) {
  return mount(KnowledgeSearchSettings, {
    props: {
      mode: 'vector',
      topK: 5,
      summaryThreshold: 0.5,
      textThreshold: 0.5,
      ...props,
    },
  })
}

describe('KnowledgeSearchSettings', () => {
  it('渲染检索方式/召回数/摘要阈值/切片阈值四个控件且同行排列', () => {
    const wrapper = mountSettings()
    const row = wrapper.find('.knowledge-search-settings__row')
    expect(row.exists()).toBe(true)
    expect(row.element.children).toHaveLength(4)
    expect(row.text()).toContain('检索方式')
    expect(row.text()).toContain('召回数（top_k）')
    expect(row.text()).toContain('摘要召回阈值')
    expect(row.text()).toContain('切片召回阈值')

    const topK = wrapper.find('#knowledge-top-k')
    expect(topK.attributes('type')).toBe('range')
    expect(topK.attributes('min')).toBe('1')
    expect(topK.attributes('max')).toBe('30')
    expect(topK.attributes('step')).toBe('1')
    expect((topK.element as HTMLInputElement).value).toBe('5')

    for (const selector of ['#knowledge-summary-threshold', '#knowledge-text-threshold']) {
      const slider = wrapper.find(selector)
      expect(slider.attributes('type')).toBe('range')
      expect(slider.attributes('min')).toBe('0')
      expect(slider.attributes('max')).toBe('1')
      expect(slider.attributes('step')).toBe('0.01')
      expect((slider.element as HTMLInputElement).value).toBe('0.5')
      expect(slider.attributes('disabled')).toBeUndefined()
    }
    expect(wrapper.findAll('.topk-slider__value').map((n) => n.text())).toEqual([
      '5',
      '0.50',
      '0.50',
    ])
  })

  it('切换检索方式发出 update:mode', async () => {
    const wrapper = mountSettings()
    await wrapper.find('#knowledge-mode').setValue('hybrid')
    expect(wrapper.emitted('update:mode')?.[0]).toEqual(['hybrid'])
    await wrapper.find('#knowledge-mode').setValue('keyword')
    expect(wrapper.emitted('update:mode')?.[1]).toEqual(['keyword'])
  })

  it('拖动召回数滑块发出整数（含 1/30 边界）', async () => {
    const wrapper = mountSettings()
    const slider = wrapper.find('#knowledge-top-k')
    await slider.setValue('8')
    await slider.setValue('1')
    await slider.setValue('30')
    expect(wrapper.emitted('update:topK')).toEqual([[8], [1], [30]])
  })

  it('拖动阈值滑块发出 0~1 两位小数', async () => {
    const wrapper = mountSettings()
    await wrapper.find('#knowledge-summary-threshold').setValue('0.7')
    await wrapper.find('#knowledge-text-threshold').setValue('0.25')
    expect(wrapper.emitted('update:summaryThreshold')?.[0]).toEqual([0.7])
    expect(wrapper.emitted('update:textThreshold')?.[0]).toEqual([0.25])
  })

  it('只选关键词检索：两个阈值滑块置灰禁用不可配置，召回数仍可用', () => {
    const wrapper = mountSettings({ mode: 'keyword', summaryThreshold: 0.6, textThreshold: 0.4 })
    const summary = wrapper.find('#knowledge-summary-threshold')
    const text = wrapper.find('#knowledge-text-threshold')
    expect(summary.attributes('disabled')).toBeDefined()
    expect(text.attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.field--disabled')).toHaveLength(2)
    expect(wrapper.text()).toContain('关键词检索不使用该阈值')
    expect(wrapper.find('#knowledge-top-k').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('#knowledge-mode').attributes('disabled')).toBeUndefined()

    return wrapper.find('#knowledge-summary-threshold').setValue('0.9').then(() => {
      expect(wrapper.emitted('update:summaryThreshold')).toBeUndefined()
    })
  })

  it('混合检索下阈值滑块可配置且保留传入值', () => {
    const wrapper = mountSettings({ mode: 'hybrid', summaryThreshold: 0.6, textThreshold: 0.4 })
    expect(wrapper.find('#knowledge-summary-threshold').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('#knowledge-text-threshold').attributes('disabled')).toBeUndefined()
    expect((wrapper.find('#knowledge-summary-threshold').element as HTMLInputElement).value).toBe('0.6')
    expect((wrapper.find('#knowledge-text-threshold').element as HTMLInputElement).value).toBe('0.4')
  })

  it('存量脏数据越界：夹到边界展示、aria-invalid 并提示', () => {
    const wrapper = mountSettings({ topK: 31, summaryThreshold: 1.5, textThreshold: -0.2 })
    expect(wrapper.find('#knowledge-top-k').attributes('aria-invalid')).toBe('true')
    expect((wrapper.find('#knowledge-top-k').element as HTMLInputElement).value).toBe('30')
    expect(wrapper.find('#knowledge-summary-threshold').attributes('aria-invalid')).toBe('true')
    expect((wrapper.find('#knowledge-summary-threshold').element as HTMLInputElement).value).toBe('1')
    expect(wrapper.find('.topk-slider__value').text()).toBeDefined()
    expect(wrapper.findAll('.topk-slider__value').map((n) => n.text())).toEqual(['30', '1.00', '0.00'])
    expect(wrapper.text()).toContain('当前值非法')
    expect(wrapper.text()).toContain('请拖动滑块修正')
  })
})
