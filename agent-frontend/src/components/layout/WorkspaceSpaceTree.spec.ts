import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { WorkspaceDir, WorkspaceSpace } from '../../api/types'
import WorkspaceSpaceTree from './WorkspaceSpaceTree.vue'

function dir(name: string, files: Array<{ filename: string; size: number; updated_at: string }> = []): WorkspaceDir {
  return {
    dir: name,
    label: name.split('/').pop() ?? name,
    deletable: true,
    files,
    fields: [],
    upload_extensions: ['.csv', '.xlsx'],
    predefined: false,
  }
}

function prepSpace(dirs: WorkspaceDir[]): WorkspaceSpace {
  return { name: '数据准备', agent_writable: false, upload_extensions: ['.csv', '.xlsx'], dirs }
}

function flatSpace(name: '临时空间', dirs: WorkspaceDir[]): WorkspaceSpace {
  return { name, agent_writable: name === '临时空间', upload_extensions: ['.csv'], dirs }
}

function mountTree(spaces: WorkspaceSpace[], expanded: string[]) {
  return mount(WorkspaceSpaceTree, {
    props: { spaces, expandedSpaces: expanded, expandedDirs: [] },
  })
}

describe('WorkspaceSpaceTree —— 「数据准备」空清单（全部屏蔽）', () => {
  it('展开数据准备空间：给出"未开放目录"空态，而不是空白', () => {
    const wrapper = mountTree([prepSpace([])], ['数据准备'])

    expect(wrapper.text()).toContain('该数字人未开放「数据准备」目录')
  })

  it('有子目录时不出空态，按目录渲染', () => {
    const wrapper = mountTree([prepSpace([dir('数据准备/生产计划')])], ['数据准备'])

    expect(wrapper.text()).not.toContain('该数字人未开放「数据准备」目录')
    expect(wrapper.text()).toContain('生产计划')
  })

  it('未展开空间时不渲染空态（默认全部收起）', () => {
    const wrapper = mountTree([prepSpace([])], [])

    expect(wrapper.text()).not.toContain('该数字人未开放「数据准备」目录')
  })

  it('扁平空间的空态口径不变：临时空间无文件 → "该空间暂无文件"', () => {
    const wrapper = mountTree([flatSpace('临时空间', [dir('临时空间')])], ['临时空间'])

    expect(wrapper.text()).toContain('该空间暂无文件')
    expect(wrapper.text()).not.toContain('未开放「数据准备」目录')
  })
})

describe('WorkspaceSpaceTree —— 后台产出可见（清理 / 下载）', () => {
  const rootFile = { filename: 'a.txt', size: 3, updated_at: '2026-12-19T00:00:00.000Z' }
  const producedFile = {
    filename: 'th_1_out.xlsx',
    size: 8,
    updated_at: '2026-12-19T00:00:00.000Z',
  }

  it('展开临时空间：根目录文件与「后台产出」子目录同屏；展开子目录可预览/下载/删除', async () => {
    const wrapper = mount(WorkspaceSpaceTree, {
      props: {
        spaces: [
          flatSpace('临时空间', [
            dir('临时空间', [rootFile]),
            dir('临时空间/后台产出', [producedFile]),
          ]),
        ],
        expandedSpaces: ['临时空间'],
        expandedDirs: ['临时空间/后台产出'],
      },
    })

    expect(wrapper.text()).toContain('a.txt')
    expect(wrapper.text()).toContain('后台产出')
    expect(wrapper.text()).toContain('th_1_out.xlsx')

    const removeBtn = wrapper
      .findAll('button')
      .find((btn) => btn.attributes('aria-label') === '删除 th_1_out.xlsx')
    expect(removeBtn).toBeDefined()
    await removeBtn!.trigger('click')
    expect(wrapper.emitted('remove')?.[0]).toEqual([
      { dir: '临时空间/后台产出', filename: 'th_1_out.xlsx' },
    ])

    const downloadBtn = wrapper
      .findAll('button')
      .find((btn) => btn.attributes('aria-label') === '下载 th_1_out.xlsx')
    await downloadBtn!.trigger('click')
    expect(wrapper.emitted('download')?.[0]).toEqual([
      { dir: '临时空间/后台产出', filename: 'th_1_out.xlsx' },
    ])
  })

  it('点击「后台产出」目录按钮 emit toggle-dir（可折叠/展开）', async () => {
    const wrapper = mount(WorkspaceSpaceTree, {
      props: {
        spaces: [
          flatSpace('临时空间', [
            dir('临时空间', [rootFile]),
            dir('临时空间/后台产出', [producedFile]),
          ]),
        ],
        expandedSpaces: ['临时空间'],
        expandedDirs: [],
      },
    })

    expect(wrapper.text()).toContain('后台产出')
    expect(wrapper.text()).not.toContain('th_1_out.xlsx')
    const toggle = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('后台产出'))
    await toggle!.trigger('click')
    expect(wrapper.emitted('toggle-dir')?.[0]).toEqual(['临时空间/后台产出'])
  })
})
