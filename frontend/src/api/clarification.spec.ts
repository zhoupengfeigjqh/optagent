/**
 * 单元测试：意图澄清的提交封装（031）。
 *
 * 关注点只有两条：请求打到**独立端点** `/clarification`，
 * 以及错误码原样透出（前端据此决定"保留弹窗"还是"关闭"）。
 */
import { describe, expect, it, vi } from 'vitest'
import { createClarificationApi } from './clarification'
import { createHttpClient } from './http'

function apiWith(body: unknown, status = 200) {
  const fetchImpl = vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  )
  const client = createHttpClient({ fetchImpl: fetchImpl as unknown as typeof fetch })
  return { api: createClarificationApi(client), fetchImpl }
}

describe('createClarificationApi', () => {
  it('提交到独立端点 /clarification，请求体原样发出', async () => {
    const { api, fetchImpl } = apiWith({ accepted: true, result: 'settled' })

    const response = await api.submitClarification('th_1', {
      clarification_id: 'c_1',
      action: 'submit',
      selected: ['b:1::B1'],
    })

    expect(response).toEqual({ accepted: true, result: 'settled' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/api/threads/th_1/clarification')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      clarification_id: 'c_1',
      action: 'submit',
      selected: ['b:1::B1'],
    })
  })

  it('线程 id 做 URL 编码', async () => {
    const { api, fetchImpl } = apiWith({ accepted: true, result: 'settled' })

    await api.submitClarification('th 1', { clarification_id: 'c_1', action: 'reject' })

    expect(String((fetchImpl.mock.calls[0] as unknown as [string])[0])).toContain(
      '/api/threads/th%201/clarification',
    )
  })

  it('幂等：重复提交返回 already-resolved', async () => {
    const { api } = apiWith({ accepted: true, result: 'already-resolved' })

    const response = await api.submitClarification('th_1', {
      clarification_id: 'c_1',
      action: 'submit',
      selected: ['b:1::B1'],
    })

    expect(response.result).toBe('already-resolved')
  })

  it('400 CLARIFICATION_INVALID：错误码原样透出（前端据此保留弹窗）', async () => {
    const { api } = apiWith(
      { error: { code: 'CLARIFICATION_INVALID', message: '请至少选择 1 个聚焦点' } },
      400,
    )

    await expect(
      api.submitClarification('th_1', {
        clarification_id: 'c_1',
        action: 'submit',
        selected: [],
      }),
    ).rejects.toMatchObject({ code: 'CLARIFICATION_INVALID' })
  })

  it('404 / 409：错误码原样透出', async () => {
    const { api: notFound } = apiWith(
      { error: { code: 'CLARIFICATION_NOT_FOUND', message: '澄清不存在' } },
      404,
    )
    await expect(
      notFound.submitClarification('th_1', { clarification_id: 'c_x', action: 'reject' }),
    ).rejects.toMatchObject({ code: 'CLARIFICATION_NOT_FOUND' })

    const { api: expired } = apiWith(
      { error: { code: 'CLARIFICATION_EXPIRED', message: '已超时' } },
      409,
    )
    await expect(
      expired.submitClarification('th_1', { clarification_id: 'c_x', action: 'reject' }),
    ).rejects.toMatchObject({ code: 'CLARIFICATION_EXPIRED' })
  })
})