import { describe, expect, it } from 'vitest';
import {
  buildOntologyIndexView,
  directConceptEntries,
} from '../../src/domain/intent-focus/ontology-index.js';
import type { CapabilitySelection, OntologyDefinition } from '../../src/domain/intent-focus/types.js';

const ONTOLOGY: OntologyDefinition = {
  filePath: 'a.yaml',
  ontologyId: 'ont-1',
  ontologyName: '原材料采购和库存',
  scenarioId: null,
  scenarioName: null,
  behaviors: [
    {
      name: 'B1',
      title: '创建采购单',
      description: '',
      opType: 'command',
      concept: 'PurchaseRecord',
    },
  ],
  functions: [
    { name: 'F1', title: '统计数量', description: '', relatedConcepts: ['PurchaseRecord'] },
  ],
  concepts: [
    { name: 'PurchaseRecord', title: '原材料采购记录' },
    { name: 'RawMaterial', title: '' },
  ],
  relations: [],
};

describe('buildOntologyIndexView', () => {
  it('概念标题命中时返回标题，未命中时返回 undefined', () => {
    const view = buildOntologyIndexView([ONTOLOGY]);
    expect(view.conceptTitle('ont-1', 'PurchaseRecord')).toBe('原材料采购记录');
    expect(view.conceptTitle('ont-1', 'Unknown')).toBeUndefined();
  });

  it('「标题写了但为空串」与「本体没有这个概念」区分开', () => {
    const view = buildOntologyIndexView([ONTOLOGY]);
    expect(view.conceptTitle('ont-1', 'RawMaterial')).toBe('');
    expect(view.conceptTitle('ont-1', 'Unknown')).toBeUndefined();
  });

  it('跨本体同名按本体标识各归各的', () => {
    const other: OntologyDefinition = {
      ...ONTOLOGY,
      filePath: 'b.yaml',
      ontologyId: 'ont-2',
      ontologyName: '另一个本体',
      concepts: [{ name: 'PurchaseRecord', title: '采购单（另一本体）' }],
    };
    const view = buildOntologyIndexView([ONTOLOGY, other]);
    expect(view.conceptTitle('ont-1', 'PurchaseRecord')).toBe('原材料采购记录');
    expect(view.conceptTitle('ont-2', 'PurchaseRecord')).toBe('采购单（另一本体）');
  });

  it('行为与函数按 (本体, 名称) 命中', () => {
    const view = buildOntologyIndexView([ONTOLOGY]);
    expect(view.behavior('ont-1', 'B1')?.title).toBe('创建采购单');
    expect(view.behavior('ont-1', 'Nope')).toBeUndefined();
    expect(view.ontologyFunction('ont-1', 'F1')?.title).toBe('统计数量');
    expect(view.ontologyFunction('ont-1', 'Nope')).toBeUndefined();
  });

  it('本体名：命中返回本体名，未命中返回 null', () => {
    const view = buildOntologyIndexView([ONTOLOGY]);
    expect(view.ontologyName('ont-1')).toBe('原材料采购和库存');
    expect(view.ontologyName('ont-9')).toBeNull();
  });
});
describe('directConceptEntries', () => {
  const selection: CapabilitySelection = {
    behaviors: [
      {
        name: 'B1',
        title: '创建采购单',
        ontologyId: 'ont-1',
        ontologyName: '原材料采购和库存',
        concept: 'PurchaseRecord',
        score: 0.9,
        index: 0,
      },
      {
        name: 'B2',
        title: '查询采购单',
        ontologyId: 'ont-1',
        ontologyName: '原材料采购和库存',
        concept: 'PurchaseRecord',
        score: 0.8,
        index: 1,
      },
      {
        name: 'B3',
        title: '无概念行为',
        ontologyId: 'ont-1',
        ontologyName: '原材料采购和库存',
        concept: null,
        score: 0.7,
        index: 2,
      },
    ],
    functions: [],
    conceptQueries: [],
  };

  it('按行为顺序去重，同一概念只产出一条', () => {
    const entries = directConceptEntries(selection, buildOntologyIndexView([ONTOLOGY]));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      ontologyId: 'ont-1',
      ontologyName: '原材料采购和库存',
      name: 'PurchaseRecord',
      title: '原材料采购记录',
      direction: 'self',
      hop: 0,
      viaConcept: null,
    });
  });

  it('概念在本体里找不到时以 name 兜底', () => {
    const entries = directConceptEntries(
      {
        behaviors: [{ ...selection.behaviors[0]!, concept: 'Unknown' }],
        functions: [],
        conceptQueries: [],
      },
      buildOntologyIndexView([ONTOLOGY]),
    );
    expect(entries[0]?.title).toBe('Unknown');
  });

  it('本体概念标题为空串时保留空串（既有口径：以本体写法为准）', () => {
    const entries = directConceptEntries(
      {
        behaviors: [{ ...selection.behaviors[0]!, concept: 'RawMaterial' }],
        functions: [],
        conceptQueries: [],
      },
      buildOntologyIndexView([ONTOLOGY]),
    );
    expect(entries[0]?.title).toBe('');
  });

  it('取数行为关联的概念同样记作直接命中概念（FR-034 起点扩展）', () => {
    const entries = directConceptEntries(
      {
        behaviors: [],
        functions: [],
        conceptQueries: [
          {
            name: 'Q1',
            title: '查询采购记录',
            ontologyId: 'ont-1',
            ontologyName: '原材料采购和库存',
            concept: 'RawMaterial',
            index: 0,
          },
        ],
      },
      buildOntologyIndexView([ONTOLOGY]),
    );
    expect(entries.map((entry) => [entry.name, entry.direction])).toEqual([['RawMaterial', 'self']]);
  });

  it('取数行为的对象与行为命中对象重复时只登记一次', () => {
    const entries = directConceptEntries(
      {
        behaviors: [selection.behaviors[0]!],
        functions: [],
        conceptQueries: [
          {
            name: 'Q1',
            title: '查询采购记录',
            ontologyId: 'ont-1',
            ontologyName: '原材料采购和库存',
            concept: 'PurchaseRecord',
            index: 0,
          },
        ],
      },
      buildOntologyIndexView([ONTOLOGY]),
    );
    expect(entries).toHaveLength(1);
  });
});