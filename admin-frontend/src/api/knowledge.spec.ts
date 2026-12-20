import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./http', () => ({
  http: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
    request: vi.fn(),
  },
}))

import { http } from './http'
import { knowledgeApi } from './knowledge'

const get = vi.mocked(http.get)
const post = vi.mocked(http.post)
const put = vi.mocked(http.put)
const del = vi.mocked(http.del)
const request = vi.mocked(http.request)

beforeEach(() => {
  vi.clearAllMocks()
  get.mockResolvedValue({} as never)
  post.mockResolvedValue({} as never)
  put.mockResolvedValue({} as never)
  del.mockResolvedValue({} as never)
  request.mockResolvedValue({} as never)
})

describe('knowledgeApi —— 路径与方法映射', () => {
  it('库级 CRUD 与列表', async () => {
    await knowledgeApi.list(3)
    expect(get).toHaveBeenCalledWith('/api/admin/knowledge', { page: 3 })

    await knowledgeApi.serviceStatus()
    expect(get).toHaveBeenCalledWith('/api/admin/knowledge/service-status')

    await knowledgeApi.create({ name: '手册' })
    expect(post).toHaveBeenCalledWith('/api/admin/knowledge', { name: '手册' })

    await knowledgeApi.get('手册/一')
    expect(get).toHaveBeenCalledWith('/api/admin/knowledge/%E6%89%8B%E5%86%8C%2F%E4%B8%80')

    await knowledgeApi.update('手册', { description: 'd' })
    expect(put).toHaveBeenCalledWith('/api/admin/knowledge/%E6%89%8B%E5%86%8C', {
      description: 'd',
    })

    await knowledgeApi.remove('手册')
    expect(del).toHaveBeenCalledWith('/api/admin/knowledge/%E6%89%8B%E5%86%8C')
  })

  it('文件级 CRUD 与切片', async () => {
    const file = 'f/1'

    await knowledgeApi.listFiles('手册')
    expect(get).toHaveBeenCalledWith('/api/admin/knowledge/%E6%89%8B%E5%86%8C/files')

    await knowledgeApi.getFile('手册', file)
    expect(get).toHaveBeenCalledWith(
      `/api/admin/knowledge/%E6%89%8B%E5%86%8C/files/${encodeURIComponent(file)}`,
    )

    await knowledgeApi.updateFileRule('手册', file, null)
    expect(put).toHaveBeenCalledWith(
      `/api/admin/knowledge/%E6%89%8B%E5%86%8C/files/${encodeURIComponent(file)}`,
      { rule_override: null },
    )

    await knowledgeApi.sliceFile('手册', file)
    expect(post).toHaveBeenCalledWith(
      `/api/admin/knowledge/%E6%89%8B%E5%86%8C/files/${encodeURIComponent(file)}/slice`,
    )

    await knowledgeApi.deleteFile('手册', file)
    expect(del).toHaveBeenCalledWith(
      `/api/admin/knowledge/%E6%89%8B%E5%86%8C/files/${encodeURIComponent(file)}`,
    )
  })

  it('上传使用 multipart 且字段名固定为 file', async () => {
    const file = new File(['内容'], 'a.txt', { type: 'text/plain' })
    await knowledgeApi.uploadFile('手册', file)
    expect(request).toHaveBeenCalledWith(
      '/api/admin/knowledge/%E6%89%8B%E5%86%8C/files',
      expect.objectContaining({ method: 'POST' }),
    )
    const form = request.mock.calls[0]?.[1]?.body as FormData
    expect(form.get('file')).toBeTruthy()
  })

  it('命中测试透传 query/mode/top_k/summary_threshold/text_threshold', async () => {
    await knowledgeApi.search('手册', {
      query: '苹果',
      mode: 'vector',
      top_k: 8,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    })
    expect(post).toHaveBeenCalledWith('/api/admin/knowledge/%E6%89%8B%E5%86%8C/search', {
      query: '苹果',
      mode: 'vector',
      top_k: 8,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    })
  })
})
