import { describe, expect, it } from 'vitest';
import {
  conceptSelectionKey,
  parseConceptSelection,
  parseSkillSelection,
  stripJsonFence,
} from '../../src/domain/intent-focus/llm-focus/parse.js';

const ALLOWED_SKILLS = new Set(['订单排程', '库存查询', '采购计划']);
const ALLOWED_CONCEPTS = new Set([
  conceptSelectionKey('ont-1', 'Order'),
  conceptSelectionKey('ont-1', 'Customer'),
  conceptSelectionKey('ont-2', 'Stock'),
]);

describe('stripJsonFence', () => {
  it('普通文本原样 trim；```json 代码块剥壳；无换行的围栏不处理', () => {
    expect(stripJsonFence('  {"skills":[]}  ')).toBe('{"skills":[]}');
    expect(stripJsonFence('```json\n{"skills":[]}\n```')).toBe('{"skills":[]}');
    expect(stripJsonFence('```\n{"skills":[]}\n```')).toBe('{"skills":[]}');
    expect(stripJsonFence('```json {"skills":[]}')).toBe('```json {"skills":[]}');
  });
});

describe('parseSkillSelection', () => {
  it('合法 JSON 原样返回（保持顺序）；白名单外名字丢弃', () => {
    expect(parseSkillSelection('{"skills":["库存查询","订单排程","编造的技能"]}', ALLOWED_SKILLS)).toEqual({
      ok: true,
      data: ['库存查询', '订单排程'],
    });
  });

  it('空数组是合法空选择；去重保序；超过 3 个截断为 3 个', () => {
    expect(parseSkillSelection('{"skills":[]}', ALLOWED_SKILLS)).toEqual({ ok: true, data: [] });
    expect(
      parseSkillSelection('{"skills":["订单排程","订单排程"]}', ALLOWED_SKILLS),
    ).toEqual({ ok: true, data: ['订单排程'] });

    const many = new Set(['a', 'b', 'c', 'd', 'e']);
    expect(parseSkillSelection('{"skills":["a","b","c","d","e"]}', many)).toEqual({
      ok: true,
      data: ['a', 'b', 'c'],
    });
  });

  it('精确匹配：不做大小写/空白归一，非字符串元素丢弃', () => {
    expect(
      parseSkillSelection('{"skills":[" 订单排程 ",1,null,{"name":"订单排程"},"订单排程"]}', ALLOWED_SKILLS),
    ).toEqual({ ok: true, data: ['订单排程'] });
  });

  it('结构不符 / 非法 JSON / 非对象根一律失败', () => {
    for (const raw of [
      '',
      'not json',
      '[]',
      '"string"',
      'null',
      '{}',
      '{"skills":"订单排程"}',
      '{"skills":null}',
      '{"skills":[]} extra',
    ]) {
      expect(parseSkillSelection(raw, ALLOWED_SKILLS)).toEqual({ ok: false });
    }
  });

  it('允许 ```json 代码块包壳', () => {
    expect(parseSkillSelection('```json\n{"skills":["订单排程"]}\n```', ALLOWED_SKILLS)).toEqual({
      ok: true,
      data: ['订单排程'],
    });
  });
});

describe('parseConceptSelection', () => {
  it('合法 JSON 保持顺序；跨本体不匹配 / 未知概念丢弃', () => {
    const raw = JSON.stringify({
      concepts: [
        { ontology_id: 'ont-2', name: 'Stock' },
        { ontology_id: 'ont-1', name: 'Order' },
        { ontology_id: 'ont-1', name: 'Stock' },
        { ontology_id: 'ont-9', name: 'Order' },
      ],
    });
    expect(parseConceptSelection(raw, ALLOWED_CONCEPTS)).toEqual({
      ok: true,
      data: [
        { ontologyId: 'ont-2', name: 'Stock' },
        { ontologyId: 'ont-1', name: 'Order' },
      ],
    });
  });

  it('空数组合法；去重保序；超过 10 个截断为 10 个', () => {
    expect(parseConceptSelection('{"concepts":[]}', ALLOWED_CONCEPTS)).toEqual({
      ok: true,
      data: [],
    });

    const allowed = new Set<string>();
    const concepts: Array<{ ontology_id: string; name: string }> = [];
    for (let i = 0; i < 12; i += 1) {
      allowed.add(conceptSelectionKey('o', `C${i}`));
      concepts.push({ ontology_id: 'o', name: `C${i}` });
    }
    const duplicate = JSON.stringify({ concepts: [...concepts, { ontology_id: 'o', name: 'C0' }] });
    const parsed = parseConceptSelection(duplicate, allowed);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data).toHaveLength(10);
      expect(parsed.data[0]).toEqual({ ontologyId: 'o', name: 'C0' });
      expect(parsed.data[9]).toEqual({ ontologyId: 'o', name: 'C9' });
    }
  });

  it('结构不完整的条目丢弃', () => {
    const raw = JSON.stringify({
      concepts: [
        null,
        1,
        [],
        { ontology_id: 'ont-1' },
        { name: 'Order' },
        { ontology_id: '', name: 'Order' },
        { ontology_id: 1, name: 'Order' },
        { ontology_id: 'ont-1', name: 'Order' },
      ],
    });
    expect(parseConceptSelection(raw, ALLOWED_CONCEPTS)).toEqual({
      ok: true,
      data: [{ ontologyId: 'ont-1', name: 'Order' }],
    });
  });

  it('结构不符 / 非法 JSON → 失败', () => {
    for (const raw of ['', 'bad', '[]', '{}', '{"concepts":{}}', '{"concepts":[]} tail']) {
      expect(parseConceptSelection(raw, ALLOWED_CONCEPTS)).toEqual({ ok: false });
    }
  });
});
