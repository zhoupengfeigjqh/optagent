/**
 * 单元测试：澄清事件的流式解码（031）。
 *
 * 两条硬要求：候选**只保留 id + label**（其余是数据层字段），
 * 结构非法时**整条丢弃**（返回 null），不产生半截弹窗。
 */
import { describe, expect, it } from 'vitest'
import { decodeStreamEvent } from './messages'

const DATA = {
  clarification_id: 'c_1',
  title: '请问你想聚焦哪方面信息（可多选）',
  options: [
    {
      id: 'b:1::B1',
      label: '创建采购单',
      description: 'B1',
      group: '原材料采购和库存',
      tags: ['写行为', 'PurchaseRecord'],
      score: 0.7,
    },
  ],
  min_select: 1,
  allow_skip: true,
  timeout_seconds: 300,
}

function decode(data: unknown) {
  return decodeStreamEvent({
    event: 'intent_clarification_request',
    data: JSON.stringify(data),
  })
}

describe('decodeStreamEvent：意图澄清（031）', () => {
  it('解析澄清事件：只保留 id + label，其余数据层字段丢弃', () => {
    expect(decode(DATA)).toEqual({
      type: 'intent_clarification_request',
      data: {
        clarification_id: 'c_1',
        title: '请问你想聚焦哪方面信息（可多选）',
        options: [{ id: 'b:1::B1', label: '创建采购单' }],
        min_select: 1,
        allow_skip: true,
        timeout_seconds: 300,
      },
    })
  })

  it('缺 clarification_id → 整条丢弃', () => {
    expect(decode({ ...DATA, clarification_id: '' })).toBeNull()
  })

  it('options 非数组 → 整条丢弃', () => {
    expect(decode({ ...DATA, options: 'not-an-array' })).toBeNull()
  })

  it('options 为空数组 → 整条丢弃', () => {
    expect(decode({ ...DATA, options: [] })).toBeNull()
  })

  it('候选缺 label → 整条丢弃（不留半截候选）', () => {
    expect(decode({ ...DATA, options: [{ id: 'b:1::B1' }] })).toBeNull()
  })

  it('缺省值兜底：title / min_select / timeout_seconds', () => {
    expect(
      decode({
        clarification_id: 'c_1',
        options: [{ id: 'b:1::B1', label: '创建采购单' }],
      }),
    ).toEqual({
      type: 'intent_clarification_request',
      data: {
        clarification_id: 'c_1',
        title: '请问你想聚焦哪方面信息（可多选）',
        options: [{ id: 'b:1::B1', label: '创建采购单' }],
        min_select: 1,
        allow_skip: true,
        timeout_seconds: 300,
      },
    })
  })

  it('既有工具确认事件解码不受影响', () => {
    const event = decodeStreamEvent({
      event: 'interaction_request',
      data: JSON.stringify({
        interaction_id: 'i_1',
        call_id: 'c1',
        tool_name: 'QueryPurchaseRecords',
        title: '确认调用参数',
        schema: { type: 'object', properties: {} },
        proposed_args: { a: 1 },
        required: ['a'],
        timeout_seconds: 300,
      }),
    })

    expect(event?.type).toBe('interaction_request')
  })
})