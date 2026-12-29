import { describe, expect, it } from 'vitest';
import { extractCapabilitiesFromConcepts } from '../../src/domain/intent-focus/capability-extract.js';
import type { OntologyDefinition } from '../../src/domain/intent-focus/types.js';

function ontology(overrides: Partial<OntologyDefinition> = {}): OntologyDefinition {
  return {
    filePath: 'order.yaml',
    ontologyId: 'ont-order',
    ontologyName: '订单本体',
    scenarioId: null,
    scenarioName: null,
    behaviors: [],
    functions: [],
    concepts: [
      { name: 'Order', title: '订单', description: '' },
      { name: 'Customer', title: '客户', description: '' },
      { name: 'Product', title: '货品', description: '' },
    ],
    relations: [],
    ...overrides,
  };
}

describe('extractCapabilitiesFromConcepts —— step3 确定性提取', () => {
  const order = ontology({
    behaviors: [
      { name: 'CreateOrder', title: '创建订单', description: '', opType: 'command', concept: 'Order' },
      { name: 'QueryOrder', title: '查询订单', description: '', opType: 'query', concept: 'Order' },
      { name: 'QueryCustomer', title: '查询客户', description: '', opType: 'query', concept: 'Customer' },
      { name: 'QueryStock', title: '查询库存', description: '', opType: 'query', concept: null },
    ],
    functions: [
      {
        name: 'calcAmount',
        title: '算订单金额',
        description: '',
        relatedConcepts: ['Order', 'Customer'],
      },
      {
        name: 'calcPrice',
        title: '算货品价格',
        description: '',
        relatedConcepts: ['Product'],
      },
    ],
  });

  it('只提取聚焦概念关联的行为与函数，score 恒为 null', () => {
    const result = extractCapabilitiesFromConcepts([{ ontologyId: 'ont-order', name: 'Order' }], [order]);

    expect(result.behaviors.map((b) => b.name)).toEqual(['CreateOrder', 'QueryOrder']);
    expect(result.behaviors.every((b) => b.score === null)).toBe(true);
    expect(result.behaviors[0]).toMatchObject({
      name: 'CreateOrder',
      title: '创建订单',
      ontologyId: 'ont-order',
      ontologyName: '订单本体',
      concept: 'Order',
    });
    expect(result.functions.map((f) => f.name)).toEqual(['calcAmount']);
    expect(result.functions[0]!.score).toBeNull();
    // 函数关联概念保留原值（即使其中 Product 未聚焦）
    expect(result.functions[0]!.relatedConcepts).toEqual(['Order', 'Customer']);
  });

  it('取数行为：由直接命中函数派生（含其未聚焦关联概念）；直接命中行为不重复', () => {
    const result = extractCapabilitiesFromConcepts(
      [
        { ontologyId: 'ont-order', name: 'Order' },
        { ontologyId: 'ont-order', name: 'Customer' },
      ],
      [order],
    );

    // Order / Customer 均聚焦 → 相关 query 行为都在直接命中里，不重复派生
    expect(result.behaviors.map((b) => b.name)).toEqual([
      'CreateOrder',
      'QueryOrder',
      'QueryCustomer',
    ]);
    expect(result.conceptQueries).toEqual([]);
  });

  it('函数关联但未聚焦的概念派生取数行为；未命中函数不派生', () => {
    const result = extractCapabilitiesFromConcepts([{ ontologyId: 'ont-order', name: 'Order' }], [order]);
    // calcPrice 关联 Product 且 Product 未聚焦 → calcPrice 不命中
    expect(result.functions.map((f) => f.name)).not.toContain('calcPrice');
    // calcAmount 命中 → 关联概念 Customer 的 query 行为作为取数行为补出；
    // QueryOrder 已直接命中，不重复
    expect(result.conceptQueries.map((q) => q.name)).toEqual(['QueryCustomer']);
    expect(result.conceptQueries.map((q) => q.concept)).toEqual(['Customer']);
  });

  it('聚焦概念无任何关联行为/函数 → 三数组皆空', () => {
    const bare = ontology({ behaviors: [], functions: [] });
    const result = extractCapabilitiesFromConcepts([{ ontologyId: 'ont-order', name: 'Order' }], [bare]);
    expect(result).toEqual({ behaviors: [], functions: [], conceptQueries: [] });
  });

  it('同 ontology_id 多本体文件：行为 / 函数合并去重，保持本体顺序', () => {
    const second = ontology({
      filePath: 'order-extra.yaml',
      behaviors: [
        { name: 'CreateOrder', title: '重复行为', description: '', opType: 'command', concept: 'Order' },
        { name: 'CancelOrder', title: '取消订单', description: '', opType: 'command', concept: 'Order' },
      ],
      functions: [
        { name: 'calcAmount', title: '重复函数', description: '', relatedConcepts: ['Order'] },
        { name: 'calcRefund', title: '算退款', description: '', relatedConcepts: ['Order'] },
      ],
    });

    const result = extractCapabilitiesFromConcepts([{ ontologyId: 'ont-order', name: 'Order' }], [order, second]);
    expect(result.behaviors.map((b) => b.name)).toEqual(['CreateOrder', 'QueryOrder', 'CancelOrder']);
    expect(result.behaviors[0]!.title).toBe('创建订单');
    expect(result.functions.map((f) => f.name)).toEqual(['calcAmount', 'calcRefund']);
    expect(result.functions[0]!.title).toBe('算订单金额');
  });

  it('跨本体同名概念互不串用', () => {
    const inventory = ontology({
      filePath: 'stock.yaml',
      ontologyId: 'ont-stock',
      ontologyName: '库存本体',
      behaviors: [
        { name: 'QueryOrder', title: '库存侧同名行为', description: '', opType: 'query', concept: 'Order' },
      ],
    });

    const result = extractCapabilitiesFromConcepts([{ ontologyId: 'ont-order', name: 'Order' }], [order, inventory]);
    expect(result.behaviors.every((b) => b.ontologyId === 'ont-order')).toBe(true);
    expect(result.behaviors.map((b) => b.name)).toEqual(['CreateOrder', 'QueryOrder']);
  });
});
