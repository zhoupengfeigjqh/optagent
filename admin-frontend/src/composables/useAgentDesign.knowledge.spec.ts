/**
 * 单元测试：数字人设计态的知识库挂载字段（US1）
 *
 * 与主用例文件拆开，避免单文件超过 500 行（宪章原则一）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentDesign } from './useAgentDesign'

const getAgent = vi.fn()
const createAgent = vi.fn()
const updateAgent = vi.fn()

vi.mock('../api/agents', () => ({
  getAgent: (...a: unknown[]) => getAgent(...a),
  createAgent: (...a: unknown[]) => createAgent(...a),
  updateAgent: (...a: unknown[]) => updateAgent(...a),
  listAgents: vi.fn(),
  deleteAgent: vi.fn(),
}))

const DESIGN = {
  name: 'demo',
  soul: {
    intro: '简介',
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
  },
  mcp_services: ['ocr'],
  skills: [],
  ontologies: [],
  scenario: { scenario: '生产', data_prep_dirs: ['生产计划'] },
  abnormal: false,
  abnormal_reason: null,
  updated_at: '2026-09-15T00:00:00.000Z',
  revision: 3,
}

const DEFAULT_SEARCH = {
  mode: 'vector' as const,
  top_k: 5,
  summary_threshold: 0.5,
  text_threshold: 0.5,
}

beforeEach(() => {
  getAgent.mockReset().mockResolvedValue(DESIGN)
  createAgent.mockReset()
  updateAgent.mockReset()
})

describe('useAgentDesign —— 知识库字段（US1）', () => {
  it('load 旧档缺知识库字段：归一为空挂载与 vector/5/0.5/0.5', async () => {
    getAgent.mockResolvedValue({
      ...DESIGN,
      knowledge_bases: undefined,
      knowledge_search: undefined,
    })
    const editor = useAgentDesign()
    await editor.load('demo')

    expect(editor.draft.value.knowledge_bases).toEqual([])
    expect(editor.draft.value.knowledge_search).toEqual(DEFAULT_SEARCH)
    expect(editor.dirty.value).toBe(false)
  })

  it('load 旧档 knowledge_search 缺阈值字段：补默认 0.5/0.5', async () => {
    getAgent.mockResolvedValue({
      ...DESIGN,
      knowledge_bases: [],
      knowledge_search: { mode: 'hybrid', top_k: 8 },
    })
    const editor = useAgentDesign()
    await editor.load('demo')

    expect(editor.draft.value.knowledge_search).toEqual({
      mode: 'hybrid',
      top_k: 8,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    })
    expect(editor.dirty.value).toBe(false)
  })

  it('save 合法知识库配置：随载荷提交（含阈值）', async () => {
    createAgent.mockResolvedValue({ ...DESIGN, name: 'demo2', revision: 1 })
    const editor = useAgentDesign()
    editor.draft.value.name = 'demo2'
    editor.draft.value.knowledge_bases = ['手册']
    editor.draft.value.knowledge_search = {
      mode: 'hybrid',
      top_k: 8,
      summary_threshold: 0.65,
      text_threshold: 0.35,
    }

    expect(await editor.save()).not.toBeNull()
    expect(createAgent.mock.calls[0]?.[0]).toMatchObject({
      knowledge_bases: ['手册'],
      knowledge_search: {
        mode: 'hybrid',
        top_k: 8,
        summary_threshold: 0.65,
        text_threshold: 0.35,
      },
    })
  })

  it('save 召回数上界 30 与阈值边界 0/1：随载荷提交', async () => {
    createAgent.mockResolvedValue({ ...DESIGN, name: 'demo2', revision: 1 })
    const editor = useAgentDesign()
    editor.draft.value.name = 'demo2'
    editor.draft.value.knowledge_search = {
      mode: 'vector',
      top_k: 30,
      summary_threshold: 0,
      text_threshold: 1,
    }

    expect(await editor.save()).not.toBeNull()
    expect(createAgent.mock.calls[0]?.[0]).toMatchObject({
      knowledge_search: {
        mode: 'vector',
        top_k: 30,
        summary_threshold: 0,
        text_threshold: 1,
      },
    })
  })

  it('save 非法检索方式 / top_k / 阈值 / 超量挂载：早退且不发请求（错误可读）', async () => {
    const editor = useAgentDesign()
    editor.draft.value.name = 'demo2'
    const cases: Array<{ apply: () => void; message?: string }> = [
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, mode: 'bm25' as never }
        },
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, top_k: 0 }
        },
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, top_k: 31 }
        },
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, top_k: 1.5 }
        },
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, summary_threshold: -0.1 }
        },
        message: '摘要召回阈值',
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, summary_threshold: 1.1 }
        },
        message: '摘要召回阈值',
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, text_threshold: -1 }
        },
        message: '切片召回阈值',
      },
      {
        apply: () => {
          editor.draft.value.knowledge_search = { ...DEFAULT_SEARCH, text_threshold: Number.NaN }
        },
        message: '切片召回阈值',
      },
      {
        apply: () => {
          editor.draft.value.knowledge_bases = Array.from({ length: 21 }, (_, i) => `库${i}`)
        },
      },
    ]
    for (const item of cases) {
      item.apply()
      expect(await editor.save()).toBeNull()
      expect(editor.error.value?.code).toBe('VALIDATION_FAILED')
      expect(editor.error.value?.message).toBeTruthy()
      if (item.message) expect(editor.error.value?.message).toContain(item.message)
    }
    expect(createAgent).not.toHaveBeenCalled()
    expect(updateAgent).not.toHaveBeenCalled()
  })

  it('dirty：仅修改知识库字段或阈值也算已修改', async () => {
    const editor = useAgentDesign()
    await editor.load('demo')
    expect(editor.dirty.value).toBe(false)

    editor.draft.value.knowledge_bases = ['手册']
    expect(editor.dirty.value).toBe(true)
  })

  it('dirty：仅修改摘要/切片阈值也算已修改', async () => {
    const editor = useAgentDesign()
    await editor.load('demo')
    editor.draft.value.knowledge_search.summary_threshold = 0.6
    expect(editor.dirty.value).toBe(true)
  })

  it('带复制源：知识库挂载与检索参数（含阈值）一并带走，且数组/对象不共享引用', async () => {
    getAgent.mockResolvedValue({
      ...DESIGN,
      knowledge_bases: ['手册', '规章'],
      knowledge_search: { mode: 'hybrid', top_k: 7, summary_threshold: 0.6, text_threshold: 0.4 },
    })
    const editor = useAgentDesign()
    await editor.resetToCopy('副本', 'demo')

    expect(editor.draft.value.knowledge_bases).toEqual(['手册', '规章'])
    expect(editor.draft.value.knowledge_search).toEqual({
      mode: 'hybrid',
      top_k: 7,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    })
    editor.draft.value.knowledge_bases.push('新增库')
    editor.draft.value.knowledge_search.top_k = 9
    editor.draft.value.knowledge_search.summary_threshold = 0.9
    expect(editor.saved.value).toBeNull()
    expect(editor.dirty.value).toBe(true)
  })
})
