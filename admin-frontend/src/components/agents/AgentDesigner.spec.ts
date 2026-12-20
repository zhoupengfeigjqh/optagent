import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OntologyCandidate } from '../../api/ontologies'
import AgentDesigner from './AgentDesigner.vue'
import { NEW_AGENT_SENTINEL } from '../../constants/agent-design'
import type { AgentDesign } from '../../api/types'

const createAgent = vi.fn()
const updateAgent = vi.fn()
const getAgent = vi.fn()
const deleteAgent = vi.fn()
const getAgentDeletionImpact = vi.fn()

vi.mock('../../api/agents', () => ({
  createAgent: (...args: unknown[]) => createAgent(...args),
  updateAgent: (...args: unknown[]) => updateAgent(...args),
  getAgent: (...args: unknown[]) => getAgent(...args),
  listAgents: vi.fn(),
  deleteAgent: (...args: unknown[]) => deleteAgent(...args),
  getAgentDeletionImpact: (...args: unknown[]) => getAgentDeletionImpact(...args),
}))

const SOUL: AgentDesign['soul'] = {
  intro: '简介',
  welcome: '欢迎',
  starters: [],
  mission: '你是助手',
  capability_tags: [],
  forbidden: [],
  prompt_extra: '',
  next_action_hints: false,
  next_action_hints_count: 3,
  intent_focus: false,
  intent_focus_depth: 0,
  input_rewrite: false,
  term_normalize: false,
  task_planning: false,
}

const ONTOLOGY_CANDIDATE: OntologyCandidate = {
  metadata: {
    created_at: '2026-07-15 16:05:02',
    deployed_version: 'v1.0',
    scenario_name: '生产调度',
    scenario_id: 1,
    ontology_name: '原材料采购和库存',
    ontology_id: 1,
  },
}

const DESIGN: AgentDesign = {
  name: 'demo',
  soul: SOUL,
  mcp_services: [],
  skills: [],
  ontologies: [],
  scenario: {
    scenario: '生产',
    data_prep_dirs: ['生产计划'],
    data_prep_fields: { 生产计划: [{ name: '产线编号', type: 'string', required: true }] },
  },
  abnormal: false,
  abnormal_reason: null,
  updated_at: '2026-09-15T00:00:00.000Z',
  revision: 3,
}

function mountDesigner(
  name = NEW_AGENT_SENTINEL,
  design: AgentDesign | null = null,
  initial: { name: string; copyFrom: string | null } | null = null,
) {
  return mount(AgentDesigner, {
    props: {
      name,
      design,
      initial,
      builtinTools: [],
      builtinToolsError: null,
      mcpServices: [],
      skills: [],
      ontologies: [],
      initialTab: null,
    },
  })
}

beforeEach(() => {
  createAgent.mockReset()
  updateAgent.mockReset()
  getAgent.mockReset()
  deleteAgent.mockReset()
  getAgentDeletionImpact.mockReset()
  // 默认：无关联用户、无待失效链接（个别用例再覆盖）
  getAgentDeletionImpact.mockResolvedValue({
    name: 'demo',
    code: 'DH-ABCDE',
    linked_users: [],
    active_register_links: 0,
  })
})

describe('AgentDesigner', () => {
  it('配置以分区（页签）承载，导航深度不超过两级（FR-016、FR-053）', () => {
    const wrapper = mountDesigner()
    const tabs = wrapper.findAll('[role="tab"]').map((t) => t.text())
    expect(tabs).toEqual(['SOUL', 'MCP 服务', 'SKILL', '本体', '知识库', '文件空间场景'])
  })

  it('新建时标题为「新建数字人」，编辑时为设计态标题', async () => {
    expect(mountDesigner().text()).toContain('新建数字人')

    getAgent.mockResolvedValue(DESIGN)
    const editing = mountDesigner('demo')
    await flushPromises()
    expect(editing.text()).toContain('设计数字人：demo')
  })

  it('名称在设计器内只读：由弹窗确定、创建后不可修改（FR-015）', () => {
    const wrapper = mountDesigner(NEW_AGENT_SENTINEL, null, {
      name: '生产计划助手',
      copyFrom: null,
    })

    const input = wrapper.find('#agent-name')
    expect(wrapper.text()).toContain('数字人名称')
    expect(input.attributes('readonly')).toBeDefined()
    expect(input.attributes('aria-readonly')).toBe('true')
    expect((input.element as HTMLInputElement).value).toBe('生产计划助手')
    expect(wrapper.text()).toContain('创建后不可修改')
  })

  it('新建初值带复制源：以源数字人的五类配置为模板，名称取新名称', async () => {
    getAgent.mockResolvedValue(DESIGN)
    const wrapper = mountDesigner(NEW_AGENT_SENTINEL, null, {
      name: '副本',
      copyFrom: 'demo',
    })
    await flushPromises()

    expect(getAgent).toHaveBeenCalledWith('demo')
    expect((wrapper.find('#agent-name').element as HTMLInputElement).value).toBe('副本')
    expect((wrapper.find('#soul-intro').element as HTMLInputElement).value).toBe('简介')
  })

  it('复制源已不可读：降级为空草稿但保留名称，并发出可读原因', async () => {
    getAgent.mockRejectedValue({ code: 'ADM_AGENT_NOT_FOUND', message: 'raw backend msg' })
    const wrapper = mountDesigner(NEW_AGENT_SENTINEL, null, {
      name: '副本',
      copyFrom: 'gone',
    })
    await flushPromises()

    expect((wrapper.find('#agent-name').element as HTMLInputElement).value).toBe('副本')
    expect(wrapper.emitted('error')?.[0]?.[0]).toContain('ADM_AGENT_NOT_FOUND')
    expect(wrapper.text()).not.toContain('raw backend msg')
  })

  it('保存成功发出 saved 事件（FR-017）', async () => {
    createAgent.mockResolvedValue({ ...DESIGN, name: '新数字人' })
    const wrapper = mountDesigner(NEW_AGENT_SENTINEL, null, { name: '新数字人', copyFrom: null })

    await wrapper.findAll('[role="tab"]')[0]?.trigger('click')
    const save = wrapper.findAll('button').find((b) => b.text().includes('保存'))
    await save?.trigger('click')
    await flushPromises()

    expect(createAgent).toHaveBeenCalledTimes(1)
    expect(createAgent.mock.calls[0]?.[0]).toMatchObject({ name: '新数字人' })
    expect(wrapper.emitted('saved')?.[0]?.[0]).toMatchObject({ name: '新数字人' })
  })

  it('存在失效知识库引用：保存被阻止并提示移除，不发更新请求（US3）', async () => {
    const broken: AgentDesign = {
      ...DESIGN,
      knowledge_bases: ['已删库'],
      knowledge_search: { mode: 'vector', top_k: 5, summary_threshold: 0.5, text_threshold: 0.5 },
    }
    getAgent.mockResolvedValue(broken)
    const wrapper = mount(AgentDesigner, {
      props: {
        name: 'demo',
        design: null,
        initial: null,
        builtinTools: [],
        builtinToolsError: null,
        mcpServices: [],
        skills: [],
        ontologies: [],
        knowledgeBases: [],
        initialTab: 'knowledge',
      },
    })
    await flushPromises()

    const save = wrapper.findAll('button').find((b) => b.text().includes('保存'))
    await save?.trigger('click')
    await flushPromises()

    expect(updateAgent).not.toHaveBeenCalled()
    expect(createAgent).not.toHaveBeenCalled()
    expect(wrapper.emitted('error')?.[0]?.[0]).toContain('已删库')
    expect(wrapper.text()).toContain('已失效')
    expect(wrapper.find('[role="tab"][aria-selected="true"]')?.text()).toBe('知识库')
  })

  it('「本体」页签：候选显示 `{场景名}-{本体名}`，勾选后随保存提交引用值（2026-10-17）', async () => {
    createAgent.mockResolvedValue({ ...DESIGN, name: '新数字人' })
    const wrapper = mount(AgentDesigner, {
      props: {
        name: NEW_AGENT_SENTINEL,
        design: null,
        initial: { name: '新数字人', copyFrom: null },
        builtinTools: [],
        builtinToolsError: null,
        mcpServices: [],
        skills: [],
        ontologies: [ONTOLOGY_CANDIDATE],
        initialTab: 'ontologies',
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('生产调度-原材料采购和库存')
    await wrapper.find('input[type="checkbox"]').setValue(true)

    const save = wrapper.findAll('button').find((b) => b.text().includes('保存'))
    await save?.trigger('click')
    await flushPromises()

    expect(createAgent.mock.calls[0]?.[0]).toMatchObject({
      ontologies: ['生产调度/原材料采购和库存'],
    })
  })

  it('保存失败：发出 error 且错误按码给出可读文案（不展示后端 message）', async () => {
    createAgent.mockRejectedValue({ code: 'ADM_AGENT_NAME_TAKEN', message: 'raw backend msg' })
    const wrapper = mountDesigner(NEW_AGENT_SENTINEL, null, { name: 'demo', copyFrom: null })

    const save = wrapper.findAll('button').find((b) => b.text().includes('保存'))
    await save?.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('error')?.[0]?.[0]).toContain('ADM_AGENT_NAME_TAKEN')
    expect(wrapper.find('[role="alert"]').text()).toContain('数字人名称已存在或非法')
    expect(wrapper.text()).not.toContain('raw backend msg')
  })

  it('有未保存修改时返回需二次确认（不静默丢弃）', async () => {
    const wrapper = mountDesigner(NEW_AGENT_SENTINEL, null, { name: '改过的名字', copyFrom: null })

    const back = wrapper.findAll('button').find((b) => b.text().includes('返回列表'))
    await back?.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('back')).toBeUndefined()
    const dialog = wrapper.findAll('dialog').find((d) => d.text().includes('放弃未保存的修改'))
    expect(dialog).toBeTruthy()
  })

  it('无修改时返回直接生效', async () => {
    const wrapper = mountDesigner()
    const back = wrapper.findAll('button').find((b) => b.text().includes('返回列表'))
    await back?.trigger('click')
    expect(wrapper.emitted('back')).toHaveLength(1)
  })

  it('内置工具目录不可读时在快速上手弹窗给出提示（不再有独立工具配置分区）', async () => {
    const wrapper = mount(AgentDesigner, {
      props: {
        name: NEW_AGENT_SENTINEL,
        design: null,
        initial: null,
        builtinTools: [],
        builtinToolsError: 'ADM_RUNTIME_UNREACHABLE：运行环境不可达',
        mcpServices: [],
        skills: [],
        ontologies: [],
        initialTab: 'soul',
      },
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('内置工具目录不可读')

    await wrapper.find('[data-test="open-quick-start"]').trigger('click')
    await wrapper.find('[data-test="quick-start-add"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('内置工具目录不可读')
  })
})

describe('AgentDesigner —— 删除数字人（2026-09-16）', () => {
  it('编辑已有数字人：标题栏「保存」左侧有红色删除入口；新建态没有', async () => {
    getAgent.mockResolvedValue(DESIGN)
    const editing = mountDesigner('demo')
    await flushPromises()

    const headerButtons = editing.find('.agent-designer__header').findAll('button')
    expect(headerButtons.map((b) => b.text())).toEqual(['← 返回列表', '删除', '保存'])
    expect(headerButtons[1]?.classes()).toContain('btn--danger')

    const newHeader = mountDesigner().find('.agent-designer__header')
    expect(newHeader.findAll('button').map((b) => b.text())).toEqual(['← 返回列表', '保存'])
  })

  it('删除需二次确认，并明确提示"无法恢复"（确认前不调接口）', async () => {
    getAgent.mockResolvedValue(DESIGN)
    const wrapper = mountDesigner('demo')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()

    const dialog = wrapper.find('[data-test="agent-delete-dialog"]')
    expect(dialog.attributes('open')).toBeDefined()
    expect(dialog.text()).toContain('无法恢复')
    expect(deleteAgent).not.toHaveBeenCalled()
  })

  it('确认后删除并发出 deleted（父组件据此退回列表）', async () => {
    getAgent.mockResolvedValue(DESIGN)
    deleteAgent.mockResolvedValue(undefined)
    const wrapper = mountDesigner('demo')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    await wrapper.find('[data-test="agent-delete-dialog"] [data-test="confirm"]').trigger('click')
    await flushPromises()

    expect(deleteAgent).toHaveBeenCalledWith('demo')
    expect(wrapper.emitted('deleted')?.[0]).toEqual(['demo'])
  })

  it('被用户关联时服务端拒绝（FR-021）：给出可读原因、不发 deleted', async () => {
    getAgent.mockResolvedValue(DESIGN)
    deleteAgent.mockRejectedValue({ code: 'AGENT_IN_USE', message: 'raw backend msg' })
    const wrapper = mountDesigner('demo')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    await wrapper.find('[data-test="agent-delete-dialog"] [data-test="confirm"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('deleted')).toBeUndefined()
    expect(wrapper.emitted('error')?.[0]?.[0]).toContain('AGENT_IN_USE')
  })

  it('确认弹窗提前告知：本次删除会有 N 条注册链接失效（2026-11-27）', async () => {
    getAgent.mockResolvedValue(DESIGN)
    getAgentDeletionImpact.mockResolvedValue({
      name: 'demo',
      code: 'DH-ABCDE',
      linked_users: [],
      active_register_links: 2,
    })
    const wrapper = mountDesigner('demo')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()

    const dialog = wrapper.find('[data-test="agent-delete-dialog"]')
    expect(getAgentDeletionImpact).toHaveBeenCalledWith('demo')
    expect(dialog.text()).toContain('请注意，本次删除会有 2 条注册链接失效')
    expect(deleteAgent).not.toHaveBeenCalled()
  })

  it('被用户关联时提前告知会失败，而不是等点了确认才报错', async () => {
    getAgent.mockResolvedValue(DESIGN)
    getAgentDeletionImpact.mockResolvedValue({
      name: 'demo',
      code: 'DH-ABCDE',
      linked_users: ['u_001'],
      active_register_links: 0,
    })
    const wrapper = mountDesigner('demo')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="agent-delete-dialog"]').text()).toContain('请先解除关联')
  })

  it('影响面取不到时不阻断删除：弹窗仍可打开，判定交给服务端', async () => {
    getAgent.mockResolvedValue(DESIGN)
    getAgentDeletionImpact.mockRejectedValue({ code: 'NOT_FOUND', message: 'x' })
    const wrapper = mountDesigner('demo')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()

    const dialog = wrapper.find('[data-test="agent-delete-dialog"]')
    expect(dialog.attributes('open')).toBeDefined()
    expect(dialog.text()).toContain('无法恢复')
  })
})
