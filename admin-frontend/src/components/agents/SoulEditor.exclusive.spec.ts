/**
 * 2026-11-30：「任务规划」与「下一步提示」互斥（要么都不选，要么只能二选一）。
 *
 * 两者的产物互斥：规划按步收窄工具逐步执行，下一步提示让模型在收尾时另给一组建议。
 * 界面上以「勾选其一即自动关闭另一个」实现，不做静默丢弃（被关掉的那一项即时反映）。
 *
 * 独立成文件的原因：`SoulEditor.spec.ts` 已近 500 行上限（宪章原则二），
 * 拆分惯例与 `McpCallConfigForm.headers.spec.ts` 一致。
 */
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

function planningBox(wrapper: ReturnType<typeof mountEditor>) {
  return wrapper.find<HTMLInputElement>('[data-test="task-planning"]')
}

function hintsBox(wrapper: ReturnType<typeof mountEditor>) {
  return wrapper.find<HTMLInputElement>('[data-test="next-action-hints"]')
}

function countBox(wrapper: ReturnType<typeof mountEditor>) {
  return wrapper.find<HTMLInputElement>('[data-test="next-action-hints-count"]')
}

function lastEmit(wrapper: ReturnType<typeof mountEditor>): SoulDesign {
  return wrapper.emitted('update:modelValue')?.at(-1)?.[0] as SoulDesign
}

describe('SoulEditor —— 任务规划 / 下一步提示互斥', () => {
  it('勾选任务规划 → 自动关闭下一步提示', async () => {
    const wrapper = mountEditor({
      ...emptySoulDesign(),
      intent_focus: true,
      next_action_hints: true,
    })

    await planningBox(wrapper).setValue(true)

    const emitted = lastEmit(wrapper)
    expect(emitted.task_planning).toBe(true)
    expect(emitted.next_action_hints).toBe(false)
  })

  it('勾选下一步提示 → 自动关闭任务规划', async () => {
    const wrapper = mountEditor({
      ...emptySoulDesign(),
      intent_focus: true,
      task_planning: true,
    })

    await hintsBox(wrapper).setValue(true)

    const emitted = lastEmit(wrapper)
    expect(emitted.next_action_hints).toBe(true)
    expect(emitted.task_planning).toBe(false)
  })

  it('取消其中一个 → 另一个不受影响（结果为都不选）', async () => {
    const wrapper = mountEditor({
      ...emptySoulDesign(),
      intent_focus: true,
      task_planning: true,
    })

    await planningBox(wrapper).setValue(false)

    const emitted = lastEmit(wrapper)
    expect(emitted.task_planning).toBe(false)
    expect(emitted.next_action_hints).toBe(false)
  })

  it('两者都不选 → 勾选任务规划不会带起下一步提示', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })

    await planningBox(wrapper).setValue(true)

    const emitted = lastEmit(wrapper)
    expect(emitted.task_planning).toBe(true)
    expect(emitted.next_action_hints).toBe(false)
  })

  it('任务规划开启 → 下一步提示的条数输入置灰（提示不生效）', async () => {
    const wrapper = mountEditor({ ...emptySoulDesign(), intent_focus: true })

    await planningBox(wrapper).setValue(true)
    await wrapper.setProps({
      modelValue: {
        ...emptySoulDesign(),
        intent_focus: true,
        task_planning: true,
        next_action_hints: false,
      },
    })

    expect(countBox(wrapper).element.disabled).toBe(true)
    expect(wrapper.find('.soul-editor__count').classes()).toContain('soul-editor__count--off')
  })

  it('界面写明两者互斥（组说明与两处开关说明都要写）', () => {
    const wrapper = mountEditor()

    expect(wrapper.find('[data-test="intent-focus-group-hint"]').text()).toContain('互斥')
    expect(wrapper.find('[data-test="task-planning-hint"]').text()).toContain('互斥')
    expect(wrapper.find('[data-test="next-action-hints-hint"]').text()).toContain('互斥')
  })
})
