/**
 * 039 意图聚焦 LLM 模式：step1（选本体技能）→ step2（选聚焦概念）→ step3（确定性提取能力）。
 *
 * 与 Laya 判定链完全独立：无分数、无阈值、无澄清；任何失败或空结果都早退为
 * `LlmFocusEarlyExit`（由 runner 写早退记录），本函数不抛业务异常。
 */
import type { ModelSelection, UsageInfo } from '../../../types.js';
import type {
  CapabilityDecision,
  ConceptQueryDecision,
  FunctionDecision,
  OntologyDefinition,
  OntologyIndex,
  SkillCandidate,
  SkillDecision,
} from '../types.js';
import { extractLlmCapabilities } from './extract.js';
import { conceptSelectionKey, parseConceptSelection, parseSkillSelection } from './parse.js';
import {
  buildConceptCandidateGroups,
  buildConceptFocusRequest,
  buildSkillFocusRequest,
  selectOntologySkillCandidates,
  type FocusPromptRequest,
} from './prompts.js';
import type {
  FocusedConceptRef,
  FocusLlm,
  LlmDegradedReason,
  LlmFocusEarlyExit,
  LlmFocusSelection,
} from './types.js';

/** 整轮预算内的步进分配常量 */
export const LLM_FOCUS_LIMITS = {
  /** 单步调用前预留的收尾余量 */
  stepMarginMs: 100,
  /** 剩余预算低于该值不再发起 LLM 调用 */
  minStepBudgetMs: 200,
  /** 单步调用上限（避免第一步吃光整轮预算） */
  maxStepMs: 20_000,
} as const;

export interface LlmFocusStepLog {
  step: 'skill' | 'concept';
  status: 'done' | 'empty' | 'failed';
  duration_ms: number;
  candidate_count: number;
  selected_count: number;
}

export interface LlmFocusRunInput {
  query: string;
  /** 可聚焦技能候选（runner 传入；内部再筛为本体技能） */
  candidates: readonly SkillCandidate[];
  index: OntologyIndex;
  llm: FocusLlm;
  timeoutMs: number;
  model?: ModelSelection;
  signal?: AbortSignal;
  now: () => number;
  /** token 用量回调（每一步 LLM 调用的 done.usage 都会上报） */
  onUsage?: (usage: UsageInfo) => void;
  logStep?: (fields: LlmFocusStepLog) => void;
  logDegraded?: (step: 'skill' | 'concept', reason: LlmDegradedReason, detail: string) => void;
}

export interface LlmFocusRunOutcome {
  focused: boolean;
  earlyExit: LlmFocusEarlyExit | null;
  selection: LlmFocusSelection | null;
  skills: SkillDecision[];
  selectedSkillCandidates: SkillCandidate[];
  selectedOntologies: OntologyDefinition[];
  concepts: FocusedConceptRef[];
  behaviors: CapabilityDecision[];
  functions: FunctionDecision[];
  conceptQueries: ConceptQueryDecision[];
  warnings: string[];
}

interface StepOk {
  ok: true;
  text: string;
  durationMs: number;
}

interface StepFail {
  ok: false;
  reason: LlmDegradedReason;
  detail: string;
  durationMs: number;
}

type StepResult = StepOk | StepFail;

function baseOutcome(): LlmFocusRunOutcome {
  return {
    focused: false,
    earlyExit: null,
    selection: null,
    skills: [],
    selectedSkillCandidates: [],
    selectedOntologies: [],
    concepts: [],
    behaviors: [],
    functions: [],
    conceptQueries: [],
    warnings: [],
  };
}

export async function runLlmFocus(input: LlmFocusRunInput): Promise<LlmFocusRunOutcome> {
  const base = baseOutcome();
  const ontologyCandidates = selectOntologySkillCandidates(input.candidates);
  if (ontologyCandidates.length === 0) {
    return { ...base, earlyExit: { kind: 'empty', reason: 'llm_no_skill' } };
  }

  const started = input.now();
  const deadline = started + Math.max(0, input.timeoutMs);

  // ---------- step1：选本体技能 ----------
  const skillRequest = buildSkillFocusRequest(input.query, ontologyCandidates);
  const allowedSkillNames = new Set(ontologyCandidates.map((candidate) => candidate.header.name));
  const skillStep = await callStep(input, deadline, 'skill', skillRequest);
  if (!skillStep.ok) {
    input.logStep?.({
      step: 'skill',
      status: 'failed',
      duration_ms: skillStep.durationMs,
      candidate_count: ontologyCandidates.length,
      selected_count: 0,
    });
    input.logDegraded?.('skill', skillStep.reason, skillStep.detail);
    return {
      ...base,
      earlyExit: { kind: 'degraded', reason: skillStep.reason, message: skillStep.detail },
    };
  }
  const parsedSkills = parseSkillSelection(skillStep.text, allowedSkillNames);
  if (!parsedSkills.ok) {
    input.logStep?.({
      step: 'skill',
      status: 'failed',
      duration_ms: skillStep.durationMs,
      candidate_count: ontologyCandidates.length,
      selected_count: 0,
    });
    input.logDegraded?.('skill', 'llm_bad_json', '技能选择输出不是合法 JSON');
    return {
      ...base,
      earlyExit: { kind: 'degraded', reason: 'llm_bad_json', message: '技能选择输出不是合法 JSON' },
    };
  }

  const selectedNames = new Set(parsedSkills.data);
  const skills: SkillDecision[] = ontologyCandidates.map((candidate) => {
    const selected = selectedNames.has(candidate.header.name);
    return {
      header: candidate.header,
      isOntology: true,
      ontologyId: candidate.header.metadata.ontologyId,
      score: null,
      selected,
      reason: selected ? 'llm_selected' : 'llm_not_selected',
    };
  });

  if (parsedSkills.data.length === 0) {
    input.logStep?.({
      step: 'skill',
      status: 'empty',
      duration_ms: skillStep.durationMs,
      candidate_count: ontologyCandidates.length,
      selected_count: 0,
    });
    return { ...base, skills, earlyExit: { kind: 'empty', reason: 'llm_no_skill' } };
  }
  input.logStep?.({
    step: 'skill',
    status: 'done',
    duration_ms: skillStep.durationMs,
    candidate_count: ontologyCandidates.length,
    selected_count: parsedSkills.data.length,
  });

  // 选中候选保持 LLM 返回顺序（截断/去重已在解析层完成）
  const byName = new Map(ontologyCandidates.map((candidate) => [candidate.header.name, candidate]));
  const selectedSkillCandidates = parsedSkills.data
    .map((name) => byName.get(name))
    .filter((candidate): candidate is SkillCandidate => candidate !== undefined);
  const selectedIds = new Set<string>();
  for (const candidate of selectedSkillCandidates) {
    for (const ontology of candidate.matchedOntologies) selectedIds.add(ontology.ontologyId);
  }
  const selectedOntologies = input.index.all.filter((ontology) => selectedIds.has(ontology.ontologyId));

  // ---------- step2：选聚焦概念 ----------
  const groups = buildConceptCandidateGroups(selectedOntologies);
  const candidateCount = groups.reduce((sum, group) => sum + group.concepts.length, 0);
  const partial: LlmFocusRunOutcome = {
    ...base,
    skills,
    selectedSkillCandidates,
    selectedOntologies,
  };
  if (candidateCount === 0) {
    return { ...partial, earlyExit: { kind: 'empty', reason: 'llm_no_concept_candidates' } };
  }

  const allowedConcepts = new Set<string>();
  for (const group of groups) {
    for (const concept of group.concepts) {
      allowedConcepts.add(conceptSelectionKey(concept.ontology_id, concept.name));
    }
  }
  const conceptRequest = buildConceptFocusRequest(input.query, groups);
  const conceptStep = await callStep(input, deadline, 'concept', conceptRequest);
  if (!conceptStep.ok) {
    input.logStep?.({
      step: 'concept',
      status: 'failed',
      duration_ms: conceptStep.durationMs,
      candidate_count: candidateCount,
      selected_count: 0,
    });
    input.logDegraded?.('concept', conceptStep.reason, conceptStep.detail);
    return {
      ...partial,
      earlyExit: { kind: 'degraded', reason: conceptStep.reason, message: conceptStep.detail },
    };
  }
  const parsedConcepts = parseConceptSelection(conceptStep.text, allowedConcepts);
  if (!parsedConcepts.ok) {
    input.logStep?.({
      step: 'concept',
      status: 'failed',
      duration_ms: conceptStep.durationMs,
      candidate_count: candidateCount,
      selected_count: 0,
    });
    input.logDegraded?.('concept', 'llm_bad_json', '概念选择输出不是合法 JSON');
    return {
      ...partial,
      earlyExit: { kind: 'degraded', reason: 'llm_bad_json', message: '概念选择输出不是合法 JSON' },
    };
  }
  if (parsedConcepts.data.length === 0) {
    input.logStep?.({
      step: 'concept',
      status: 'empty',
      duration_ms: conceptStep.durationMs,
      candidate_count: candidateCount,
      selected_count: 0,
    });
    return { ...partial, earlyExit: { kind: 'empty', reason: 'llm_no_concept' } };
  }
  input.logStep?.({
    step: 'concept',
    status: 'done',
    duration_ms: conceptStep.durationMs,
    candidate_count: candidateCount,
    selected_count: parsedConcepts.data.length,
  });

  const concepts = parsedConcepts.data;

  // ---------- step3：确定性提取 ----------
  const extraction = extractLlmCapabilities(concepts, selectedOntologies);
  if (extraction.behaviors.length === 0 && extraction.functions.length === 0) {
    return {
      ...partial,
      concepts,
      earlyExit: { kind: 'empty', reason: 'llm_no_capability' },
    };
  }

  const selection: LlmFocusSelection = {
    skills,
    selectedSkillCandidates,
    concepts,
    behaviors: extraction.behaviors,
    functions: extraction.functions,
    conceptQueries: extraction.conceptQueries,
    selectedOntologies,
    warnings: [],
  };

  return {
    ...partial,
    concepts,
    behaviors: extraction.behaviors,
    functions: extraction.functions,
    conceptQueries: extraction.conceptQueries,
    focused: true,
    earlyExit: null,
    selection,
  };
}

async function callStep(
  input: LlmFocusRunInput,
  deadline: number,
  step: 'skill' | 'concept',
  request: FocusPromptRequest,
): Promise<StepResult> {
  const stepStarted = input.now();
  if (input.signal?.aborted) {
    return { ok: false, reason: 'llm_aborted', detail: '本轮已中止', durationMs: 0 };
  }
  const remaining = deadline - stepStarted;
  if (remaining < LLM_FOCUS_LIMITS.minStepBudgetMs) {
    return {
      ok: false,
      reason: 'llm_budget_exhausted',
      detail: `聚焦预算不足（剩余 ${Math.max(0, remaining)}ms）`,
      durationMs: 0,
    };
  }
  const timeoutMs = Math.min(LLM_FOCUS_LIMITS.maxStepMs, remaining - LLM_FOCUS_LIMITS.stepMarginMs);
  if (timeoutMs <= 0) {
    return {
      ok: false,
      reason: 'llm_budget_exhausted',
      detail: '聚焦预算不足',
      durationMs: 0,
    };
  }

  try {
    const text = await input.llm.complete({
      systemPrompt: request.systemPrompt,
      messages: request.messages,
      ...(input.model ? { model: input.model } : {}),
      timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onUsage ? { onUsage: input.onUsage } : {}),
    });
    return { ok: true, text, durationMs: Math.max(0, input.now() - stepStarted) };
  } catch (err) {
    const durationMs = Math.max(0, input.now() - stepStarted);
    const failureReason = (err as { reason?: unknown })?.reason;
    const detail = err instanceof Error ? err.message : String(err);
    if (failureReason === 'aborted') {
      return { ok: false, reason: 'llm_aborted', detail, durationMs };
    }
    const stepReason: LlmDegradedReason =
      step === 'skill' ? 'llm_skill_failed' : 'llm_concept_failed';
    if (failureReason === 'timeout') {
      return { ok: false, reason: stepReason, detail: `timeout: ${detail}`, durationMs };
    }
    return { ok: false, reason: stepReason, detail, durationMs };
  }
}
