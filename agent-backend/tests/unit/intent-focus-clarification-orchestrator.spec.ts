import { describe, expect, it } from 'vitest';
import { runClarificationStage } from '../../src/domain/intent-focus/clarification-orchestrator.js';
import type { ClarificationCandidateInput } from '../../src/domain/intent-focus/clarification.js';
import type { ClarificationRequestInput } from '../../src/domain/interaction-gate.js';
import type { FocusLayers } from '../../src/domain/intent-focus/types.js';

const LAYERS: FocusLayers = {
  domains: [
    {
      skillName: 'onto-skill',
      isOntology: true,
      ontologyId: 'ont-1',
      ontologyName: '原材料采购和库存',
      score: 0.9,
      order: 0,
    },
  ],
  objects: [],
  capabilities: [],
};

const CANDIDATES: ClarificationCandidateInput[] = [
  {
    name: 'B1',
    title: '创建采购单',
    kind: 'behavior',
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    score: 0.6,
    objectNames: ['PurchaseRecord'],
    opType: 'command',
  },
  {
    name: 'F1',
    title: '统计数量',
    kind: 'function',
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    score: 0.5,
    objectNames: [],
    opType: null,
  },
];

describe('runClarificationStage', () => {
  it('满足判据时发起一次挂起，候选非空', async () => {
    const calls: ClarificationRequestInput[] = [];
    const result = await runClarificationStage(
      { layers: LAYERS, candidates: CANDIDATES },
      {
        gate: {
          requestClarification: async (input) => {
            calls.push(input);
            return { kind: 'submit', selected: ['b:ont-1::B1'] };
          },
        },
      },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.options).toHaveLength(2);
    expect(calls[0]?.title).toBe('请问你想聚焦哪方面信息（可多选）');
    expect(calls[0]?.minSelect).toBe(1);
    expect(calls[0]?.allowSkip).toBe(true);
    expect(result.triggered).toBe(true);
    expect(result.selectedIds).toEqual(['b:ont-1::B1']);
    // 留档候选与下发候选一一对应，但携带数据层全量字段
    expect(result.recordCandidates.map((candidate) => [candidate.id, candidate.kind])).toEqual([
      ['b:ont-1::B1', 'behavior'],
      ['f:ont-1::F1', 'function'],
    ]);
    expect(result.recordCandidates[0]?.object_names).toEqual(['PurchaseRecord']);
  });

  it('无候选时不发起', async () => {
    let called = false;
    const result = await runClarificationStage(
      { layers: LAYERS, candidates: [] },
      {
        gate: {
          requestClarification: async () => {
            called = true;
            return { kind: 'submit', selected: [] };
          },
        },
      },
    );

    expect(called).toBe(false);
    expect(result.triggered).toBe(false);
  });

  it('已有行为条目时不发起（判据不满足）', async () => {
    let called = false;
    const result = await runClarificationStage(
      {
        layers: {
          ...LAYERS,
          capabilities: [
            {
              name: 'B1',
              title: '创建采购单',
              kind: 'behavior',
              opType: 'command',
              ontologyId: 'ont-1',
              domainKey: 'ont-1',
              score: 0.9,
              objectNames: [],
              source: 'auto',
            },
          ],
        },
        candidates: CANDIDATES,
      },
      {
        gate: {
          requestClarification: async () => {
            called = true;
            return { kind: 'submit', selected: [] };
          },
        },
      },
    );

    expect(called).toBe(false);
    expect(result.triggered).toBe(false);
  });

  it('跳过 / 超时 / 中断：一律无用户选择', async () => {
    const skipped = await runClarificationStage(
      { layers: LAYERS, candidates: CANDIDATES },
      { gate: { requestClarification: async () => ({ kind: 'reject', reason: 'user' }) } },
    );
    expect(skipped.outcome).toEqual({ kind: 'reject', reason: 'user' });
    expect(skipped.selectedIds).toEqual([]);

    const expired = await runClarificationStage(
      { layers: LAYERS, candidates: CANDIDATES },
      { gate: { requestClarification: async () => ({ kind: 'expired' }) } },
    );
    expect(expired.outcome).toEqual({ kind: 'expired' });
    expect(expired.selectedIds).toEqual([]);

    const aborted = await runClarificationStage(
      { layers: LAYERS, candidates: CANDIDATES },
      { gate: { requestClarification: async () => ({ kind: 'reject', reason: 'aborted' }) } },
    );
    expect(aborted.outcome).toEqual({ kind: 'reject', reason: 'aborted' });
    expect(aborted.selectedIds).toEqual([]);
  });

  it('挂起期间推进时钟超过聚焦预算：仍正常落定，停留时长计入 pausedMs', async () => {
    let clock = 1_000;
    const result = await runClarificationStage(
      { layers: LAYERS, candidates: CANDIDATES },
      {
        gate: {
          requestClarification: async () => {
            clock += 400_000;
            return { kind: 'submit', selected: ['b:ont-1::B1'] };
          },
        },
        now: () => clock,
      },
    );

    expect(result.outcome).toEqual({ kind: 'submit', selected: ['b:ont-1::B1'] });
    expect(result.pausedMs).toBe(400_000);
    expect(result.waitMs).toBe(400_000);
  });

  it('挂起异常 → 降级不抛（按只有领域层继续）', async () => {
    const result = await runClarificationStage(
      { layers: LAYERS, candidates: CANDIDATES },
      {
        gate: {
          requestClarification: async () => {
            throw new Error('boom');
          },
        },
      },
    );

    expect(result.outcome).toBeNull();
    expect(result.selectedIds).toEqual([]);
    expect(result.triggered).toBe(true);
  });

  it('闸门缺省 → 不发起（澄清不可用）', async () => {
    const result = await runClarificationStage({ layers: LAYERS, candidates: CANDIDATES }, {});

    expect(result.triggered).toBe(false);
    expect(result.selectedIds).toEqual([]);
  });
});