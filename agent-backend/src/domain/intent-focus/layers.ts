import { buildOntologyIndexView, type OntologyIndexView } from './ontology-index.js';
import type {
  CapabilityDecision,
  ConceptQueryDecision,
  FocusCapability,
  FocusDomain,
  FocusLayers,
  FocusObject,
  FunctionDecision,
  OntologyDefinition,
  SkillDecision,
} from './types.js';

export interface FocusLayersInput {
  /** 入选技能判定结果；哪些技能入选由调用方裁决 */
  skills: readonly SkillDecision[];
  behaviors: readonly CapabilityDecision[];
  functions: readonly FunctionDecision[];
  conceptQueries: readonly ConceptQueryDecision[];
  /** 本体定义；用于取本体名（提示里的「本体 Y」与留档同源） */
  ontologies: readonly OntologyDefinition[];
  /** 039：直接聚焦概念（LLM 模式）；先登记对象并映射到领域 */
  conceptSeeds?: readonly { ontologyId: string; name: string }[];
  /** 039：对象过滤集合（键 `${ontologyId}\u0000${concept}`）；存在时 addObject 与对象名只取集合内概念 */
  objectFilter?: ReadonlySet<string>;
}

/**
 * 三层结构的唯一构建口（KFR-001）。
 *
 * 归属映射（哪个对象 / 功能挂到哪个领域）**只在这里算一次**，
 * 渲染层只读结果，不重算、不查本体。
 */
export function buildFocusLayers(input: FocusLayersInput): FocusLayers {
  const domains = buildDomains(input.skills, input.ontologies);
  const view = buildOntologyIndexView(input.ontologies);
  const domainKeyByOntology = ontologyDomainKeys(domains);
  const objects: FocusObject[] = [];
  const capabilities: FocusCapability[] = [];
  const addObject = makeObjectAdder(objects, view, domainKeyByOntology, input.objectFilter);

  // 039：直接聚焦概念先登记对象（保证概念本身出现在对象层，哪怕没有关联能力）
  for (const seed of input.conceptSeeds ?? []) {
    addObject(seed.ontologyId, seed.name);
  }

  input.behaviors.forEach((behavior) => {
    const domainKey = domainKeyByOntology.get(behavior.ontologyId);
    if (domainKey === undefined) return;
    const objectNames: string[] = [];
    if (behavior.concept) {
      const object = addObject(behavior.ontologyId, behavior.concept);
      if (object) objectNames.push(object.name);
    }
    capabilities.push({
      name: behavior.name,
      title: behavior.title === '' ? behavior.name : behavior.title,
      kind: 'behavior',
      opType: resolveOpType(view, behavior.ontologyId, behavior.name),
      ontologyId: behavior.ontologyId,
      domainKey,
      score: behavior.score,
      objectNames,
      origin: 'judged',
    });
  });
  input.conceptQueries.forEach((query) => {
    const domainKey = domainKeyByOntology.get(query.ontologyId);
    if (domainKey === undefined) return;
    const object = addObject(query.ontologyId, query.concept);
    capabilities.push(conceptQueryCapability(query, domainKey, view, object));
  });

  input.functions.forEach((fn) => {
    const domainKey = domainKeyByOntology.get(fn.ontologyId);
    if (domainKey === undefined) return;
    const objectNames: string[] = [];
    for (const concept of fn.relatedConcepts) {
      const object = addObject(fn.ontologyId, concept);
      if (object && !objectNames.includes(object.name)) objectNames.push(object.name);
    }
    capabilities.push({
      name: fn.name,
      title: fn.title === '' ? fn.name : fn.title,
      kind: 'function',
      opType: null,
      ontologyId: fn.ontologyId,
      domainKey,
      score: fn.score,
      objectNames,
      origin: 'judged',
    });
  });

  return {
    domains,
    objects,
    capabilities: sortCapabilities(capabilities),
  };
}

/** 本体标识 → 领域键；同一本体被多个技能引用时取首个（对象只归属一次） */
function ontologyDomainKeys(domains: readonly FocusDomain[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const domain of domains) {
    if (!domain.isOntology || domain.ontologyId === null) continue;
    if (!map.has(domain.ontologyId)) map.set(domain.ontologyId, domainKeyOf(domain));
  }
  return map;
}

/**
 * 对象登记器：同一 (本体, 概念) 只产出一个对象条目。
 *
 */
function makeObjectAdder(
  objects: FocusObject[],
  view: OntologyIndexView,
  domainKeyByOntology: ReadonlyMap<string, string>,
  objectFilter?: ReadonlySet<string>,
): (ontologyId: string, concept: string) => FocusObject | null {
  const index = new Map<string, FocusObject>();
  return (ontologyId, concept) => {
    const key = `${ontologyId}\u0000${concept}`;
    if (objectFilter && !objectFilter.has(key)) return null;
    const existing = index.get(key);
    if (existing) return existing;
    const domainKey = domainKeyByOntology.get(ontologyId);
    if (domainKey === undefined) return null;
    const title = view.conceptTitle(ontologyId, concept);
    const object: FocusObject = {
      name: concept,
      title: title === undefined || title === '' ? concept : title,
      ontologyId,
      domainKey,
    };
    index.set(key, object);
    objects.push(object);
    return object;
  };
}

/** 取数行为 → 功能条目（无判分，`score` 恒为 null） */
function conceptQueryCapability(
  query: ConceptQueryDecision,
  domainKey: string,
  view: OntologyIndexView,
  object: FocusObject | null,
): FocusCapability {
  return {
    name: query.name,
    title: query.title === '' ? query.name : query.title,
    kind: 'behavior',
    opType: resolveOpType(view, query.ontologyId, query.name),
    ontologyId: query.ontologyId,
    domainKey,
    score: null,
    objectNames: object ? [object.name] : [],
    origin: 'rule',
  };
}

/** 读写类别：本体未声明时按只读（FR-007） */
function resolveOpType(
  view: OntologyIndexView,
  ontologyId: string,
  name: string,
): 'command' | 'query' {
  return view.behavior(ontologyId, name)?.opType === 'command' ? 'command' : 'query';
}

/** 功能集合排序：类别 → 分数降序 → 判分原序（分数缺省排末尾） */
function sortCapabilities(capabilities: readonly FocusCapability[]): FocusCapability[] {
  return capabilities
    .map((capability, order) => ({ capability, order }))
    .sort((left, right) => {
      if (left.capability.kind !== right.capability.kind) {
        return left.capability.kind === 'behavior' ? -1 : 1;
      }
      const scoreA = left.capability.score ?? Number.NEGATIVE_INFINITY;
      const scoreB = right.capability.score ?? Number.NEGATIVE_INFINITY;
      if (scoreA !== scoreB) return scoreB - scoreA;
      return left.order - right.order;
    })
    .map(({ capability }) => capability);
}

/**
 * 领域键：本体技能用本体标识，非本体技能用技能名。
 *
 * 用本体标识而非技能名，是为了让「同一本体被多个技能引用」时对象与功能
 * **只归属一次**，不跨技能重复登记。
 */
export function domainKeyOf(domain: FocusDomain): string {
  if (!domain.isOntology) return domain.skillName;
  return domain.ontologyId ?? domain.skillName;
}

function buildDomains(
  skills: readonly SkillDecision[],
  ontologies: readonly OntologyDefinition[],
): FocusDomain[] {
  const view = buildOntologyIndexView(ontologies);
  return skills
    .map((skill, order) => ({ skill, order }))
    .sort((left, right) => {
      const scoreA = left.skill.score ?? Number.NEGATIVE_INFINITY;
      const scoreB = right.skill.score ?? Number.NEGATIVE_INFINITY;
      if (scoreA !== scoreB) return scoreB - scoreA;
      return left.order - right.order;
    })
    .map(({ skill, order }) => ({
      skillName: skill.header.name,
      isOntology: skill.isOntology,
      ontologyId: skill.isOntology ? skill.ontologyId : null,
      ontologyName:
        (skill.ontologyId === null ? null : view.ontologyName(skill.ontologyId)) ??
        skill.header.metadata.ontologyName ??
        null,
      score: skill.score,
      order,
    }));
}
