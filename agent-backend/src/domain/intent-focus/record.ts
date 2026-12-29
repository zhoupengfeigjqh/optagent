import type { IntentFocusDisposition } from './state.js';
import { DEFAULT_INTENT_FOCUS_MODE, type IntentFocusMode } from '../focus-mode.js';
import {
  REWRITE_RECORD_DEFAULTS,
  type CapabilityFocusRecord,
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
  /** 042：非 LLM（Laya）模式判定分的聚焦概念保留分数；LLM/发散概念不写该键 */
  score?: number | null;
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
  const conceptRecords = (input.concepts ?? []).map(toConceptRecord);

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
      ...conceptRecords.filter((entry) => entry.direction !== 'self'),
    ],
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
    rewrite_truncated:
      input.rewrite?.rewrite_truncated ?? REWRITE_RECORD_DEFAULTS.rewrite_truncated,
    rewrite_ms: input.rewrite?.rewrite_ms ?? REWRITE_RECORD_DEFAULTS.rewrite_ms,
    rewrite_history_turns:
      input.rewrite?.rewrite_history_turns ?? REWRITE_RECORD_DEFAULTS.rewrite_history_turns,
    rewrite_reason: input.rewrite?.rewrite_reason ?? REWRITE_RECORD_DEFAULTS.rewrite_reason,
    ...(input.layers ? { layers: toLayersRecord(input.layers) } : {}),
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
    ...(entry.score === undefined ? {} : { score: entry.score }),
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
      origin: capability.origin,
    })),
  };
}
