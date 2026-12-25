import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import type { McpServiceStatus } from '../../api/types'
import McpCapabilityDialog from './McpCapabilityDialog.vue'

function server(overrides: Partial<McpServiceStatus> = {}): McpServiceStatus {
  return {
    name: 'jev_agent',
    transport: 'http',
    status: 'connected',
    title: '排产决策助手',
    description: '提供排产推演与查询',
    tool_count: 2,
    tools: [
      { name: 'run_pipeline', label: '启动推演', description: '启动一次排产推演' },
      { name: 'query_result', label: '查询结果', description: '' },
    ],
    ...overrides,
  }
}

function mountDialog(
  props: { open?: boolean; server?: McpServiceStatus | null } = {},
): VueWrapper {
  return mount(McpCapabilityDialog, {
    props: {
      open: props.open ?? true,
      server: props.server === undefined ? server() : props.server,
    },
    attachTo: document.body,
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('McpCapabilityDialog —— 版式与固定文案', () => {
  it('展示标题、介绍、分区标题、工具卡片网格、三格指标与页脚（标题下仅介绍，无英文服务名）', () => {
    const wrapper = mountDialog()
    expect(wrapper.get('.base-dialog__title').text()).toBe('排产决策助手 能力全景')
    expect(wrapper.get('.base-dialog').attributes('aria-labelledby')).toBe(
      wrapper.get('.base-dialog__title').attributes('id'),
    )
    expect(wrapper.get('.mcp-cap__intro').text()).toBe('提供排产推演与查询')
    expect(wrapper.find('.mcp-cap__service-name').exists()).toBe(false)
    expect(wrapper.get('.mcp-cap__section-title').text()).toBe('工具服务')

    const cards = wrapper.findAll('.mcp-cap__card')
    expect(cards).toHaveLength(2)
    expect(wrapper.find('ul[aria-label="工具能力清单"]').exists()).toBe(true)
    expect(cards[0]!.get('.mcp-cap__card-title').text()).toBe('启动推演')
    expect(cards[0]!.get('.mcp-cap__card-desc').text()).toBe('启动一次排产推演')
    expect(cards[1]!.find('.mcp-cap__card-desc').exists()).toBe(false)
    expect(wrapper.find('.mcp-cap__chip').exists()).toBe(false)
    expect(wrapper.find('.mcp-cap__chips').exists()).toBe(false)
    expect(cards[0]!.attributes('data-accent')).toBe('1')
    expect(cards[1]!.attributes('data-accent')).toBe('2')

    const metrics = wrapper.get('dl.mcp-cap__metrics')
    const titles = metrics.findAll('dt').map((dt) => dt.text())
    expect(titles).toEqual(['工具数', '连接状态', '接入方式'])
    const values = metrics.findAll('dd').map((dd) => dd.text())
    expect(values[0]).toBe('2')
    expect(values[1]).toContain('连接正常')
    expect(values[2]).toBe('HTTP')
    expect(wrapper.get('.mcp-cap__footer').text()).toBe('仅展示该服务已配置的工具能力')
  })

  it('内容区与头部结构分离：头部（标题/关闭按钮）不在可滚动内容区内', () => {
    const wrapper = mountDialog({ server: server({ tools: [] }) })
    const dialog = wrapper.get('.base-dialog').element
    expect(dialog.querySelector('.base-dialog__header')?.contains(dialog.querySelector('.base-dialog__close'))).toBe(true)
    expect(dialog.querySelector('.base-dialog__body')?.contains(dialog.querySelector('.base-dialog__header'))).toBe(false)
    const close = wrapper.get('.base-dialog__close')
    expect(close.attributes('aria-label')).toBe('关闭')
    expect(close.element.tagName).toBe('BUTTON')
  })
})

describe('McpCapabilityDialog —— 状态、空态与兜底', () => {
  it('未配置中文名/介绍/工具说明：标题回退英文服务名，介绍与说明缺省不渲染（不显示占位文案）', () => {
    const wrapper = mountDialog({
      server: server({ title: '', description: '', tool_count: 1, tools: [{ name: 't1', label: '', description: '' }] }),
    })
    expect(wrapper.get('.base-dialog__title').text()).toBe('jev_agent 能力全景')
    expect(wrapper.find('.mcp-cap__intro').exists()).toBe(false)
    expect(wrapper.get('.mcp-cap__card-title').text()).toBe('t1')
    expect(wrapper.find('.mcp-cap__card-desc').exists()).toBe(false)
  })

  it('四态连接状态：正常/失败/未连接/未知（圆点 + 文字）', () => {
    const cases: Array<[McpServiceStatus['status'] | undefined, string, string]> = [
      ['connected', '连接正常', 'success'],
      ['failed', '连接失败', 'error'],
      ['unknown', '未连接', 'pending'],
      [undefined, '未知', 'muted'],
    ]
    for (const [status, label, tone] of cases) {
      const wrapper = mountDialog({ server: { ...server(), status } as McpServiceStatus })
      const statusEl = wrapper.get('.mcp-cap__status')
      expect(statusEl.text()).toContain(label)
      expect(statusEl.attributes('data-tone')).toBe(tone)
      wrapper.unmount()
    }
  })

  it('工具数未知（null）：显示 — 与提示，卡片区显示提示空态', () => {
    const wrapper = mountDialog({
      server: server({ status: 'unknown', tool_count: null, tools: [] }),
    })
    const values = wrapper.findAll('dl.mcp-cap__metrics dd').map((dd) => dd.text())
    expect(values[0]).toBe('—')
    expect(wrapper.get('.mcp-cap__metric-hint').text()).toBe('未配置工具白名单，连接后可查看')
    expect(wrapper.get('.mcp-cap__empty').text()).toBe('未配置工具白名单，连接后可查看')
    expect(wrapper.find('ul[aria-label="工具能力清单"]').exists()).toBe(false)
  })

  it('工具数为 0：显示 0 且卡片区显示暂无可用工具', () => {
    const wrapper = mountDialog({
      server: server({ status: 'failed', transport: 'stdio', tool_count: 0, tools: [] }),
    })
    const values = wrapper.findAll('dl.mcp-cap__metrics dd').map((dd) => dd.text())
    expect(values[0]).toBe('0')
    expect(values[2]).toBe('stdio')
    expect(wrapper.get('.mcp-cap__empty').text()).toBe('暂无可用工具')
    expect(wrapper.find('.mcp-cap__metric-hint').exists()).toBe(false)
  })

  it('工具很多 / 超长文本仍渲染完整 DOM（内容区可滚动由 BaseDialog 保证）', () => {
    const tools = Array.from({ length: 12 }, (_, i) => ({
      name: `tool_${i}_${'x'.repeat(60)}`,
      label: `工具 ${i} ${'长'.repeat(50)}`,
      description: `说明 ${i} ${'长'.repeat(300)}`,
    }))
    const wrapper = mountDialog({
      server: server({
        title: '长'.repeat(60),
        description: '长'.repeat(500),
        tool_count: 12,
        tools,
      }),
    })
    expect(wrapper.findAll('.mcp-cap__card')).toHaveLength(12)
    // 关闭按钮仍是可聚焦按钮
    const close = wrapper.get('.base-dialog__close')
    expect((close.element as HTMLButtonElement).tabIndex).toBeGreaterThanOrEqual(0)
  })
})

describe('McpCapabilityDialog —— 关闭、焦点与可访问性', () => {
  it('Esc / 关闭按钮 / 遮罩点击均 emit close', async () => {
    const wrapper = mountDialog()
    const dialog = wrapper.get('dialog')

    await dialog.trigger('cancel')
    await wrapper.get('.base-dialog__close').trigger('click')
    await dialog.trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(3)
  })

  it('打开后焦点进入弹窗；关闭后焦点回到触发元素', async () => {
    const opener = document.createElement('button')
    opener.textContent = '触发项'
    document.body.appendChild(opener)
    opener.focus()

    const wrapper = mountDialog({ open: false, server: server() })
    await wrapper.setProps({ open: true })
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(document.activeElement?.classList.contains('base-dialog__close')).toBe(true)

    await wrapper.get('.base-dialog__close').trigger('click')
    expect(document.activeElement).toBe(opener)
  })

  it('server 为 null 时不渲染内容', () => {
    const wrapper = mountDialog({ open: false, server: null })
    expect(wrapper.find('.mcp-cap__intro').exists()).toBe(false)
    expect(wrapper.find('.mcp-cap__metrics').exists()).toBe(false)
  })
})
