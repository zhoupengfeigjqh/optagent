import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import KnowledgeSelector from './KnowledgeSelector.vue'
import type { KnowledgeListItem } from '../../api/knowledge-types'

function kb(name: string, extra: Partial<KnowledgeListItem> = {}): KnowledgeListItem {
  return {
    name,
    description: `${name} 简介`,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    chunk_rule: {
      mode: 'token',
      max_tokens: 300,
      overlap: 50,
      separator: '\\n\\n',
      min_tokens: 10,
    },
    file_count: 1,
    ready_file_count: 0,
    chunk_count: 0,
    active_task_count: 0,
    ...extra,
  }
}

const CANDIDATES = [kb('产品手册'), kb('故障排查')]

const PROPS = {
  candidates: CANDIDATES,
  bases: [] as string[],
  mode: 'vector' as const,
  topK: 5,
  summaryThreshold: 0.5,
  textThreshold: 0.5,
}

describe('KnowledgeSelector', () => {
  it('渲染候选并透传检索设置到共享组件', () => {
    const wrapper = mount(KnowledgeSelector, { props: PROPS })
    expect(wrapper.findAll('.checkbox-list__title').map((n) => n.text())).toEqual([
      '产品手册',
      '故障排查',
    ])
    expect(wrapper.find('.knowledge-search-settings__row').exists()).toBe(true)
    expect(wrapper.find('#knowledge-top-k').attributes('max')).toBe('30')
    expect(wrapper.find('#knowledge-summary-threshold').attributes('step')).toBe('0.01')
    expect(wrapper.find('#knowledge-text-threshold').attributes('step')).toBe('0.01')
  })

  it('勾选发出 update:bases', async () => {
    const wrapper = mount(KnowledgeSelector, { props: PROPS })
    await wrapper.findAll('input[type="checkbox"]')[0]?.setValue(true)
    expect(wrapper.emitted('update:bases')?.[0]).toEqual([['产品手册']])
  })

  it('失效引用（库内已删）标记并可移除', async () => {
    const wrapper = mount(KnowledgeSelector, {
      props: { ...PROPS, bases: ['产品手册', '已删库'] },
    })
    expect(wrapper.text()).toContain('已删库')
    const remove = wrapper.findAll('button').find((b) => b.text() === '移除')
    await remove?.trigger('click')
    expect(wrapper.emitted('update:bases')?.[0]).toEqual([['产品手册']])
  })

  it('子组件检索设置变更转发为对应事件', async () => {
    const wrapper = mount(KnowledgeSelector, { props: PROPS })
    await wrapper.find('#knowledge-mode').setValue('hybrid')
    expect(wrapper.emitted('update:mode')?.[0]).toEqual(['hybrid'])
    await wrapper.find('#knowledge-top-k').setValue('8')
    expect(wrapper.emitted('update:topK')?.[0]).toEqual([8])
    await wrapper.find('#knowledge-summary-threshold').setValue('0.7')
    expect(wrapper.emitted('update:summaryThreshold')?.[0]).toEqual([0.7])
    await wrapper.find('#knowledge-text-threshold').setValue('0.3')
    expect(wrapper.emitted('update:textThreshold')?.[0]).toEqual([0.3])
  })
})
