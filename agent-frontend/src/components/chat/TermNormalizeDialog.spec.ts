import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { TermMatch } from '../../api/term-normalize'
import TermNormalizeDialog from './TermNormalizeDialog.vue'

const ORIGINAL = '看下供应商信息的物料库存'
const MATCHES: TermMatch[] = [
  { term: '供应商信息', options: ['供应商', '供应商编号'], start: 2, end: 7 },
  { term: '物料', options: ['原材料'], start: 8, end: 10 },
]

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(TermNormalizeDialog, {
    props: {
      open: true,
      original: ORIGINAL,
      matches: MATCHES,
      ...props,
    },
  })
}

function submitButton(wrapper: ReturnType<typeof mountDialog>) {
  return wrapper.findAll('button').find((item) => item.text().includes('使用替换后的表述'))!
}

function checkbox(wrapper: ReturnType<typeof mountDialog>, index: number) {
  return wrapper.findAll('input[type="checkbox"]')[index]!
}

function isChecked(wrapper: ReturnType<typeof mountDialog>, index: number): boolean {
  return (checkbox(wrapper, index).element as HTMLInputElement).checked
}

describe('TermNormalizeDialog', () => {
  it('标题为「业务术语对齐」，呈现原话与全部术语的复选框', () => {
    const wrapper = mountDialog()
    const text = wrapper.text()

    expect(text).toContain('业务术语对齐')
    expect(text).toContain(ORIGINAL)
    expect(text).toContain('供应商信息')
    expect(text).toContain('供应商')
    expect(text).toContain('供应商编号')
    expect(text).toContain('物料')
    expect(text).toContain('原材料')
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(3)
  })

  it('默认不勾选，替换文本域初始值即原话', () => {
    const wrapper = mountDialog()
    const textarea = wrapper.find('textarea')

    expect(textarea.exists()).toBe(true)
    expect((textarea.element as HTMLTextAreaElement).value).toBe(ORIGINAL)
    expect(isChecked(wrapper, 0)).toBe(false)
  })

  it('勾选 1 对 1 术语 → 自动替换原话并同步文本框', async () => {
    const wrapper = mountDialog()
    // 第 3 个复选框对应「物料 → 原材料」
    await checkbox(wrapper, 2).setValue(true)

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      '看下供应商信息的原材料库存',
    )
    await submitButton(wrapper).trigger('click')
    expect(wrapper.emitted('use-replacement')).toEqual([['看下供应商信息的原材料库存']])
  })

  it('多值术语组内复选框最多选 1 项：勾选新项自动取消旧项', async () => {
    const wrapper = mountDialog()
    await checkbox(wrapper, 0).setValue(true) // 供应商信息 → 供应商
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      '看下供应商的物料库存',
    )

    await checkbox(wrapper, 1).setValue(true) // 供应商信息 → 供应商编号
    expect((checkbox(wrapper, 0).element as HTMLInputElement).checked).toBe(false)
    expect((checkbox(wrapper, 1).element as HTMLInputElement).checked).toBe(true)
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      '看下供应商编号的物料库存',
    )
  })

  it('取消勾选已选项 → 该项恢复为原词', async () => {
    const wrapper = mountDialog()
    await checkbox(wrapper, 0).setValue(true)
    await checkbox(wrapper, 0).setValue(false)

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(ORIGINAL)
  })

  it('同一术语出现多次时只在 UI 成一组，勾选后同时替换所有出现位置', async () => {
    const original = '核对供应商的账款与供应商的发票'
    const matches: TermMatch[] = [
      { term: '供应商', options: ['供应商', '供应商档案'], start: 2, end: 5 },
      { term: '供应商', options: ['供应商', '供应商档案'], start: 9, end: 12 },
    ]
    const wrapper = mountDialog({ original, matches })

    expect(wrapper.findAll('fieldset')).toHaveLength(1)
    expect(wrapper.text()).toContain('出现 2 次')

    await checkbox(wrapper, 1).setValue(true) // 供应商档案
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      '核对供应商档案的账款与供应商档案的发票',
    )
  })

  it('手工修改后派发编辑后的文本（首尾空白裁掉）并给出手动编辑提示', async () => {
    const wrapper = mountDialog()
    await wrapper.find('textarea').setValue('  看下钢材库存，按仓库分组  ')

    expect(wrapper.text()).toContain('已手动编辑')
    await submitButton(wrapper).trigger('click')

    expect(wrapper.emitted('use-replacement')).toEqual([['看下钢材库存，按仓库分组']])
  })

  it('更改勾选会重新生成并覆盖手工编辑的文本', async () => {
    const wrapper = mountDialog()
    await wrapper.find('textarea').setValue('手改内容')
    await checkbox(wrapper, 2).setValue(true)

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      '看下供应商信息的原材料库存',
    )
    expect(wrapper.text()).not.toContain('已手动编辑')
  })

  it('清空后主按钮禁用并给出可读原因，点击不派发事件', async () => {
    const wrapper = mountDialog()
    await wrapper.find('textarea').setValue('')

    const alert = wrapper.find('[role="alert"]')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('不能为空')

    const button = submitButton(wrapper)
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('title')).toContain('不能为空')

    const textarea = wrapper.find('textarea')
    expect(textarea.attributes('aria-invalid')).toBe('true')
    expect(textarea.attributes('aria-describedby')).toContain(alert.attributes('id'))

    await button.trigger('click')
    expect(wrapper.emitted('use-replacement')).toBeUndefined()
  })

  it('纯空白与清空同口径（不能只发空气）', async () => {
    const wrapper = mountDialog()
    await wrapper.find('textarea').setValue('   \n  ')

    expect(submitButton(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.find('[role="alert"]').text()).toContain('不能为空')

    await submitButton(wrapper).trigger('click')
    expect(wrapper.emitted('use-replacement')).toBeUndefined()
  })

  it('恢复为有效文本后按钮重新可用（校验是实时的）', async () => {
    const wrapper = mountDialog()
    await wrapper.find('textarea').setValue('')
    expect(submitButton(wrapper).attributes('disabled')).toBeDefined()

    await wrapper.find('textarea').setValue('看下钢材库存')
    expect(submitButton(wrapper).attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    await submitButton(wrapper).trigger('click')
    expect(wrapper.emitted('use-replacement')).toEqual([['看下钢材库存']])
  })

  it('父级换了待确认内容时勾选与草稿重置（不把上一轮状态带进新一次替换）', async () => {
    const wrapper = mountDialog()
    await checkbox(wrapper, 2).setValue(true)
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).not.toBe(ORIGINAL)

    await wrapper.setProps({
      original: '新物料原话',
      matches: [{ term: '物料', options: ['原材料'], start: 1, end: 3 }],
    })

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('新物料原话')
    expect((checkbox(wrapper, 0).element as HTMLInputElement).checked).toBe(false)
  })

  it('「按原话继续」派发 keep-original', async () => {
    const wrapper = mountDialog()
    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('按原话继续'))!
      .trigger('click')
    expect(wrapper.emitted('keep-original')).toHaveLength(1)
  })

  it('Esc / 关闭 = 按原话继续（不取消整条消息）', async () => {
    const wrapper = mountDialog()
    await wrapper.find('dialog').trigger('cancel')
    expect(wrapper.emitted('keep-original')).toHaveLength(1)
    expect(wrapper.emitted('use-replacement')).toBeUndefined()
  })

  it('发送中按钮、复选框与编辑框都禁用（连点只发一次、发送中不改文本）', () => {
    const wrapper = mountDialog({ busy: true })
    const buttons = wrapper
      .findAll('button')
      .filter((item) => item.text().includes('替换') || item.text().includes('原话'))
    expect(buttons).toHaveLength(2)
    for (const button of buttons) expect(button.attributes('disabled')).toBeDefined()
    for (const box of wrapper.findAll('input[type="checkbox"]')) {
      expect(box.attributes('disabled')).toBeDefined()
    }
    expect(wrapper.find('textarea').attributes('disabled')).toBeDefined()
  })
})
