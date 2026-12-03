/**
 * 单元测试：澄清条目进入留档（036 FR-004 / FR-005）。
 *
 * 澄清行为只存在于 `layers.capabilities`（origin='user'），这里验证组装时补进
 * `behaviors` / `tool_tip_behaviors`，关联对象补进 `concepts`，且不产生重复。
 */
import { describe, expect, it } from 'vitest';
import { buildRecordDraft, type RecordInput } from '../../src/domain/intent-focus/record.js';
import type { IntentFocusDisposition } from '../../src/domain/intent-focus/state.js';
import type { CapabilityDecision, FocusCapability, FocusLayers } from '../../src/domain/intent-focus/types.js';

const ONT = 'ont-1';

function decision(name: string, concept: string | null): CapabilityDecision {
  return {
    name,
    title: `${name} 标题`,
    ontologyId: ONT,
    ontologyName: '本体',
    concept,
    score: 0.8,
    index: 0,
  };
}

function capability(overrides: Partial<FocusCapability>): FocusCapability {
  return {
    name: 'B',
    title: '行为',
    kind: 'behavior',
    opType: 'command',
    ontologyId: ONT,
    domainKey: ONT,
    score: 0.5,
    objectNames: [],
    origin: 'judged',
    ...overrides,
  };
}

function layers(overrides: Partial<FocusLayers> = {}): FocusLayers {
  return {
    domains: [
      { skillName: 's', isOntology: true, ontologyId: ONT, ontologyName: '本体', score: 0.9, order: 0 },
    ],
    objects: [],
    capabilities: [],
    ...overrides,
  };
}

function input(overrides: Partial<RecordInput> = {}): RecordInput {
  return {
    threadId: 't1',
    agentName: 'a',
    messageId: null,
    input: '帮我采购',
    inputTruncated: false,
    disposition: 'focused' as IntentFocusDisposition,
    reason: null,
    model: null,
    roundMs: null,
    candidateCount: 1,
    batches: 1,
    truncated: false,
    skills: [],
    capabilities: { behaviors: [decision('B0', 'C0')], functions: [], conceptQueries: [] },
    prompt: '',
    promptTruncated: false,
    warnings: [],
    error: null,
    ...overrides,
  };
}

describe('澄清条目进入留档', () => {
  const clarified = layers({
    objects: [{ name: 'C1', title: '概念1', ontologyId: ONT, domainKey: ONT }],
    capabilities: [
      capability({ name: 'B0', title: '行为0', objectNames: ['C0'] }),
      capability({ name: 'B1', title: '行为1', objectNames: ['C1'], origin: 'user', score: 0.6 }),
    ],
  });

  it('澄清行为进入 behaviors 与 tool_tip_behaviors，标 origin=user', () => {
    const draft = buildRecordDraft(input({ layers: clarified }));
    for (const list of [draft.behaviors, draft.tool_tip_behaviors]) {
      const entry = list.find((item) => item.name === 'B1');
      expect(entry).toMatchObject({ origin: 'user', direction: 'self', hop: 0 });
    }
  });

  it('澄清对象进入 concepts，且与行为 via_concept 可互相反查', () => {
    const draft = buildRecordDraft(input({ layers: clarified }));
    expect(draft.concepts.find((item) => item.name === 'C1')).toMatchObject({
      origin: 'judged',
      direction: 'self',
    });
    expect(draft.behaviors.find((item) => item.name === 'B1')?.via_concept).toBe('C1');
  });

  it('澄清行为排在取数行为之后、发散之前', () => {
    const draft = buildRecordDraft(input({ layers: clarified }));
    const names = draft.behaviors.map((item) => item.name);
    expect(names).toEqual(['B0', 'B1']);
    expect(names.indexOf('B1')).toBeGreaterThan(names.indexOf('B0'));
  });

  it('与判定命中同名时只保留一条', () => {
    const draft = buildRecordDraft(
      input({
        layers: layers({
          capabilities: [capability({ name: 'B0', origin: 'user' })],
        }),
      }),
    );
    expect(draft.behaviors.filter((item) => item.name === 'B0')).toHaveLength(1);
    expect(draft.behaviors[0]!.origin).toBe('judged');
  });

  it('无澄清时 behaviors / concepts 不出现 origin=user', () => {
    const draft = buildRecordDraft(input({ layers: layers() }));
    expect(draft.behaviors.some((item) => item.origin === 'user')).toBe(false);
    expect(draft.tool_tip_behaviors.some((item) => item.origin === 'user')).toBe(false);
  });

  it('未提供 layers 时保持原行为（无澄清补入）', () => {
    const draft = buildRecordDraft(input());
    expect(draft.behaviors).toHaveLength(1);
    expect(draft.behaviors[0]).toMatchObject({ name: 'B0', origin: 'judged', direction: 'self' });
  });
});
