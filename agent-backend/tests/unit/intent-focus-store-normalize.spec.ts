/**
 * 单元测试：留档 v1 → v2 归一化（036）。
 *
 * 旧行只有 `source`，新形状要 `origin` + `direction`；这里守住映射与「未知值不丢行」。
 */
import { describe, expect, it } from 'vitest';
import { RECORD_SCHEMA_VERSION, normalizeRecord } from '../../src/domain/intent-focus/store.js';

interface Warnings {
  messages: string[];
}

function logger(store: Warnings) {
  return { warn: (msg: string) => store.messages.push(msg) };
}

/** 只带归一化用得到的字段，其余由 `IntensityFocusRecord` 的可选访问兜底 */
function legacyRow(overrides: Record<string, unknown> = {}): unknown {
  return {
    at: '2026-12-01T00:00:00.000Z',
    seq: 7,
    behaviors: [],
    tool_tip_behaviors: [],
    concepts: [],
    ...overrides,
  };
}

describe('normalizeRecord（v1 → v2）', () => {
  it.each([
    ['direct', 'judged', 'self'],
    ['auto', 'judged', 'self'],
    ['concept_query', 'rule', 'self'],
    ['clarified', 'user', 'self'],
    ['upstream', 'judged', 'upstream'],
    ['downstream', 'judged', 'downstream'],
  ])('行为条目 %s → origin=%s / direction=%s', (source, origin, direction) => {
    const record = normalizeRecord(legacyRow({ behaviors: [{ name: 'B', source }] }));
    expect(record.behaviors[0]).toMatchObject({ name: 'B', origin, direction });
    expect('source' in (record.behaviors[0] as object)).toBe(false);
  });

  it('v2 行原样返回，不做二次变换', () => {
    const row = legacyRow({
      schema_version: RECORD_SCHEMA_VERSION,
      behaviors: [{ name: 'B', origin: 'judged', direction: 'self' }],
    });
    expect(normalizeRecord(row)).toBe(row);
  });

  it('旧行补上 schema_version', () => {
    expect(normalizeRecord(legacyRow()).schema_version).toBe(RECORD_SCHEMA_VERSION);
  });

  it('概念条目的 downstream 回退为 self（概念不发散下游）', () => {
    const record = normalizeRecord(
      legacyRow({ concepts: [{ name: 'C', source: 'downstream' }] }),
    );
    expect(record.concepts[0]).toMatchObject({ origin: 'judged', direction: 'self' });
  });

  it('概念条目的 upstream 保留为 upstream', () => {
    const record = normalizeRecord(legacyRow({ concepts: [{ name: 'C', source: 'upstream' }] }));
    expect(record.concepts[0]).toMatchObject({ origin: 'judged', direction: 'upstream' });
  });

  it('三层能力条目只映射 origin，不写 direction', () => {
    const record = normalizeRecord(
      legacyRow({
        layers: {
          domains: [],
          objects: [],
          capabilities: [{ name: 'Cap', source: 'concept_query' }],
        },
      }),
    );
    const capability = record.layers!.capabilities[0] as unknown as Record<string, unknown>;
    expect(capability.origin).toBe('rule');
    expect('source' in capability).toBe(false);
    expect('direction' in capability).toBe(false);
  });

  it('未知来源值告警并回退 judged / self，整行保留', () => {
    const store: Warnings = { messages: [] };
    const record = normalizeRecord(
      legacyRow({ behaviors: [{ name: 'B', source: 'legacy-unknown' }] }),
      logger(store),
    );
    expect(record.behaviors).toHaveLength(1);
    expect(record.behaviors[0]).toMatchObject({ origin: 'judged', direction: 'self' });
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0]).toContain('legacy-unknown');
  });

  it('缺 behaviors / concepts 键的旧行不抛异常', () => {
    const record = normalizeRecord({ at: '2026-12-01T00:00:00.000Z', seq: 1 });
    expect(record.behaviors).toEqual([]);
    expect(record.concepts).toEqual([]);
    expect(record.schema_version).toBe(RECORD_SCHEMA_VERSION);
  });
});
