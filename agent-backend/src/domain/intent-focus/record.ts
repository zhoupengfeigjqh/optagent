import type { IntentFocusDisposition } from './state.js';
import type { ClarificationCandidateRecord } from './clarification.js';
import type { ClarificationOutcome } from '../interaction-gate.js';
import {
  DEFAULT_INTENT_FOCUS_MODE,
  type IntentFocusMode,
} from '../focus-mode.js';
import {
  REWRITE_RECORD_DEFAULTS,
  type CapabilityFocusRecord,
  type ClarificationFocusRecord,
  type ConceptFocusRecord,
  type FocusLayersRecord,
  type FunctionFocusRecord,
  type IntentFocusRecordDraft,
  type RewriteFocusRecord,
  type SkillFocusRecord,
} from './store.js';
import type {
  BehaviorDirection,
  CapabilityDecision,
  CapabilitySelection,
  ConceptDirection,
  ConceptQueryDecision,
  ExpandedBehavior,
  FocusLayers,
  FunctionDecision,
  SkillDecision,
} from './types.js';

export interface ConceptEntry {
  ontologyId: string;
  ontologyName: string | null;
  name: string;
  title: string;
  /** 概念只有起点与上游两种位置；来源恒为判定 */
  direction: ConceptDirection;
  hop: number;
  viaConcept: string | null;
  edges?: ReadonlyArray<{ from: string; relation: string }>;
}

export interface RecordInput {
  threadId: string;
  agentName: string;
  messageId: string | null;
  input: string;
  inputTruncated: boolean;
  disposition: IntentFocusDisposition;
  reason: string | null;
  /** 039：本轮真实意图聚焦模式（缺省 non_llm，兼容既有调用方） */
  intentFocusMode?: IntentFocusMode;
  model: string | null;
  roundMs: number | null;
  candidateCount: number;
  batches: number;
  truncated: boolean;
  /**
   * 本轮生效的聚焦阶数（0 = 只聚焦本身）。
   *
   * 019 新增的四项都给了缺省：空结果 / 降级 / 跳过分支没有发散，
   * 缺省即"无发散"，调用方不必为了补字段而重写早退路径。
   */
  depth?: number;
  skills: readonly SkillDecision[];
  capabilities: CapabilitySelection;
  concepts?: readonly ConceptEntry[];
  upstreamBehaviors?: readonly ExpandedBehavior[];
  downstreamBehaviors?: readonly ExpandedBehavior[];
  prompt: string;
  promptTruncated: boolean;
  warnings: readonly string[];
  error: string | null;
  rewrite?: Partial<RewriteFocusRecord>;
  /** 031：三层快照（可选；缺省即不写该键） */
  layers?: FocusLayers;
  /** 031：澄清留痕（可选；缺省即不写该键） */
  clarification?: ClarificationRecordInput;
}

/** 031：澄清留痕的输入形状（与编排结果同源） */
export interface ClarificationRecordInput {
  triggered: boolean;
  outcome: ClarificationOutcome | null;
  candidates: readonly ClarificationCandidateRecord[];
  selected: readonly string[];
  waitMs: number;
}

export function buildRecordDraft(input: RecordInput): IntentFocusRecordDraft {
  const skills: SkillFocusRecord[] = input.skills.map((skill) => ({
    name: skill.header.name,
    description: skill.header.description,
    is_ontology: skill.isOntology,
    ontology_id: skill.ontologyId,
    score: skill.score,
    selected: skill.selected,
    reason: skill.reason,
  }));

  const direct: CapabilityFocusRecord[] = input.capabilities.behaviors.map(toDirectRecord);
  const conceptQueryRecords = input.capabilities.conceptQueries.map(toConceptQueryRecord);
  // 澄清条目在 layers 里已归一为 origin='user'，此处补进两个数组：
  // 澄清行为确实参与了提示与发散，留档缺它会让下游发散条目的概念引用无法反查
  const clarifiedBehaviors = toClarifiedBehaviorRecords(input.layers, direct);
  const conceptRecords = (input.concepts ?? []).map(toConceptRecord);
  const clarifiedConcepts = toClarifiedConceptRecords(
    input.layers,
    clarifiedBehaviors,
    conceptRecords,
  );

  return {
    thread_id: input.threadId,
    agent_name: input.agentName,
    message_id: input.messageId,
    input: input.input,
    input_truncated: input.inputTruncated,
    disposition: input.disposition,
    reason: input.reason,
    intent_focus_mode: input.intentFocusMode ?? DEFAULT_INTENT_FOCUS_MODE,
    model: input.model,
    round_ms: input.roundMs,
    candidates: input.candidateCount,
    batches: input.batches,
    truncated: input.truncated,
    depth: input.depth ?? 0,
    skills,
    concepts: [
      ...conceptRecords.filter((entry) => entry.direction === 'self'),
      ...clarifiedConcepts,
      ...conceptRecords.filter((entry) => entry.direction !== 'self'),
    ],
    behaviors: [
      ...direct,
      ...conceptQueryRecords,
      ...clarifiedBehaviors,
      ...(input.upstreamBehaviors ?? []).map(toExpandedRecord('upstream')),
    ],
    tool_tip_behaviors: [
      ...direct,
      ...clarifiedBehaviors,
      ...(input.downstreamBehaviors ?? []).map(toExpandedRecord('downstream')),
    ],
    functions: input.capabilities.functions.map(toFunctionRecord),
    prompt: input.prompt,
    prompt_truncated: input.promptTruncated,
    warnings: [...input.warnings],
    error: input.error,
    need_rewrite: input.rewrite?.need_rewrite ?? REWRITE_RECORD_DEFAULTS.need_rewrite,
    rewrite_keyword: input.rewrite?.rewrite_keyword ?? REWRITE_RECORD_DEFAULTS.rewrite_keyword,
    rewrite_query: input.rewrite?.rewrite_query ?? REWRITE_RECORD_DEFAULTS.rewrite_query,
    rewrite_truncated: input.rewrite?.rewrite_truncated ?? REWRITE_RECORD_DEFAULTS.rewrite_truncated,
    rewrite_ms: input.rewrite?.rewrite_ms ?? REWRITE_RECORD_DEFAULTS.rewrite_ms,
    rewrite_history_turns:
      input.rewrite?.rewrite_history_turns ?? REWRITE_RECORD_DEFAULTS.rewrite_history_turns,
    rewrite_reason: input.rewrite?.rewrite_reason ?? REWRITE_RECORD_DEFAULTS.rewrite_reason,
    ...(input.layers ? { layers: toLayersRecord(input.layers) } : {}),
    ...(input.clarification ? { clarification: toClarificationRecord(input.clarification) } : {}),
  };
}

function toDirectRecord(decision: CapabilityDecision): CapabilityFocusRecord {
  return {
    name: decision.name,
    title: decision.title,
    ontology_id: decision.ontologyId,
    ontology_name: decision.ontologyName,
    score: decision.score,
    origin: 'judged',
    direction: 'self',
    hop: 0,
    via_concept: decision.concept,
    from_concept: null,
  };
}

function toExpandedRecord(
  direction: Exclude<BehaviorDirection, 'self'>,
): (behavior: ExpandedBehavior) => CapabilityFocusRecord {
  return (behavior) => ({
    name: behavior.name,
    title: behavior.title,
    ontology_id: behavior.ontologyId,
    ontology_name: behavior.ontologyName,
    score: null,
    origin: 'judged',
    direction,
    hop: behavior.hop,
    via_concept: behavior.viaConcept,
    from_concept: behavior.fromConcept,
  });
}

function toFunctionRecord(fn: FunctionDecision): FunctionFocusRecord {
  return {
    name: fn.name,
    title: fn.title,
    ontology_id: fn.ontologyId,
    ontology_name: fn.ontologyName,
    score: fn.score,
    related_concepts: [...fn.relatedConcepts],
  };
}

function toConceptQueryRecord(query: ConceptQueryDecision): CapabilityFocusRecord {
  return {
    name: query.name,
    title: query.title,
    ontology_id: query.ontologyId,
    ontology_name: query.ontologyName,
    score: null,
    origin: 'rule',
    direction: 'self',
    hop: 0,
    via_concept: query.concept,
    from_concept: null,
  };
}

function toConceptRecord(entry: ConceptEntry): ConceptFocusRecord {
  return {
    name: entry.name,
    title: entry.title,
    ontology_id: entry.ontologyId,
    ontology_name: entry.ontologyName,
    origin: 'judged',
    direction: entry.direction,
    hop: entry.hop,
    via_concept: entry.viaConcept,
    via_edges: (entry.edges ?? []).map((edge) => ({ from: edge.from, relation: edge.relation })),
  };
}

/** `layers.domains` 的 ontologyId → ontologyName（`FocusCapability` 自身不带本体名） */
function ontologyNameMap(layers: FocusLayers): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const domain of layers.domains) {
    if (domain.ontologyId) map.set(domain.ontologyId, domain.ontologyName);
  }
  return map;
}

/**
 * 澄清选中的行为：从 `layers.capabilities` 取 `origin='user'` 的行为，与判定命中项去重。
 *
 * 只收行为：澄清选中的函数由 functions 通道承载，塞进 behaviors 会让两个数组语义重叠。
 */
function toClarifiedBehaviorRecords(
  layers: FocusLayers | undefined,
  existing: readonly CapabilityFocusRecord[],
): CapabilityFocusRecord[] {
  if (!layers) return [];
  const names = ontologyNameMap(layers);
  const taken = new Set(existing.map((entry) => `${entry.ontology_id}/${entry.name}`));
  const records: CapabilityFocusRecord[] = [];
  for (const capability of layers.capabilities) {
    if (capability.origin !== 'user' || capability.kind !== 'behavior') continue;
    const key = `${capability.ontologyId}/${capability.name}`;
    if (taken.has(key)) continue;
    taken.add(key);
    records.push({
      name: capability.name,
      title: capability.title,
      ontology_id: capability.ontologyId,
      ontology_name: names.get(capability.ontologyId) ?? null,
      score: capability.score,
      origin: 'user',
      direction: 'self',
      hop: 0,
      via_concept: capability.objectNames[0] ?? null,
      from_concept: null,
    });
  }
  return records;
}

/** 澄清行为关联的对象：从 `layers.objects` 取，与既有概念去重，避免 via_concept 悬空 */
function toClarifiedConceptRecords(
  layers: FocusLayers | undefined,
  clarifiedBehaviors: readonly CapabilityFocusRecord[],
  existing: readonly ConceptFocusRecord[],
): ConceptFocusRecord[] {
  if (!layers || clarifiedBehaviors.length === 0) return [];
  const wanted = new Set(
    clarifiedBehaviors
      .filter((entry) => entry.via_concept !== null)
      .map((entry) => `${entry.ontology_id}/${entry.via_concept}`),
  );
  const names = ontologyNameMap(layers);
  const taken = new Set(existing.map((entry) => `${entry.ontology_id}/${entry.name}`));
  const records: ConceptFocusRecord[] = [];
  for (const object of layers.objects) {
    const key = `${object.ontologyId}/${object.name}`;
    if (!wanted.has(key) || taken.has(key)) continue;
    taken.add(key);
    records.push({
      name: object.name,
      title: object.title,
      ontology_id: object.ontologyId,
      ontology_name: names.get(object.ontologyId) ?? null,
      origin: 'judged',
      direction: 'self',
      hop: 0,
      via_concept: null,
      via_edges: [],
    });
  }
  return records;
}

/** 031：三层快照的留档映射（只写不读） */
function toLayersRecord(layers: FocusLayers): FocusLayersRecord {
  return {
    domains: layers.domains.map((domain) => ({
      skill_name: domain.skillName,
      is_ontology: domain.isOntology,
      ontology_id: domain.ontologyId,
      ontology_name: domain.ontologyName,
      score: domain.score,
      order: domain.order,
    })),
    objects: layers.objects.map((object) => ({
      name: object.name,
      title: object.title,
      ontology_id: object.ontologyId,
      domain_key: object.domainKey,
    })),
    capabilities: layers.capabilities.map((capability) => ({
      name: capability.name,
      title: capability.title,
      kind: capability.kind,
      op_type: capability.opType,
      ontology_id: capability.ontologyId,
      domain_key: capability.domainKey,
      score: capability.score,
      object_names: [...capability.objectNames],
      origin: capability.origin,
    })),
  };
}

/** 031：澄清留痕映射；结局缺失按「中断」处理（异常降级时无结局） */
function toClarificationRecord(input: ClarificationRecordInput): ClarificationFocusRecord {
  return {
    triggered: input.triggered,
    outcome: toClarificationOutcome(input.outcome),
    candidate_count: input.candidates.length,
    candidates: input.candidates.map((candidate) => ({
      ...candidate,
      object_names: [...candidate.object_names],
    })),
    selected: [...input.selected],
    wait_ms: input.waitMs,
  };
}

function toClarificationOutcome(
  outcome: ClarificationOutcome | null,
): ClarificationFocusRecord['outcome'] {
  if (outcome === null) return 'aborted';
  if (outcome.kind === 'submit') return 'selected';
  if (outcome.kind === 'expired') return 'expired';
  return outcome.reason === 'aborted' ? 'aborted' : 'skipped';
}