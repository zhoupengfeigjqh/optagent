import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const search = vi.fn()
vi.mock('../../api/knowledge', () => ({
  knowledgeApi: {
    search: (...a: unknown[]) => search(...a),
  },
}))

import HitTestPanel from './HitTestPanel.vue'

beforeEach(() => {
  search.mockReset()
})

describe('HitTestPanel', () => {
  it('渲染与数字人设计一致的检索设置（方式/召回数/两个阈值）', () => {
    const wrapper = mount(HitTestPanel, { props: { kbName: '手册', totalChunks: 12 } })
    expect(wrapper.text()).toContain('当前知识库已切片 12 片')
    const mode = wrapper.find('#knowledge-mode')
    expect((mode.element as HTMLSelectElement).value).toBe('hybrid')
    expect((wrapper.find('#knowledge-top-k').element as HTMLInputElement).value).toBe('5')
    expect((wrapper.find('#knowledge-summary-threshold').element as HTMLInputElement).value).toBe('0.5')
    expect((wrapper.find('#knowledge-text-threshold').element as HTMLInputElement).value).toBe('0.5')
  })

  it('提交按当前配置发送 mode/top_k/summary_threshold/text_threshold', async () => {
    search.mockResolvedValue({ mode: 'vector', query: '苹果', total_chunks: 1, elapsed_ms: 3, hits: [], note: '' })
    const wrapper = mount(HitTestPanel, { props: { kbName: '手册', totalChunks: 12 } })
    await wrapper.find('textarea').setValue('苹果')
    await wrapper.find('#knowledge-mode').setValue('vector')
    await wrapper.find('#knowledge-top-k').setValue('9')
    await wrapper.find('#knowledge-summary-threshold').setValue('0.7')
    await wrapper.find('#knowledge-text-threshold').setValue('0.3')
    await wrapper.find('button.btn--primary').trigger('click')
    await flushPromises()

    expect(search).toHaveBeenCalledWith('手册', {
      query: '苹果',
      mode: 'vector',
      top_k: 9,
      summary_threshold: 0.7,
      text_threshold: 0.3,
    })
    expect(wrapper.text()).toContain('命中 0 条')
  })

  it('关键词检索时阈值禁用但请求仍携带当前阈值', async () => {
    search.mockResolvedValue({ mode: 'keyword', query: '苹果', total_chunks: 1, elapsed_ms: 1, hits: [], note: '' })
    const wrapper = mount(HitTestPanel, { props: { kbName: '手册', totalChunks: 12 } })
    await wrapper.find('textarea').setValue('苹果')
    await wrapper.find('#knowledge-mode').setValue('keyword')
    expect(wrapper.find('#knowledge-summary-threshold').attributes('disabled')).toBeDefined()
    expect(wrapper.find('#knowledge-text-threshold').attributes('disabled')).toBeDefined()
    await wrapper.find('button.btn--primary').trigger('click')
    await flushPromises()
    expect(search).toHaveBeenCalledWith('手册', {
      query: '苹果',
      mode: 'keyword',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    })
  })

  it('空查询不发请求并提示；失败展示可读错误', async () => {
    const wrapper = mount(HitTestPanel, { props: { kbName: '手册', totalChunks: 1 } })
    await wrapper.find('button.btn--primary').trigger('click')
    expect(search).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('请输入测试字符')

    search.mockRejectedValue(new Error('外部检索服务不可用'))
    await wrapper.find('textarea').setValue('苹果')
    await wrapper.find('button.btn--primary').trigger('click')
    await flushPromises()
    expect(wrapper.find('.hit-test__error').text()).toContain('外部检索服务不可用')
  })
})
