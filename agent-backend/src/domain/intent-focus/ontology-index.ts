/**
 * 本体侧索引装配：概念标题 / 行为 / 函数 / 本体名 的按名查询。
 *
 * 索引只装配一次——归集与渲染都从这里取本体事实，
 * 否则同一口径会在多处各查一次，迟早分裂。
 */
import type { ConceptEntry } from './record.js';
import type {
  CapabilitySelection,
  OntologyBehavior,
  OntologyDefinition,
  OntologyFunction,
} from './types.js';

export interface OntologyIndexView {
  /** 概念标题；本体没有这个概念时为 `undefined`（与「标题写了但为空串」区分开） */
  conceptTitle(ontologyId: string, concept: string): string | undefined;
  /** 本体名；本体标识未命中时为 `null` */
  ontologyName(ontologyId: string): string | null;
  /** 行为定义；未命中为 `undefined` */
  behavior(ontologyId: string, name: string): OntologyBehavior | undefined;
  /** 函数定义；未命中为 `undefined` */
  ontologyFunction(ontologyId: string, name: string): OntologyFunction | undefined;
}

export function buildOntologyIndexView(
  ontologies: readonly OntologyDefinition[],
): OntologyIndexView {
  const conceptTitles = new Map<string, string>();
  const ontologyNames = new Map<string, string | null>();
  const behaviors = new Map<string, OntologyBehavior>();
  const functions = new Map<string, OntologyFunction>();

  for (const ontology of ontologies) {
    if (!ontologyNames.has(ontology.ontologyId)) {
      ontologyNames.set(ontology.ontologyId, ontology.ontologyName);
    }
    for (const concept of ontology.concepts) {
      conceptTitles.set(compositeKey(ontology.ontologyId, concept.name), concept.title);
    }
    for (const behavior of ontology.behaviors) {
      behaviors.set(compositeKey(ontology.ontologyId, behavior.name), behavior);
    }
    for (const fn of ontology.functions) {
      functions.set(compositeKey(ontology.ontologyId, fn.name), fn);
    }
  }

  return {
    conceptTitle: (ontologyId, concept) => conceptTitles.get(compositeKey(ontologyId, concept)),
    ontologyName: (ontologyId) => ontologyNames.get(ontologyId) ?? null,
    behavior: (ontologyId, name) => behaviors.get(compositeKey(ontologyId, name)),
    ontologyFunction: (ontologyId, name) => functions.get(compositeKey(ontologyId, name)),
  };
}

/**
 * 直接命中的概念（发散起点）——按行为顺序去重，标题取本体 `concepts[]`。
 *
 * 概念在 `concepts[]` 里找不到时以 name 兜底（提示不留空；断链已由发散 warning 记录）。
 */
export function directConceptEntries(
  selection: CapabilitySelection,
  index: OntologyIndexView,
): ConceptEntry[] {
  const seen = new Set<string>();
  const entries: ConceptEntry[] = [];
  const push = (ontologyId: string, ontologyName: string | null, concept: string): void => {
    const key = compositeKey(ontologyId, concept);
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({
      ontologyId,
      ontologyName,
      name: concept,
      title: index.conceptTitle(ontologyId, concept) ?? concept,
      direction: 'self',
      hop: 0,
      viaConcept: null,
    });
  };
  for (const decision of selection.behaviors) {
    if (decision.concept) push(decision.ontologyId, decision.ontologyName, decision.concept);
  }
  // 取数行为同为发散起点（FR-034），其对象也记作直接命中概念
  for (const query of selection.conceptQueries) {
    push(query.ontologyId, query.ontologyName, query.concept);
  }
  return entries;
}

function compositeKey(ontologyId: string, name: string): string {
  return `${ontologyId}\u0000${name}`;
}
