/**
 * 单元测试：意图澄清弹窗（031）。
 *
 * 关注点：候选**只渲染中文标题**、倒计时可见、未选时确认禁用并给出原因、
 * Esc = 跳过且不丢弃已选、服务端错误落在 `role="alert"` 位。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import type { IntentClarificationSnapshot } from '../../api/clarification-types'
import IntentClarifyDialog from './IntentClarifyDialog.vue'

function makeSnapshot(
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

function mountDialog(
  snapshot: IntentClarificationSnapshot = makeSnapshot(),
  remainingSeconds = 42,
) {
  return mount(IntentClarifyDialog, {
    props: { clarification: snapshot, remainingSeconds },
  })
}

describe('IntentClarifyDialog', () => {
  it('标题使用服务端下发的固定文案', () => {
    const wrapper = mountDialog()

    expect(wrapper.text()).toContain('请问你想聚焦哪方面信息（可多选）')
  })

  it('候选只渲染中文标题，不出现英文标识名与数据层字段', () => {
    const wrapper = mountDialog()

    const options = wrapper.findAll('.clarify__option-label-text')
    expect(options).toHaveLength(2)
    expect(options[0]?.text()).toBe('创建采购单')
    expect(wrapper.text()).not.toContain('b:1::B1')
  })

  it('倒计时可见且逐秒更新（剩余秒数由父级传入）', async () => {
    const wrapper = mountDialog(makeSnapshot(), 42)
    expect(wrapper.text()).toContain('剩余 42 秒')

    await wrapper.setProps({ remainingSeconds: 41 })
    expect(wrapper.text()).toContain('剩余 41 秒')
  })

  it('倒计时带 aria-live，读屏可感知', () => {
    const wrapper = mountDialog()

    expect(wrapper.find('.clarify__countdown').attributes('aria-live')).toBe('polite')
  })

  it('未选时确认禁用并给出原因', () => {
    const wrapper = mountDialog()

    const confirm = wrapper
      .findAll('button')
      .find((button) => button.text() === '确认')
    expect(confirm?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('请至少选择 1 个聚焦点')
  })

  it('选中后确认可用，点击回传所选候选 id', async () => {
    const wrapper = mountDialog()

    await wrapper.findAll('input[type="checkbox"]')[0]!.setValue(true)

    const confirm = wrapper
      .findAll('button')
      .find((button) => button.text() === '确认')
    expect(confirm?.attributes('disabled')).toBeUndefined()

    await confirm!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]).toEqual([['b:1::B1']])
  })

  it('跳过始终可用，回传 skip 事件', async () => {
    const wrapper = mountDialog()

    const skip = wrapper.findAll('button').find((button) => button.text() === '跳过')
    await skip!.trigger('click')

    expect(wrapper.emitted('skip')).toHaveLength(1)
  })

  it('Esc（弹窗 close）= 跳过，且已选不丢弃', async () => {
    const wrapper = mountDialog()

    await wrapper.findAll('input[type="checkbox"]')[0]!.setValue(true)
    await wrapper.find('dialog').trigger('close')

    expect(wrapper.emitted('skip')).toHaveLength(1)
    const checkbox = wrapper.findAll('input[type="checkbox"]')[0]!
    expect((checkbox.element as HTMLInputElement).checked).toBe(true)
  })

  it('服务端错误落在 role="alert" 位', () => {
    const wrapper = mount(IntentClarifyDialog, {
      props: {
        clarification: makeSnapshot(),
        remainingSeconds: 30,
        serverError: '请至少选择 1 个聚焦点',
      },
    })

    const alert = wrapper.find('[role="alert"]')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('请至少选择 1 个聚焦点')
  })

  it('切换到新一轮澄清时清空已选与错误', async () => {
    const wrapper = mountDialog()

    await wrapper.findAll('input[type="checkbox"]')[0]!.setValue(true)
    await wrapper.setProps({
      clarification: makeSnapshot({ clarification_id: 'c_2' }),
    })

    const checkbox = wrapper.findAll('input[type="checkbox"]')[0]!
    expect((checkbox.element as HTMLInputElement).checked).toBe(false)
  })
})