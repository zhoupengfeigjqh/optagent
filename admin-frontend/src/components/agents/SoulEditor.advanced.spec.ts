import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import SoulEditor from './SoulEditor.vue'
import { emptySoulDesign } from '../../constants/agent-design'
import type { SoulDesign } from '../../api/types'

function mountEditor(modelValue: SoulDesign = emptySoulDesign()) {
  return mount(SoulEditor, {
    props: {
      modelValue,
      builtinTools: [],
      builtinToolsError: null,
      mountedServices: [],
      mcpServices: [],
    },
  })
}

describe('SoulEditor —— 聚焦阶数（019）', () => {
  function radio(wrapper: ReturnType<typeof mountEditor>, depth: number) {
    return wrapper.find<HTMLInputElement>(`[data-test="intent-focus-depth-${depth}"]`)
  }

  it('渲染 0 / 1 / 2 三个单选，默认选中 0', () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })

    for (const depth of [0, 1, 2]) {
      expect(radio(wrapper, depth).exists()).toBe(true)
      expect(radio(wrapper, depth).element.type).toBe('radio')
    }
    expect(radio(wrapper, 0).element.checked).toBe(true)
    expect(radio(wrapper, 2).element.checked).toBe(false)
  })

  it('选中 2 → `update:modelValue` 携带数字 2', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })

    await radio(wrapper, 2).setValue(true)

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
    expect(emitted.intent_focus_depth).toBe(2)
    expect(emitted.intent_focus).toBe(true)
    expect(emitted.mission).toBe('')
  })

  it('意图聚焦关闭时整组置灰；开启时可用', () => {
    const off = mountEditor()
    for (const depth of [0, 1, 2]) expect(radio(off, depth).element.disabled).toBe(true)

    const on = mountEditor({ ...emptySoulDesign(), intent_focus: true })
    for (const depth of [0, 1, 2]) expect(radio(on, depth).element.disabled).toBe(false)
  })

  it('关闭状态下数值保留：仍回显选中项（再次打开即恢复）', () => {
    const wrapper = mountEditor({
      ...emptySoulDesign(),
      intent_focus: false,
      intent_focus_depth: 2,
    })
    expect(radio(wrapper, 2).element.checked).toBe(true)
  })

  it('关闭意图聚焦只改开关，不动已选阶数', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true, intent_focus_depth: 1 })

    await wrapper.find<HTMLInputElement>('[data-test="intent-focus"]').setValue(false)

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
    expect(emitted.intent_focus).toBe(false)
    expect(emitted.intent_focus_depth).toBe(1)
  })

  it('界面说明上下游去向（上游进提示、下游进动作提示）', () => {
    const hint = mountEditor().find('[data-test="intent-focus-depth-hint"]').text()
    expect(hint).toContain('上游')
    expect(hint).toContain('下游')
    expect(hint).toContain('缺省 0 阶')
  })
})

describe('SoulEditor —— 输入重写 / 术语替换开关（027）', () => {
  function checkbox(wrapper: ReturnType<typeof mountEditor>, key: string) {
    return wrapper.find<HTMLInputElement>(`[data-test="${key}"]`)
  }

  it('缺省两个开关都不勾选（新建数字人不多花模型调用）', () => {
    const wrapper = mountEditor()

    expect(checkbox(wrapper, 'input-rewrite').element.checked).toBe(false)
    expect(checkbox(wrapper, 'term-normalize').element.checked).toBe(false)
  })

  it('意图聚焦关闭时置灰；开启时可用', () => {
    const off = mountEditor()
    expect(checkbox(off, 'input-rewrite').element.disabled).toBe(true)
    expect(checkbox(off, 'term-normalize').element.disabled).toBe(true)

    const on = mountEditor({ ...emptySoulDesign(), intent_focus: true })
    expect(checkbox(on, 'input-rewrite').element.disabled).toBe(false)
    expect(checkbox(on, 'term-normalize').element.disabled).toBe(false)
  })

  it('关闭态数值保留：置灰但仍回显勾选（再次打开即恢复）', () => {
    const wrapper = mountEditor({
      ...emptySoulDesign(),
      intent_focus: false,
      input_rewrite: true,
      term_normalize: true,
    })

    expect(checkbox(wrapper, 'input-rewrite').element.checked).toBe(true)
    expect(checkbox(wrapper, 'term-normalize').element.checked).toBe(true)
    expect(checkbox(wrapper, 'input-rewrite').element.disabled).toBe(true)
  })

  it('勾选上抛布尔值，且不影响另一个开关', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })

    await checkbox(wrapper, 'input-rewrite').setValue(true)

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
    expect(emitted.input_rewrite).toBe(true)
    expect(emitted.term_normalize).toBe(false)
    expect(typeof emitted.input_rewrite).toBe('boolean')
  })

  it('关闭意图聚焦只改开关，不动两个新开关的值', async () => {
    const wrapper = mountEditor({
      ...emptySoulDesign(),
      intent_focus: true,
      input_rewrite: true,
      term_normalize: true,
    })

    await wrapper.find<HTMLInputElement>('[data-test="intent-focus"]').setValue(false)

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
    expect(emitted.intent_focus).toBe(false)
    expect(emitted.input_rewrite).toBe(true)
    expect(emitted.term_normalize).toBe(true)
  })

  it('术语替换的前提在界面上写清（没有术语映射集时开启也不生效）', () => {
    const hint = mountEditor().find('[data-test="term-normalize-hint"]').text()

    expect(hint).toContain('仅当该数字人拥有本体术语映射集时，开启本功能才会生效')
  })

  it('输入重写说明只影响聚焦（用户消息与历史仍是原话）', () => {
    const hint = mountEditor().find('[data-test="input-rewrite-hint"]').text()

    expect(hint).toContain('改写只影响本轮聚焦')
    expect(hint).toContain('原话')
  })

  /**
   * 028：任务规划开关（意图聚焦配置区内）。
   *
   * 无障碍口径在组件自身用例内验证（宪章原则四）：原生 checkbox + 整行 label 即键盘可达，
   * 置灰语义与说明文案也要在这里断言，不能留给跨故事复核。
   */
  it('任务规划：意图聚焦关闭时置灰但保留已选值', () => {
    const off = mountEditor({ ...emptySoulDesign(), intent_focus: false, task_planning: true })
    expect(checkbox(off, 'task-planning').element.disabled).toBe(true)
    expect(checkbox(off, 'task-planning').element.checked).toBe(true)

    const on = mountEditor({ ...emptySoulDesign(), intent_focus: true })
    expect(checkbox(on, 'task-planning').element.disabled).toBe(false)
    expect(checkbox(on, 'task-planning').element.checked).toBe(false)
  })

  it('任务规划：勾选上抛布尔值，且不动其它开关', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })

    await checkbox(wrapper, 'task-planning').setValue(true)

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
    expect(emitted.task_planning).toBe(true)
    expect(emitted.input_rewrite).toBe(false)
    expect(emitted.term_normalize).toBe(false)
    expect(typeof emitted.task_planning).toBe('boolean')
  })

  it('任务规划：原生 checkbox + 整行 label（键盘可达）且说明文案写明前提', () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })
    const input = checkbox(wrapper, 'task-planning').element

    expect(input.type).toBe('checkbox')
    expect(input.tabIndex).not.toBe(-1)
    expect(input.closest('label')).not.toBeNull()

    const hint = wrapper.find('[data-test="task-planning-hint"]').text()
    expect(hint).toContain('需同时开启意图聚焦')
  })

  it('任务规划：关闭意图聚焦只改开关，不丢本开关的值', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true, task_planning: true })

    await wrapper.find<HTMLInputElement>('[data-test="intent-focus"]').setValue(false)

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
    expect(emitted.intent_focus).toBe(false)
    expect(emitted.task_planning).toBe(true)
  })
})
