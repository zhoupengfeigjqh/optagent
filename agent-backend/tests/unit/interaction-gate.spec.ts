import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InteractionRequestPayload } from '../../src/domain/interaction-gate.js';
import { InteractionGate } from '../../src/domain/interaction-gate.js';

const INPUT = {
  callId: 'call_1',
  toolName: 'pricing__query_price',
  schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
  proposedArgs: { line: 'L01' },
};

describe('InteractionGate：挂起与恢复', () => {
  it('submit：挂起点恢复并返回用户确认参数', async () => {
    const gate = new InteractionGate();
    const req = gate.request(INPUT);
    const id = gate.snapshot()!.interaction_id;

    expect(gate.settle(id, 'submit', { line: 'L02' })).toMatchObject({ result: 'settled' });
    await expect(req).resolves.toEqual({ kind: 'submit', args: { line: 'L02' } });
    expect(gate.snapshot()).toBeNull();
  });

  it('reject：挂起点以 reject 收尾，原因为用户主动拒绝', async () => {
    const gate = new InteractionGate();
    const req = gate.request(INPUT);
    const id = gate.snapshot()!.interaction_id;

    gate.settle(id, 'reject');
    await expect(req).resolves.toEqual({ kind: 'reject', reason: 'user' });
  });

  it('settle 幂等：重复提交返回首次结果', async () => {
    const gate = new InteractionGate();
    const req = gate.request(INPUT);
    const id = gate.snapshot()!.interaction_id;

    expect(gate.settle(id, 'submit', { line: 'A' })).toMatchObject({ result: 'settled' });
    expect(gate.settle(id, 'submit', { line: 'B' })).toMatchObject({
      result: 'already-resolved',
      outcome: { kind: 'submit', args: { line: 'A' } },
    });
    await expect(req).resolves.toEqual({ kind: 'submit', args: { line: 'A' } });
  });

  it('不存在的 interaction：settle 返回 not-found', () => {
    const gate = new InteractionGate();
    expect(gate.settle('i_nope', 'reject')).toEqual({ result: 'not-found' });
  });

  it('pendingOf 暴露状态与负载（提交前终验取 schema 用）', async () => {
    const gate = new InteractionGate();
    const req = gate.request(INPUT);
    const id = gate.snapshot()!.interaction_id;

    const pending = gate.pendingOf(id);
    expect(pending?.state).toBe('waiting');
    expect(pending?.payload.tool_name).toBe('pricing__query_price');
    expect(pending?.payload.required).toEqual(['line']);
    expect(pending?.payload.proposed_args).toEqual({ line: 'L01' });
    expect(pending?.payload.rules_field).toBeUndefined();
    expect(pending?.payload.title).toContain('确认调用参数');

    gate.settle(id, 'reject');
    await req;
    expect(gate.pendingOf(id)?.state).toBe('resolved');
  });

  it('onCreated 回调收到完整 payload（SSE 广播用）', async () => {
    const created: InteractionRequestPayload[] = [];
    const gate = new InteractionGate({ onCreated: (p) => created.push(p) });
    const req = gate.request(INPUT);
    const id = gate.snapshot()!.interaction_id;

    expect(created).toHaveLength(1);
    expect(created[0]!.interaction_id).toBe(id);
    expect(created[0]!.timeout_seconds).toBe(300);
    gate.settle(id, 'reject');
    await req;
  });

  it('工具级描述进 payload（tool_description；缺省为空串）', async () => {
    const created: InteractionRequestPayload[] = [];
    const gate = new InteractionGate({ onCreated: (p) => created.push(p) });

    const req = gate.request({ ...INPUT, toolDescription: '识别图片中的文字' });
    const id = gate.snapshot()!.interaction_id;
    expect(created[0]!.tool_description).toBe('识别图片中的文字');
    gate.settle(id, 'reject');
    await req;

    const req2 = gate.request(INPUT);
    const id2 = gate.snapshot()!.interaction_id;
    expect(created[1]!.tool_description).toBe('');
    gate.settle(id2, 'reject');
    await req2;
  });

  it('工具人读名称进 tool_label 与标题；缺省/空白回退调用名（恒有值）', async () => {
    const created: InteractionRequestPayload[] = [];
    const gate = new InteractionGate({ onCreated: (p) => created.push(p) });

    const req = gate.request({ ...INPUT, toolLabel: '查询电价' });
    const id = gate.snapshot()!.interaction_id;
    expect(created[0]!.tool_label).toBe('查询电价');
    expect(created[0]!.title).toBe('确认调用参数：查询电价');
    gate.settle(id, 'reject');
    await req;

    const req2 = gate.request({ ...INPUT, toolLabel: '   ' });
    const id2 = gate.snapshot()!.interaction_id;
    expect(created[1]!.tool_label).toBe('pricing__query_price');
    expect(created[1]!.title).toBe('确认调用参数：pricing__query_price');
    gate.settle(id2, 'reject');
    await req2;
  });
});

describe('InteractionGate：超时', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('超时未处理 → outcome expired，并释放等待中的工具', async () => {
    const gate = new InteractionGate();
    const req = gate.request({ ...INPUT, timeoutSeconds: 10 });

    await vi.advanceTimersByTimeAsync(10_000);
    await expect(req).resolves.toEqual({ kind: 'expired' });
  });

  it('超时后再 settle 返回 expired（不可复活）', async () => {
    const gate = new InteractionGate();
    const req = gate.request({ ...INPUT, timeoutSeconds: 10 });
    const id = gate.snapshot()!.interaction_id;

    await vi.advanceTimersByTimeAsync(10_000);
    await req;
    expect(gate.settle(id, 'submit', { line: 'X' })).toEqual({ result: 'expired' });
    expect(gate.pendingOf(id)?.state).toBe('expired');
  });

  it('超时前 settle 则定时器不再触发', async () => {
    const gate = new InteractionGate();
    const req = gate.request({ ...INPUT, timeoutSeconds: 10 });
    const id = gate.snapshot()!.interaction_id;

    gate.settle(id, 'reject');
    await req;
    await vi.advanceTimersByTimeAsync(60_000); // 不抛错、无副作用即可
    expect(gate.waitingCount()).toBe(0);
  });
});

describe('InteractionGate：drain / dispose / 并发上限', () => {
  it('drain：全部挂起点按 reject 收尾，归因为中断而非用户拒绝（run 被 stop 场景）', async () => {
    const gate = new InteractionGate();
    const r1 = gate.request(INPUT);
    const r2 = gate.request({ ...INPUT, callId: 'call_2' });

    gate.drain();
    await expect(r1).resolves.toEqual({ kind: 'reject', reason: 'aborted' });
    await expect(r2).resolves.toEqual({ kind: 'reject', reason: 'aborted' });
  });

  it('dispose 后 request 立即 reject（归因为中断），不新建挂起点', async () => {
    const gate = new InteractionGate();
    gate.dispose();
    await expect(gate.request(INPUT)).resolves.toEqual({ kind: 'reject', reason: 'aborted' });
    expect(gate.snapshot()).toBeNull();
  });

  it('并发上限 3：第 4 个请求 FIFO 排队，前一落定后放行', async () => {
    const created: string[] = [];
    const gate = new InteractionGate({
      maxPending: 3,
      onCreated: (p) => created.push(p.interaction_id),
    });
    const a = gate.request(INPUT);
    const b = gate.request({ ...INPUT, callId: 'c2' });
    const c = gate.request({ ...INPUT, callId: 'c3' });
    expect(created).toHaveLength(3);
    expect(gate.waitingCount()).toBe(3);

    const d = gate.request({ ...INPUT, callId: 'c4' });
    await Promise.resolve();
    expect(created).toHaveLength(3);

    gate.settle(created[0]!, 'reject');
    await a;
    await vi.waitFor(() => expect(created).toHaveLength(4));

    gate.settle(created[3]!, 'submit', { line: 'L09' });
    await expect(d).resolves.toEqual({ kind: 'submit', args: { line: 'L09' } });

    gate.settle(created[1]!, 'reject');
    gate.settle(created[2]!, 'reject');
    await b;
    await c;
  });
});

describe('InteractionGate：算法规则参数字段名（rules_field）', () => {
  it('声明 rulesField 时进 payload 与快照；缺省不写该键', async () => {
    const created: InteractionRequestPayload[] = [];
    const gate = new InteractionGate({ onCreated: (p) => created.push(p) });

    gate.request({ ...INPUT, rulesField: 'rules' });
    expect(gate.snapshot()?.rules_field).toBe('rules');
    expect(created[0]?.rules_field).toBe('rules');

    gate.settle(gate.snapshot()!.interaction_id, 'reject');
    await vi.waitFor(() => expect(gate.waitingCount()).toBe(0));

    gate.request(INPUT);
    expect(gate.snapshot()).not.toHaveProperty('rules_field');
  });
});

describe('InteractionGate：澄清挂起（2026-12-01）', () => {
  const CLARIFICATION = {
    options: [
      {
        id: 'b:ont-1::B1',
        label: '创建采购单',
        description: 'B1',
        group: '原材料采购和库存',
        tags: ['写行为'],
        score: 0.7,
      },
    ],
    minSelect: 1,
    allowSkip: true,
    title: '请问你想聚焦哪方面信息（可多选）',
    timeoutSeconds: 300,
  };

  it('发起澄清挂起：onCreated 收到带 clarification 的负载', async () => {
    const created: InteractionRequestPayload[] = [];
    const gate = new InteractionGate({ onCreated: (payload) => created.push(payload) });
    const req = gate.requestClarification(CLARIFICATION);

    expect(created).toHaveLength(1);
    expect(created[0]?.clarification).toMatchObject({
      title: '请问你想聚焦哪方面信息（可多选）',
      min_select: 1,
      allow_skip: true,
      timeout_seconds: 300,
    });
    expect(created[0]?.clarification?.options[0]).toMatchObject({
      id: 'b:ont-1::B1',
      label: '创建采购单',
    });

    gate.settleClarification(created[0]!.clarification!.clarification_id, 'reject');
    await req;
  });

  it('提交落定：返回选中的候选 id 列表', async () => {
    const gate = new InteractionGate();
    const req = gate.requestClarification(CLARIFICATION);
    const id = gate.clarificationSnapshot()!.clarification_id;

    expect(gate.settleClarification(id, 'submit', ['b:ont-1::B1'])).toMatchObject({
      result: 'settled',
    });
    await expect(req).resolves.toEqual({ kind: 'submit', selected: ['b:ont-1::B1'] });
  });

  it('拒绝（跳过）：按用户主动跳过收尾', async () => {
    const gate = new InteractionGate();
    const req = gate.requestClarification(CLARIFICATION);
    const id = gate.clarificationSnapshot()!.clarification_id;

    gate.settleClarification(id, 'reject');
    await expect(req).resolves.toEqual({ kind: 'reject', reason: 'user' });
  });

  it('超时：按过期收尾', async () => {
    vi.useFakeTimers();
    try {
      const gate = new InteractionGate();
      const req = gate.requestClarification({ ...CLARIFICATION, timeoutSeconds: 1 });
      vi.advanceTimersByTime(1000);
      await expect(req).resolves.toEqual({ kind: 'expired' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('drain：中断收尾（按 aborted）', async () => {
    const gate = new InteractionGate();
    const req = gate.requestClarification(CLARIFICATION);

    gate.drain();
    await expect(req).resolves.toEqual({ kind: 'reject', reason: 'aborted' });
  });

  it('两类挂起互斥：snapshot() 不含澄清，clarificationSnapshot() 不含工具', async () => {
    const gate = new InteractionGate();
    const toolReq = gate.request(INPUT);
    const clarificationReq = gate.requestClarification(CLARIFICATION);

    expect(gate.snapshot()?.clarification).toBeUndefined();
    expect(gate.clarificationSnapshot()?.clarification_id.startsWith('c_')).toBe(true);

    gate.settle(gate.snapshot()!.interaction_id, 'reject');
    gate.settleClarification(gate.clarificationSnapshot()!.clarification_id, 'reject');
    await toolReq;
    await clarificationReq;
  });

  it('澄清负载缺省时既有快照与落定结果不变', async () => {
    const gate = new InteractionGate();
    const req = gate.request(INPUT);
    const id = gate.snapshot()!.interaction_id;

    expect(gate.snapshot()!.clarification).toBeUndefined();
    expect(gate.clarificationSnapshot()).toBeNull();
    expect(gate.settle(id, 'submit', { line: 'L02' })).toMatchObject({ result: 'settled' });
    await expect(req).resolves.toEqual({ kind: 'submit', args: { line: 'L02' } });
  });
});