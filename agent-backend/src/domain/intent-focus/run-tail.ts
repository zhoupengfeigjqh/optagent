/**
 * 039：意图聚焦「共用下游尾部」。
 *
 * 非 LLM（Laya）与 LLM 模式在各自判定完成后共用同一套下游：
 * 三层 → （澄清仅非 LLM）→ 发散 → 提示铸造 → 工具提示 / 规划资格。
 * 两种模式的差异只在上游如何产出 `CapabilitySelection` 与 `FocusLayers`。
 */
import {
  expansionStartBehaviors,
  runExpansionStage,
  type ExpansionStageResult,
} from './expansion-stage.js';
import { directConceptEntries, type OntologyIndexView } from './ontology-index.js';
import { composeConceptOnlyPrompt, composeFocusPrompt, maxPromptChars } from './prompt.js';
import type { ConceptEntry } from './record.js';
import type { RecordTarget } from './run-record.js';
import type { FocusOutcomeWriter } from './run-outcomes.js';
import type { IntentFocusInput, IntentFocusResult, IntentFocusRunnerDeps } from './runner.types.js';
import { decideDisposition } from './state.js';
import type { RewriteFocusRecord } from './store.js';
import type { IntentFocusMode } from '../focus-mode.js';
import { buildFocusToolTips } from '../next-actions.js';
import { buildFocusLayers } from './layers.js';
import type {
  CapabilitySelection,
  FocusLayers,
  OntologyDefinition,
  SkillDecision,
} from './types.js';

export interface FocusTailInput {
  /** 澄清合并之后的三层（LLM 模式为 step1~3 之后的三层） */
  layers: FocusLayers;
  selection: CapabilitySelection;
  selectedOntologies: readonly OntologyDefinition[];
  ontologyView: OntologyIndexView;
  depth: number;
}

export interface FocusTailOutput {
  directConcepts: ConceptEntry[];
  expansion: ExpansionStageResult['expansion'];
  focusPaths: ExpansionStageResult['focusPaths'];
  prompt: string;
  promptTruncated: boolean;
  planEligible: boolean;
  warnings: string[];
}

export function runFocusTail(input: FocusTailInput): FocusTailOutput {
  const directConcepts = directConceptEntries(input.selection, input.ontologyView);
  const directBehaviors = expansionStartBehaviors(input.selection.behaviors, input.layers);
  const { expansion, focusPaths } = runExpansionStage({
    behaviors: directBehaviors,
    ontologies: input.selectedOntologies,
    depth: input.depth,
  });
  const composed = composeFocusPrompt(input.layers, {
    paths: focusPaths,
    maxChars: maxPromptChars(input.depth),
  });
  const hasOntologyDomain = input.layers.domains.some((domain) => domain.isOntology);
  const planEligible = hasOntologyDomain && input.layers.capabilities.length > 0;
  return {
    directConcepts,
    expansion,
    focusPaths,
    prompt: composed.prompt,
    promptTruncated: composed.truncated,
    planEligible,
    warnings: expansion.warnings,
  };
}

/** 构建三层（两种模式共用；入参由调用方裁决选中的技能与能力） */
export function buildLlmLayers(
  selection: CapabilitySelection,
  skills: readonly SkillDecision[],
  ontologies: readonly OntologyDefinition[],
  concepts: readonly { ontologyId: string; name: string }[],
): FocusLayers {
  const objectFilter = new Set(
    concepts.map((concept) => `${concept.ontologyId}\u0000${concept.name}`),
  );
  return buildFocusLayers({
    skills: skills.filter((decision) => decision.selected),
    behaviors: selection.behaviors,
    functions: selection.functions,
    conceptQueries: selection.conceptQueries,
    ontologies,
    conceptSeeds: concepts,
    objectFilter,
  });
}

/** 039：step2 聚焦概念 → 记录/提示用的直接命中概念条目（本体顺序与 title 由索引提供） */
export function focusedConceptEntries(
  concepts: readonly { ontologyId: string; name: string }[],
  view: OntologyIndexView,
  scores?: ReadonlyMap<string, number>,
): ConceptEntry[] {
  const seen = new Set<string>();
  const entries: ConceptEntry[] = [];
  for (const ref of concepts) {
    const key = `${ref.ontologyId}\u0000${ref.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const score = scores?.get(key);
    entries.push({
      ontologyId: ref.ontologyId,
      ontologyName: view.ontologyName(ref.ontologyId),
      name: ref.name,
      title: view.conceptTitle(ref.ontologyId, ref.name) ?? ref.name,
      direction: 'self',
      hop: 0,
      viaConcept: null,
      ...(score === undefined ? {} : { score }),
    });
  }
  return entries;
}

/** 两种模式共用的收尾上下文 */
export interface FocusFinishContext {
  deps: IntentFocusRunnerDeps;
  outcomes: FocusOutcomeWriter;
}

export interface ConceptOnlyFinishInput {
  input: IntentFocusInput;
  state: string;
  inputTruncated: boolean;
  target: RecordTarget;
  depth: number;
  mode: IntentFocusMode;
  model: string;
  roundMs: number;
  skillCount: number;
  focusableCount: number;
  selectedCount: number;
  candidateCount: number;
  batches: number;
  truncated: boolean;
  skills: readonly SkillDecision[];
  capabilities: CapabilitySelection;
  concepts: ConceptEntry[];
  focusedConcepts: readonly { ontologyId: string; name: string }[];
  selectedOntologies: readonly OntologyDefinition[];
  layers: FocusLayers;
  warnings: readonly string[];
  rewrite: Partial<RewriteFocusRecord>;
  error: string | null;
}

/**
 * 仅概念级聚焦收尾（两种模式共用）：只追加概念对象提示，不产出工具提示 /
 * 规划资格 / 发散，记录 `focused` 并写 `concept_only` 日志。
 */
export async function finishConceptOnlyFocus(
  ctx: FocusFinishContext,
  args: ConceptOnlyFinishInput,
): Promise<IntentFocusResult> {
  const modeLabel = args.mode === 'llm' ? 'LLM' : 'Laya';
  const composed = composeConceptOnlyPrompt(args.focusedConcepts, args.selectedOntologies);
  await ctx.outcomes.write(args.target, args.state, args.inputTruncated, {
    ...decideDisposition({
      kind: 'ok',
      skillCount: args.skillCount,
      focusableCount: args.focusableCount,
      selectedCount: args.selectedCount,
    }),
    intentFocusMode: args.mode,
    model: args.model,
    roundMs: args.roundMs,
    candidateCount: args.candidateCount,
    batches: args.batches,
    truncated: args.truncated,
    depth: args.depth,
    skills: args.skills,
    capabilities: args.capabilities,
    concepts: args.concepts,
    upstreamBehaviors: [],
    downstreamBehaviors: [],
    prompt: composed.prompt,
    promptTruncated: composed.truncated,
    warnings: args.warnings,
    rewrite: args.rewrite,
    error: args.error,
    layers: args.layers,
  });
  ctx.deps.logger?.info(
    {
      event: 'intent-focus.done',
      thread_id: args.input.threadId,
      agent_name: args.input.agentName,
      intent_focus_mode: args.mode,
      stage: 'prompt',
      reason: null,
      concept_only: true,
      depth: args.depth,
      skills_selected: args.selectedCount,
      concepts: args.concepts.length,
      behaviors: 0,
      functions: 0,
      concept_queries: 0,
      focus_paths: 0,
      upstream_behaviors: 0,
      downstream_behaviors: 0,
      prompt_chars: composed.prompt.length,
      round_ms: args.roundMs,
    },
    `意图聚焦（${modeLabel}·仅概念）：入选 ${args.selectedCount} 个技能、` +
      `${args.concepts.length} 个聚焦概念（无关联行为/函数，仅追加概念对象提示）`,
  );
  return { prompt: composed.prompt, toolTips: [], planEligible: false };
}

export interface FocusedFinishInput {
  input: IntentFocusInput;
  state: string;
  inputTruncated: boolean;
  target: RecordTarget;
  depth: number;
  mode: IntentFocusMode;
  model: string;
  roundMs: number;
  skillCount: number;
  focusableCount: number;
  selectedCount: number;
  candidateCount: number;
  batches: number;
  truncated: boolean;
  skills: readonly SkillDecision[];
  capabilities: CapabilitySelection;
  layers: FocusLayers;
  selectedOntologies: readonly OntologyDefinition[];
  ontologyView: OntologyIndexView;
  directConcepts: ConceptEntry[];
  warnings: readonly string[];
  rewrite: Partial<RewriteFocusRecord>;
  error: string | null;
}

/**
 * 聚焦成功后的共用尾部：发散 → 提示铸造 → 留档 → 日志。
 *
 * 两种模式的差异（技能/概念来源、分数、批次与错误归因）由调用方通过入参裁决，
 * 此处只保留完全一致的下游行为。
 */
export async function finishFocusedFocus(
  ctx: FocusFinishContext,
  args: FocusedFinishInput,
): Promise<IntentFocusResult> {
  const modeLabel = args.mode === 'llm' ? 'LLM' : 'Laya';
  const tail = runFocusTail({
    layers: args.layers,
    selection: args.capabilities,
    selectedOntologies: args.selectedOntologies,
    ontologyView: args.ontologyView,
    depth: args.depth,
  });
  const allWarnings = [...args.warnings, ...tail.warnings];

  await ctx.outcomes.write(args.target, args.state, args.inputTruncated, {
    ...decideDisposition({
      kind: 'ok',
      skillCount: args.skillCount,
      focusableCount: args.focusableCount,
      selectedCount: args.selectedCount,
    }),
    intentFocusMode: args.mode,
    model: args.model,
    roundMs: args.roundMs,
    candidateCount: args.candidateCount,
    batches: args.batches,
    truncated: args.truncated || tail.expansion.truncated,
    depth: args.depth,
    skills: args.skills,
    capabilities: args.capabilities,
    concepts: [
      ...args.directConcepts,
      ...tail.expansion.upstream.concepts.map((concept) => ({
        ontologyId: concept.ontologyId,
        ontologyName: concept.ontologyName,
        name: concept.name,
        title: concept.title,
        direction: 'upstream' as const,
        hop: concept.hop,
        viaConcept: concept.viaConcept,
        edges: concept.edges.map((edge) => ({ from: edge.from, relation: edge.relation })),
      })),
    ],
    upstreamBehaviors: tail.expansion.upstream.behaviors,
    downstreamBehaviors: tail.expansion.downstream.behaviors,
    prompt: tail.prompt,
    promptTruncated: tail.promptTruncated,
    warnings: allWarnings,
    rewrite: args.rewrite,
    error: args.error,
    layers: args.layers,
  });

  ctx.deps.logger?.info(
    {
      event: 'intent-focus.done',
      thread_id: args.input.threadId,
      agent_name: args.input.agentName,
      intent_focus_mode: args.mode,
      stage: 'prompt',
      reason: null,
      depth: args.depth,
      skills_selected: args.selectedCount,
      concepts: args.directConcepts.length + tail.expansion.upstream.concepts.length,
      behaviors: args.capabilities.behaviors.length,
      functions: args.capabilities.functions.length,
      concept_queries: args.capabilities.conceptQueries.length,
      focus_paths: tail.focusPaths.length,
      upstream_behaviors: tail.expansion.upstream.behaviors.length,
      downstream_behaviors: tail.expansion.downstream.behaviors.length,
      prompt_chars: tail.prompt.length,
      round_ms: args.roundMs,
    },
    `意图聚焦（${modeLabel}）：入选 ${args.selectedCount} 个技能、` +
      `${args.capabilities.behaviors.length} 个行为、${args.capabilities.functions.length} 个函数、` +
      `${args.capabilities.conceptQueries.length} 个取数行为（阶数 ${args.depth}：上游 +` +
      `${tail.expansion.upstream.behaviors.length}，下游 +${tail.expansion.downstream.behaviors.length}）`,
  );

  return {
    prompt: tail.prompt,
    toolTips: buildFocusToolTips(args.capabilities, tail.expansion.downstream.behaviors),
    planEligible: tail.planEligible,
  };
}
