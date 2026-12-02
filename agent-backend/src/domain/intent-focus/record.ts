import type { IntentFocusDisposition } from './state.js';
import type { ClarificationCandidateRecord } from './clarification.js';
import type { ClarificationOutcome } from '../interaction-gate.js';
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
  BehaviorSource,
  CapabilityDecision,
  CapabilitySelection,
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
  source: 'direct' | 'upstream';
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

  return {
    thread_id: input.threadId,
    agent_name: input.agentName,
    message_id: input.messageId,
    input: input.input,
    input_truncated: input.inputTruncated,
    disposition: input.disposition,
    reason: input.reason,
    model: input.model,
    round_ms: input.roundMs,
    candidates: input.candidateCount,
    batches: input.batches,
    truncated: input.truncated,
    depth: input.depth ?? 0,
    skills,
    concepts: (input.concepts ?? []).map(toConceptRecord),
    behaviors: [
      ...direct,
      ...conceptQueryRecords,
      ...(input.upstreamBehaviors ?? []).map(toExpandedRecord('upstream')),
    ],
    tool_tip_behaviors: [
      ...direct,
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
    source: 'direct',
    hop: 0,
    via_concept: decision.concept,
    from_concept: null,
  };
}

function toExpandedRecord(
  source: Exclude<BehaviorSource, 'direct'>,
): (behavior: ExpandedBehavior) => CapabilityFocusRecord {
  return (behavior) => ({
    name: behavior.name,
    title: behavior.title,
    ontology_id: behavior.ontologyId,
    ontology_name: behavior.ontologyName,
    score: null,
    source,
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
    source: 'concept_query',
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
    source: entry.source,
    hop: entry.hop,
    via_concept: entry.viaConcept,
    via_edges: (entry.edges ?? []).map((edge) => ({ from: edge.from, relation: edge.relation })),
  };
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
      source: capability.source,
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