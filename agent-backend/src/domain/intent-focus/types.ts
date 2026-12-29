import type { SystemOneQuestion } from '../../infra/laya-client.js';

/**
 * 本体行为；题面按 `description → title → name` 降级（FR-022），
 * `opType` 仅留档，不参与题面。
 */
export interface OntologyBehavior {
  name: string;
  title: string;
  /** 行为描述；缺失为空串（不在此处回退，降级顺序在题面构造时统一裁决） */
  description: string;
  opType: string | null;
  /** 所属概念名（兼容 `ontology.yaml` 的 `behaviors[].concept` 与 `related_concept`） */
  concept: string | null;
}

export interface OntologyFunction {
  name: string;
  title: string;
  /** 函数描述；缺失为空串（题面降级顺序与行为一致） */
  description: string;
  relatedConcepts: string[];
}

export interface OntologyConcept {
  name: string;
  title: string;
  /** 概念描述（039）；缺失为空串（step2 提示词辅助字段，按 120 字码点截断） */
  description: string;
}

export interface OntologyRelation {
  name: string;
  source: string;
  target: string;
  /**
   * 关系中文名（`object_relations[].title`），五元组展示用；缺省 null 表示本体文件没写，
   * 展示层回退 `name`（升版兼容：老本体不写 title 也不会让提示出现空槽）。
   */
  title?: string | null;
  relationType: string[];
  cardinality: string | null;
}

export interface OntologyDefinition {
  filePath: string;
  ontologyId: string;
  ontologyName: string | null;
  scenarioId: string | null;
  scenarioName: string | null;
  behaviors: OntologyBehavior[];
  functions: OntologyFunction[];
  concepts: OntologyConcept[];
  relations: OntologyRelation[];
}

export interface OntologyIndex {
  byId: Map<string, OntologyDefinition[]>;
  all: OntologyDefinition[];
  warnings: string[];
}

export interface SkillCandidate {
  qid: string;
  header: SkillHeaderLike;
  matchedOntologies: OntologyDefinition[];
  isOntologySkill: boolean;
  index: number;
}

/** `skill-header.ts` 的结构子集（避免 types 与实现互相 import） */
export interface SkillHeaderLike {
  name: string;
  description: string;
  dirName: string;
  metadata: {
    ontologyId: string | null;
    ontologyName: string | null;
    scenarioId: string | null;
    scenarioName: string | null;
  };
}

export type CapabilityKind = 'behavior' | 'function';

export interface CapabilityCandidate {
  qid: string;
  kind: CapabilityKind;
  name: string;
  title: string;
  description: string;
  ontologyId: string;
  ontologyName: string | null;
  concept: string | null;
  relatedConcepts: string[];
  index: number;
}

/** 非 LLM（Laya）模式 step2：本体概念候选（逐候选 noul 判定） */
export interface ConceptCandidate {
  qid: string;
  ontologyId: string;
  ontologyName: string | null;
  name: string;
  title: string;
  description: string;
  index: number;
}

/** 非 LLM（Laya）模式 step2：过阈值的聚焦概念（保留判分供留档/观测） */
export interface ConceptDecision {
  ontologyId: string;
  ontologyName: string | null;
  name: string;
  title: string;
  description: string;
  score: number;
  index: number;
}

export interface SkillDecision {
  header: SkillHeaderLike;
  isOntology: boolean;
  ontologyId: string | null;
  score: number | null;
  selected: boolean;
  reason: string | null;
}

export interface CapabilityDecision {
  name: string;
  title: string;
  ontologyId: string;
  ontologyName: string | null;
  concept: string | null;
  /** 判分；LLM 模式恒为 `null`（无分数契约） */
  score: number | null;
  index: number;
}

export interface FunctionDecision {
  name: string;
  title: string;
  ontologyId: string;
  ontologyName: string | null;
  /** 判分；LLM 模式恒为 `null`（无分数契约） */
  score: number | null;
  relatedConcepts: string[];
  index: number;
}

export interface ConceptQueryDecision {
  name: string;
  title: string;
  ontologyId: string;
  ontologyName: string | null;
  concept: string;
  index: number;
}

export interface CapabilitySelection {
  behaviors: CapabilityDecision[];
  functions: FunctionDecision[];
  conceptQueries: ConceptQueryDecision[];
}

export type QuestionMap = Record<string, SystemOneQuestion>;

export interface FocusToolTip {
  name: string;
  title: string;
  ontology_id: string;
  ontology_name: string | null;
}

/** 谁决定了该条目进入本轮；与 `BehaviorDirection` 正交，勿再把方向塞进这里 */
export type FocusOrigin = 'judged' | 'rule';

/** 相对判定起点的位置；`self` 等价于 `hop === 0` */
export type BehaviorDirection = 'self' | 'upstream' | 'downstream';

/** 概念只向上游发散（019 FR-003），故排除 `downstream` 以免出现死值 */
export type ConceptDirection = Extract<BehaviorDirection, 'self' | 'upstream'>;

export interface ExpansionEdge {
  /**
   * 所属本体。**必须带**：`ExpansionChannel` 是多个入选本体累加出来的，
   * 两个本体出现同名概念时，靠它区分"这条边属于谁"，否则路径会串到别的本体。
   */
  ontologyId: string;
  from: string;
  relation: string;
  to: string;
  hop: number;
}

export interface ExpandedConcept {
  ontologyId: string;
  ontologyName: string | null;
  name: string;
  title: string;
  hop: number;
  viaConcept: string;
  viaRelation: string;
  /**
   * 本跳的**全部**入边（2026-11-26 修丢边）。
   *
   * 概念只发散一次（`visited` 去环），但"从哪几条关系过来"必须全留：
   * 多起点共享同一上游时（库存 → 原材料 ← 采购单），只留首条入边会让后到的
   * 起点行为整条路径消失，`record.concepts[].viaConcept` 也会指错来路。
   */
  edges: ExpansionEdge[];
}

export interface ExpandedBehavior {
  ontologyId: string;
  ontologyName: string | null;
  name: string;
  title: string;
  concept: string | null;
  hop: number;
  viaConcept: string;
  fromConcept: string;
}

/** 单个通道的发散产出（概念 + 行为，各自独立上限） */
export interface ExpansionChannel {
  concepts: ExpandedConcept[];
  behaviors: ExpandedBehavior[];
  directEdges: ExpansionEdge[];
}

/** 一次发散的总产出；`truncated` 表示行为候选触达上限 */
export interface ExpansionResult {
  upstream: ExpansionChannel;
  downstream: ExpansionChannel;
  warnings: string[];
  truncated: boolean;
}

/** 领域（命中的技能）；`ontologyId` 非本体技能恒为 `null` */
export interface FocusDomain {
  skillName: string;
  isOntology: boolean;
  ontologyId: string | null;
  ontologyName: string | null;
  /** 技能判分；未判分时 `null` */
  score: number | null;
  /** 展示序（分数降序后的稳定序） */
  order: number;
}

/** 对象（本体概念）；`title` 缺省时以 `name` 兜底 */
export interface FocusObject {
  name: string;
  title: string;
  ontologyId: string;
  /** 归属领域键 */
  domainKey: string;
}

export type FocusCapabilityKind = 'behavior' | 'function';

/** 功能（行为 / 函数）；函数恒为 `opType: null` */
export interface FocusCapability {
  name: string;
  title: string;
  kind: FocusCapabilityKind;
  /** 读写类别；本体未声明时按只读 */
  opType: 'command' | 'query' | null;
  ontologyId: string;
  domainKey: string;
  /** 判分；取数行为与用户澄清选中项各有取值为 `null` / 候选得分 */
  score: number | null;
  /** 关联对象（概念标识）；行为至多 1 个，函数可多个 */
  objectNames: string[];
  origin: FocusOrigin;
}

/** 三层聚焦结果的唯一载体 */
export interface FocusLayers {
  domains: FocusDomain[];
  objects: FocusObject[];
  capabilities: FocusCapability[];
}
