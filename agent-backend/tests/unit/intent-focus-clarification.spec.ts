import { describe, expect, it } from 'vitest';
import {
  buildClarificationOptions,
  clarificationNeeded,
  selectOfferedCandidates,
  type ClarificationCandidateInput,
} from '../../src/domain/intent-focus/clarification.js';
import type { FocusLayers } from '../../src/domain/intent-focus/types.js';

function behavior(
  name: string,
  title: string,
  score: number | null,
  extra: Partial<ClarificationCandidateInput> = {},
): ClarificationCandidateInput {
  return {
    name,
    title,
    kind: 'behavior',
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    score,
    objectNames: [],
    opType: 'command',
    ...extra,
  };
}

function fn(
  name: string,
  title: string,
  score: number | null,
  extra: Partial<ClarificationCandidateInput> = {},
): ClarificationCandidateInput {
  return {
    name,
    title,
    kind: 'function',
    ontologyId: 'ont-1',
    ontologyName: '原材料采购和库存',
    score,
    objectNames: [],
    opType: null,
    ...extra,
  };
}

describe('buildClarificationOptions', () => {
  it('8 个行为 + 9 个函数 → 恰好 10 条（行为 5 + 函数 5），组内按得分降序', () => {
    const candidates = [
      ...Array.from({ length: 8 }, (_, index) =>
        behavior(`B${index}`, `行为${index}`, 0.9 - index * 0.1),
      ),
      ...Array.from({ length: 9 }, (_, index) =>
        fn(`F${index}`, `函数${index}`, 0.85 - index * 0.1),
      ),
    ];

    const options = buildClarificationOptions(candidates);

    expect(options).toHaveLength(10);
    expect(options.filter((option) => option.id.startsWith('b:'))).toHaveLength(5);
    expect(options.filter((option) => option.id.startsWith('f:'))).toHaveLength(5);
    expect(options.map((option) => option.label)).toEqual([
      '行为0',
      '行为1',
      '行为2',
      '行为3',
      '行为4',
      '函数0',
      '函数1',
      '函数2',
      '函数3',
      '函数4',
    ]);
  });

  it('同分保持判分原序', () => {
    const options = buildClarificationOptions([
      behavior('First', '第一', 0.5),
      behavior('Second', '第二', 0.5),
      behavior('Third', '第三', 0.5),
    ]);

    expect(options.map((option) => option.label)).toEqual(['第一', '第二', '第三']);
  });

  it('得分缺失的条目不进候选', () => {
    const options = buildClarificationOptions([
      behavior('NoScore', '无分数', null),
      behavior('HasScore', '有分数', 0.4),
    ]);

    expect(options).toHaveLength(1);
    expect(options[0]?.label).toBe('有分数');
  });

  it('label 取中文标题；本体未写标题时以英文标识名兜底，无空标题', () => {
    const options = buildClarificationOptions([
      behavior('HasTitle', '创建采购单', 0.9),
      behavior('NoTitle', '', 0.8),
    ]);

    expect(options.map((option) => option.label)).toEqual(['创建采购单', 'NoTitle']);
    expect(options.every((option) => option.label.trim() !== '')).toBe(true);
  });

  it('数据层字段齐备：description 为英文标识名、group 为所属本体名、tags 含类别与所属对象', () => {
    const options = buildClarificationOptions([
      behavior('B1', '写行为', 0.9, { objectNames: ['PurchaseRecord'] }),
      behavior('B2', '读行为', 0.8, { opType: 'query', objectNames: ['RawMaterial'] }),
      fn('F1', '某函数', 0.7, { objectNames: ['PurchaseRecord', 'RawMaterial'] }),
    ]);

    expect(options[0]).toMatchObject({
      id: 'b:ont-1::B1',
      label: '写行为',
      description: 'B1',
      group: '原材料采购和库存',
      tags: ['写行为', '对象：PurchaseRecord'],
      score: 0.9,
    });
    expect(options[1]?.tags).toEqual(['读行为', '对象：RawMaterial']);
    expect(options[2]).toMatchObject({
      id: 'f:ont-1::F1',
      tags: ['函数', '对象：PurchaseRecord', '对象：RawMaterial'],
    });
  });

  it('候选 id 一次澄清内唯一', () => {
    const options = buildClarificationOptions([
      behavior('Same', '同一条', 0.9),
      fn('Same', '同一条', 0.8),
    ]);

    expect(new Set(options.map((option) => option.id)).size).toBe(options.length);
  });
});

describe('clarificationNeeded', () => {
  const layers = (overrides: Partial<FocusLayers> = {}): FocusLayers => ({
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
    ...overrides,
  });

  it('本体领域 ≥ 1 且行为与函数同时为空 → 需要澄清', () => {
    expect(clarificationNeeded(layers())).toBe(true);
  });

  it('仅非本体领域 → 不需要澄清', () => {
    const plain = layers({
      domains: [
        {
          skillName: 'plain-skill',
          isOntology: false,
          ontologyId: null,
          ontologyName: null,
          score: 0.9,
          order: 0,
        },
      ],
    });

    expect(clarificationNeeded(plain)).toBe(false);
  });

  it('已有行为或函数 → 不需要澄清', () => {
    const withBehavior = layers({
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
    });

    expect(clarificationNeeded(withBehavior)).toBe(false);
  });
});

/** 留档候选：数据层全量字段必须在留档里活下来（FR-018 / data-model §3.2） */
describe('selectOfferedCandidates', () => {
  it('按下发顺序映射出全量字段', () => {
    const candidates = [
      behavior('B1', '创建采购单', 0.9, { objectNames: ['PurchaseRecord'] }),
      fn('F1', '某函数', 0.7, { objectNames: ['PurchaseRecord', 'RawMaterial'] }),
    ];
    const options = buildClarificationOptions(candidates);

    expect(selectOfferedCandidates(candidates, options)).toEqual([
      {
        id: 'b:ont-1::B1',
        kind: 'behavior',
        name: 'B1',
        title: '创建采购单',
        op_type: 'command',
        ontology_id: 'ont-1',
        ontology_name: '原材料采购和库存',
        object_names: ['PurchaseRecord'],
        score: 0.9,
      },
      {
        id: 'f:ont-1::F1',
        kind: 'function',
        name: 'F1',
        title: '某函数',
        op_type: null,
        ontology_id: 'ont-1',
        ontology_name: '原材料采购和库存',
        object_names: ['PurchaseRecord', 'RawMaterial'],
        score: 0.7,
      },
    ]);
  });

  it('未下发的候选（超出 top5 上限）不进留档', () => {
    const candidates = Array.from({ length: 7 }, (_, index) =>
      behavior(`B${index}`, `行为${index}`, 0.9 - index * 0.1),
    );
    const options = buildClarificationOptions(candidates);

    const records = selectOfferedCandidates(candidates, options);

    expect(records).toHaveLength(5);
    expect(records.map((record) => record.name)).toEqual(['B0', 'B1', 'B2', 'B3', 'B4']);
  });

  it('候选集合里找不到的 id 直接跳过（不产生半条留档）', () => {
    const candidates = [behavior('B1', '创建采购单', 0.9)];

    const records = selectOfferedCandidates(candidates, [
      { id: 'b:ont-1::B1', label: '创建采购单' },
      { id: 'b:ont-1::Missing', label: '不存在' },
    ]);

    expect(records.map((record) => record.id)).toEqual(['b:ont-1::B1']);
  });
});