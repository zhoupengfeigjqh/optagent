import { describe, expect, it } from 'vitest';
import type { FocusPath } from '../../src/domain/intent-focus/paths.js';
import {
  CONCEPT_ONLY_PROMPT_PREFIX,
  CONCEPT_ONLY_PROMPT_USAGE,
  MAX_PROMPT_CHARS,
  PROMPT_PREFIX,
  composeConceptOnlyPrompt,
  composeFocusPrompt,
  maxPromptChars,
  renderPath,
} from '../../src/domain/intent-focus/prompt.js';
import type {
  FocusCapability,
  FocusDomain,
  FocusLayers,
  FocusObject,
  OntologyDefinition,
} from '../../src/domain/intent-focus/types.js';

const PREFIX = PROMPT_PREFIX;
const SKILL_LINE = '技能 raw-material-inventory-new → 本体 原材料采购和库存（ontology_id=1）';

function domain(overrides: Partial<FocusDomain> = {}): FocusDomain {
  return {
    skillName: 'raw-material-inventory-new',
    isOntology: true,
    ontologyId: '1',
    ontologyName: '原材料采购和库存',
    score: 0.9,
    order: 0,
    ...overrides,
  };
}

function object(name: string, title: string, overrides: Partial<FocusObject> = {}): FocusObject {
  return { name, title, ontologyId: '1', domainKey: '1', ...overrides };
}

function capability(overrides: Partial<FocusCapability> = {}): FocusCapability {
  return {
    name: 'CreatePurchaseRecord',
    title: '创建原材料采购单',
    kind: 'behavior',
    opType: 'command',
    ontologyId: '1',
    domainKey: '1',
    score: 0.8,
    objectNames: [],
    origin: 'judged',
    ...overrides,
  };
}

function layers(overrides: Partial<FocusLayers> = {}): FocusLayers {
  return { domains: [domain()], objects: [], capabilities: [], ...overrides };
}

function path(overrides: Partial<FocusPath> = {}): FocusPath {
  return {
    ontologyId: '1',
    behavior: { name: 'CreatePurchaseRecord', title: '创建原材料采购单' },
    fromConcept: { name: 'PurchaseRecord', title: '原材料采购记录' },
    relation: { name: 'RecordsRawMaterial', title: '记录原材料' },
    direction: 'upstream',
    readability: 'forward',
    toConcept: { name: 'RawMaterial', title: '原材料' },
    toBehavior: { name: 'QueryRawMaterials', title: '查询原材料基本信息' },
    hop: 1,
    score: 0.9,
    ...overrides,
  };
}
describe('composeFocusPrompt · 三层渲染（领域 → 对象 → 功能）', () => {
  it('无领域返回空串（调用方据此不追加）', () => {
    expect(composeFocusPrompt(layers({ domains: [] })).prompt).toBe('');
  });

  it('首行声明"不是工具清单"，避免模型把函数当可调用项', () => {
    expect(PREFIX).toContain('不是工具清单');
    expect(composeFocusPrompt(layers()).prompt.startsWith(`${PREFIX}\n`)).toBe(true);
  });

  it('领域标题行与改造前一致：技能 → 本体（ontology_id）', () => {
    expect(composeFocusPrompt(layers()).prompt).toBe(`${PREFIX}\n${SKILL_LINE}`);
  });

  it('对象条目呈现「人读名（标识）」', () => {
    const result = composeFocusPrompt(
      layers({
        objects: [object('PurchaseRecord', '原材料采购记录')],
        capabilities: [
          capability({
            name: 'QueryPurchaseRecords',
            title: '查询原材料采购单信息',
            opType: 'query',
            objectNames: ['PurchaseRecord'],
          }),
        ],
      }),
    );
    expect(result.prompt).toContain('对象 原材料采购记录（PurchaseRecord）');
    expect(result.prompt).toContain('· 读行为：查询原材料采购单信息 QueryPurchaseRecords');
  });

  it('写行为与读行为分行呈现，同一对象下两类并存', () => {
    const result = composeFocusPrompt(
      layers({
        objects: [object('PurchaseRecord', '原材料采购记录')],
        capabilities: [
          capability({
            name: 'CreatePurchaseRecord',
            title: '创建原材料采购单',
            opType: 'command',
            objectNames: ['PurchaseRecord'],
          }),
          capability({
            name: 'QueryPurchaseRecords',
            title: '查询原材料采购单信息',
            opType: 'query',
            objectNames: ['PurchaseRecord'],
          }),
        ],
      }),
    );
    expect(result.prompt).toContain('· 写行为：创建原材料采购单 CreatePurchaseRecord');
    expect(result.prompt).toContain('· 读行为：查询原材料采购单信息 QueryPurchaseRecords');
  });
  it('不再出现「关键行为」「关键功能」两段并列形态（SC-005）', () => {
    const result = composeFocusPrompt(
      layers({
        objects: [object('PurchaseRecord', '原材料采购记录')],
        capabilities: [
          capability({ objectNames: ['PurchaseRecord'] }),
          capability({
            name: 'SumQty',
            title: '统计数量',
            kind: 'function',
            opType: null,
            objectNames: ['PurchaseRecord'],
          }),
        ],
      }),
    );
    expect(result.prompt).not.toContain('关键行为');
    expect(result.prompt).not.toContain('关键功能');
    expect(result.prompt).toContain('· 函数：统计数量 SumQty（对象：原材料采购记录）');
  });

  it('无对象的行为直接挂在领域下（FR-029）', () => {
    const result = composeFocusPrompt(
      layers({ capabilities: [capability({ name: 'B1', title: '无对象行为', opType: 'command' })] }),
    );
    expect(result.prompt).toBe(`${PREFIX}\n${SKILL_LINE}\n\n· 写行为：无对象行为 B1`);
  });

  it('非本体技能渲染为「技能 X（非本体技能）」且无对象段与功能段', () => {
    const result = composeFocusPrompt(
      layers({
        domains: [
          domain({ skillName: 'plain', isOntology: false, ontologyId: null, ontologyName: null }),
        ],
        objects: [],
        capabilities: [],
      }),
    );
    expect(result.prompt).toBe(`${PREFIX}\n技能 plain（非本体技能）`);
  });

  it('空对象 / 空功能时渲染不抛错', () => {
    expect(() => composeFocusPrompt(layers({ objects: [], capabilities: [] }))).not.toThrow();
    expect(composeFocusPrompt(layers()).prompt).toBe(`${PREFIX}\n${SKILL_LINE}`);
  });

  it('渲染层不重算归属：同一份三层结果恒定产出同一段文本', () => {
    const source = layers({
      objects: [object('PurchaseRecord', '原材料采购记录')],
      capabilities: [capability({ objectNames: ['PurchaseRecord'] })],
    });
    expect(composeFocusPrompt(source).prompt).toBe(composeFocusPrompt(source).prompt);
  });

  it('本体缺名时只写 id', () => {
    const result = composeFocusPrompt(
      layers({ domains: [domain({ ontologyId: '2', ontologyName: null })] }),
    );
    expect(result.prompt).toBe(
      `${PREFIX}\n技能 raw-material-inventory-new → 本体（ontology_id=2）`,
    );
  });

  it('title 与 name 相同时只写一次，不留重复字', () => {
    const result = composeFocusPrompt(
      layers({ capabilities: [capability({ name: 'B1', title: 'B1' })] }),
    );
    expect(result.prompt).toContain('· 写行为：B1');
    expect(result.prompt).not.toContain('B1 B1');
  });

  it('阶数分档：0 → 4000，1 → 5000，2 → 6000', () => {
    expect(maxPromptChars(0)).toBe(MAX_PROMPT_CHARS);
    expect(maxPromptChars(1)).toBe(5000);
    expect(maxPromptChars(2)).toBe(6000);
    expect(maxPromptChars(-1)).toBe(MAX_PROMPT_CHARS);
    expect(maxPromptChars(9)).toBe(6000);
  });
});
describe('composeFocusPrompt · 图路径', () => {
  it('图路径一行一跳：关系顺写用「—〔〕→」，逆写用「←〔〕—」', () => {
    expect(renderPath(path())).toBe(
      '创建原材料采购单 CreatePurchaseRecord @PurchaseRecord —〔记录原材料〕→ RawMaterial ' +
        '→ 查询原材料基本信息 QueryRawMaterials',
    );
  });

  it('逆着本体边写时不改变阅读顺序，链尾无行为写「（无可用行为）」', () => {
    expect(
      renderPath(
        path({
          relation: { name: 'ContainsPurchaseRecord', title: '包含采购记录' },
          readability: 'reverse',
          toConcept: { name: 'CustomerOrder', title: '客户订单' },
          toBehavior: null,
        }),
      ),
    ).toBe(
      '创建原材料采购单 CreatePurchaseRecord @PurchaseRecord ←〔包含采购记录〕— CustomerOrder ' +
        '→（无可用行为）',
    );
  });

  it('图路径段带跳数与方向图例，一行一条且不带行号', () => {
    const result = composeFocusPrompt(layers(), {
      paths: [
        path(),
        path({
          relation: { name: 'OrderedFromSupplier', title: '从...采购' },
          toConcept: { name: 'Supplier', title: '供应商' },
          toBehavior: { name: 'QuerySuppliers', title: '查询供应商信息' },
        }),
      ],
    });
    const lines = result.prompt.split('\n');
    expect(lines[0]).toBe(PREFIX);
    expect(lines[1]).toBe(SKILL_LINE);
    expect(lines[2]).toBe('');
    expect(lines[3]).toBe('图路径（上游 1 跳；→/← 为本体边方向，按从左到右即本轮路径）');
  });

  it('没有路径时不输出图路径段', () => {
    const result = composeFocusPrompt(layers(), { paths: [] });
    expect(result.prompt).not.toContain('图路径');
    expect(result.prompt).toBe(`${PREFIX}\n${SKILL_LINE}`);
  });

  it('跨本体的路径不归属到任何领域（找不到归属则忽略）', () => {
    const result = composeFocusPrompt(layers(), { paths: [path({ ontologyId: '99' })] });
    expect(result.prompt).not.toContain('RawMaterial ');
  });
});
describe('composeFocusPrompt · 裁剪优先级（FR-035）', () => {
  it('第一级：超限先丢图路径行（同一行为的第 2 条路径可丢，单条受保护）', () => {
    const source = layers({
      capabilities: [capability({ name: 'B1', title: '直接命中行为' })],
    });
    const paths = [
      path(),
      path({
        relation: { name: 'OrderedFromSupplier', title: '从...采购' },
        toConcept: { name: 'Supplier', title: '供应商' },
        toBehavior: { name: 'QuerySuppliers', title: '查询供应商信息' },
      }),
    ];
    const full = composeFocusPrompt(source, { paths }).prompt.length;
    const result = composeFocusPrompt(source, { paths, maxChars: full - 1 });
    expect(result.truncated).toBe(true);
    expect(result.prompt).not.toContain('→ Supplier ');
    expect(result.prompt).toContain('直接命中行为');
  });

  it('第二级：再超限先丢取数行为行，函数与直接命中行为保留', () => {
    const source = layers({
      capabilities: [
        capability({ name: 'B1', title: '直接命中行为' }),
        capability({ name: 'Q1', title: '取数行为', origin: 'rule', direction: 'self', score: null }),
        capability({ name: 'F1', title: '某函数', kind: 'function', opType: null }),
      ],
    });
    const full = composeFocusPrompt(source).prompt.length;
    const result = composeFocusPrompt(source, { maxChars: full - 1 });
    expect(result.truncated).toBe(true);
    expect(result.prompt).not.toContain('取数行为');
    expect(result.prompt).toContain('直接命中行为');
    expect(result.prompt).toContain('某函数');
  });

  it('第三级：再超限丢函数条目', () => {
    const source = layers({
      capabilities: [
        capability({ name: 'B1', title: '直接命中行为' }),
        capability({ name: 'F1', title: '某函数', kind: 'function', opType: null }),
      ],
    });
    const full = composeFocusPrompt(source).prompt.length;
    const result = composeFocusPrompt(source, { maxChars: full - 1 });
    expect(result.truncated).toBe(true);
    expect(result.prompt).not.toContain('某函数');
    expect(result.prompt).toContain('直接命中行为');
  });

  it('第四级：最后才丢直接命中行为行，领域行始终保留', () => {
    const source = layers({
      capabilities: [capability({ name: 'B1', title: '直接命中行为' })],
    });
    const full = composeFocusPrompt(source).prompt.length;
    const result = composeFocusPrompt(source, { maxChars: full - 1 });
    expect(result.truncated).toBe(true);
    expect(result.prompt).not.toContain('直接命中行为');
    expect(result.prompt).toContain(SKILL_LINE);
  });

  it('裁剪后仍不出现半截条目', () => {
    const direct = Array.from({ length: 200 }, (_, index) =>
      capability({ name: `QueryBehavior${index}`, title: `查询行为${index}` }),
    );
    const result = composeFocusPrompt(layers({ capabilities: direct }), {
      paths: [path()],
      maxChars: MAX_PROMPT_CHARS,
    });
    expect(result.truncated).toBe(true);
    expect(result.prompt.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
    for (const line of result.prompt.split('\n')) {
      if (line.startsWith('· ')) expect(line.trim().length).toBeGreaterThan(3);
    }
  });
});
describe('composeFocusPrompt · 裁剪不整体丢弃直接命中段（FR-035）', () => {
  it('裁到上限时直接命中段仍有条目留存（不是整段丢光）', () => {
    const direct = Array.from({ length: 50 }, (_, index) =>
      capability({ name: `QueryBehavior${index}`, title: `查询行为${index}` }),
    );
    const source = layers({ capabilities: direct });
    const full = composeFocusPrompt(source).prompt.length;

    const result = composeFocusPrompt(source, { maxChars: Math.floor(full / 2) });

    expect(result.truncated).toBe(true);
    expect(result.prompt).toContain('· 写行为：');
    const kept = result.prompt.split('、').filter((part) => part.includes('QueryBehavior'));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(direct.length);
    expect(result.prompt).toContain(SKILL_LINE);
  });
});

function conceptOntology(overrides: Partial<OntologyDefinition> = {}): OntologyDefinition {
  return {
    filePath: 'order.yaml',
    ontologyId: 'ont-order',
    ontologyName: '订单排程',
    scenarioId: null,
    scenarioName: null,
    behaviors: [],
    functions: [],
    concepts: [
      { name: 'Order', title: '订单', description: '订单概念，表示客户下达的生产订单' },
      { name: 'OrderLine', title: '订单明细', description: '' },
    ],
    relations: [],
    ...overrides,
  };
}

describe('composeConceptOnlyPrompt · LLM 仅概念级聚焦', () => {
  it('只渲染概念对象（本体 + 标题/标识/描述），不含技能、行为、函数', () => {
    const result = composeConceptOnlyPrompt(
      [
        { ontologyId: 'ont-order', name: 'Order' },
        { ontologyId: 'ont-order', name: 'OrderLine' },
      ],
      [conceptOntology()],
    );

    expect(result.truncated).toBe(false);
    expect(result.prompt).toBe(
      [
        CONCEPT_ONLY_PROMPT_PREFIX,
        '',
        '知识领域：本体 订单排程（ontology_id=ont-order）',
        '- 订单（Order）：订单概念，表示客户下达的生产订单',
        '- 订单明细（OrderLine）',
        '',
        CONCEPT_ONLY_PROMPT_USAGE,
      ].join('\n'),
    );
    expect(result.prompt).not.toContain('技能');
    expect(result.prompt).not.toContain('行为：');
  });

  it('概念为空返回空串', () => {
    expect(composeConceptOnlyPrompt([], [conceptOntology()])).toEqual({
      prompt: '',
      truncated: false,
    });
  });

  it('按本体分组并保持聚焦顺序；本体名缺失时降级呈现 ontology_id', () => {
    const other = conceptOntology({
      filePath: 'raw.yaml',
      ontologyId: 'ont-raw',
      ontologyName: null,
      concepts: [{ name: 'RawMaterial', title: '原材料', description: '原材料档案' }],
    });
    const result = composeConceptOnlyPrompt(
      [
        { ontologyId: 'ont-order', name: 'Order' },
        { ontologyId: 'ont-raw', name: 'RawMaterial' },
        { ontologyId: 'ont-order', name: 'OrderLine' },
      ],
      [conceptOntology(), other],
    );

    expect(result.prompt).toContain(
      [
        '知识领域：本体 订单排程（ontology_id=ont-order）',
        '- 订单（Order）：订单概念，表示客户下达的生产订单',
        '- 订单明细（OrderLine）',
      ].join('\n'),
    );
    expect(result.prompt).toContain(
      ['知识领域：本体（ontology_id=ont-raw）', '- 原材料（RawMaterial）：原材料档案'].join('\n'),
    );
  });

  it('概念描述按 120 码点截断，超长总提示从尾部丢弃概念条目', () => {
    const longDescription = '描'.repeat(130);
    const result = composeConceptOnlyPrompt(
      [{ ontologyId: 'ont-order', name: 'Order' }],
      [conceptOntology({ concepts: [{ name: 'Order', title: '订单', description: longDescription }] })],
    );
    expect(result.prompt).toContain(`- 订单（Order）：${'描'.repeat(120)}`);
    expect(result.prompt).not.toContain('描'.repeat(121));

    const refs = [
      { ontologyId: 'ont-order', name: 'Order' },
      { ontologyId: 'ont-order', name: 'OrderLine' },
    ];
    const full = composeConceptOnlyPrompt(refs, [conceptOntology()]);
    const trimmed = composeConceptOnlyPrompt(refs, [conceptOntology()], {
      maxChars: full.prompt.length - 1,
    });
    expect(trimmed.truncated).toBe(true);
    expect(trimmed.prompt).toContain('- 订单（Order）：订单概念，表示客户下达的生产订单');
    expect(trimmed.prompt).not.toContain('OrderLine');
    expect(trimmed.prompt).toContain(CONCEPT_ONLY_PROMPT_USAGE);
    expect(trimmed.prompt.length).toBeLessThanOrEqual(full.prompt.length - 1);
  });
});