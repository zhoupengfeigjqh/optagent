/**
 * 039：意图聚焦 LLM 模式的 runner 编排（从 `runner.ts` 拆出，保持单文件可维护）。
 *
 * 不检查 Laya `config` / `client`：配置块缺失时用缺省预算 30000ms、
 * rewrite 不触发（空关键词表）、记录 `model` 为请求模型名或 `'default'`。
 */
import { INTENT_FOCUS_DEFAULTS, type IntentFocusConfig } from '../../../config.js';
import { agentDir } from '../../dirs.js';
import type { IntentFocusMode } from '../../focus-mode.js';
import { buildFocusToolTips } from '../../next-actions.js';
import { loadSkillHeaders, type SkillHeader } from '../../skill-header.js';
import { buildSkillCandidates } from '../candidates.js';
import { clampDepth } from '../expansion.js';
import { buildOntologyIndexView } from '../ontology-index.js';
import { loadOntologyIndex } from '../ontology-loader.js';
import type { RecordTarget } from '../run-record.js';
import type { FocusOutcomeWriter } from '../run-outcomes.js';
import { buildLlmLayers, focusedConceptEntries, runFocusTail } from '../run-tail.js';
import type { IntentFocusInput, IntentFocusResult, IntentFocusRunnerDeps } from '../runner.types.js';
import { runRewriteStage, toRewriteRecordFields } from '../rewrite.js';
import { EMPTY_REASON, decideDisposition } from '../state.js';
import type { CapabilitySelection, OntologyIndex, SkillCandidate } from '../types.js';
import { selectOntologySkillCandidates } from './prompts.js';
import { runLlmFocus, type LlmFocusRunOutcome } from './run.js';

const EMPTY_RESULT: IntentFocusResult = {
  prompt: '',
  toolTips: [],
  planEligible: false,
};

export interface LlmModeContext {
  deps: IntentFocusRunnerDeps;
  outcomes: FocusOutcomeWriter;
  now: () => number;
}

/**
 * `intent_focus` 配置块缺失时 LLM 模式的兜底配置。
 *
 * 缺省整轮预算 30000ms；rewrite 关键词为空表 = 永不改写；不建 Laya client。
 */
export function llmFallbackConfig(): IntentFocusConfig {
  return {
    baseUrl: '',
    model: INTENT_FOCUS_DEFAULTS.model,
    apiKey: '',
    timeoutMs: INTENT_FOCUS_DEFAULTS.timeoutMs,
    skillThreshold: INTENT_FOCUS_DEFAULTS.skillThreshold,
    ontologyBehaviorThreshold: INTENT_FOCUS_DEFAULTS.ontologyBehaviorThreshold,
    ontologyFunctionThreshold: INTENT_FOCUS_DEFAULTS.ontologyFunctionThreshold,
    maxSkills: INTENT_FOCUS_DEFAULTS.maxSkills,
    maxCapabilities: INTENT_FOCUS_DEFAULTS.maxCapabilities,
    rewriteKeywords: [],
    rewriteTimeoutMs: Math.min(
      INTENT_FOCUS_DEFAULTS.rewriteTimeoutMs,
      INTENT_FOCUS_DEFAULTS.timeoutMs,
    ),
  };
}

export async function runLlmMode(
  ctx: LlmModeContext,
  input: IntentFocusInput,
  state: string,
  inputTruncated: boolean,
  startedAt: number,
  target: RecordTarget,
): Promise<IntentFocusResult> {
  const mode: IntentFocusMode = 'llm';
  const model = input.model?.model ?? 'default';
  const config = ctx.deps.config ?? llmFallbackConfig();
  const dir = agentDir(ctx.deps.root, input.userId, input.agentName);
  const depth = clampDepth(ctx.deps.getDepth?.(input.userId, input.agentName) ?? 0);

  try {
    return await runLlmModeInner(
      ctx,
      input,
      state,
      inputTruncated,
      dir,
      config,
      startedAt,
      target,
      depth,
      model,
      mode,
    );
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    await ctx.outcomes.fail(target, state, inputTruncated, {
      reason: 'unexpected_error',
      message,
      model,
      roundMs: ctx.now() - startedAt,
      intentFocusMode: mode,
    });
    return EMPTY_RESULT;
  }
}

async function runLlmModeInner(
  ctx: LlmModeContext,
  input: IntentFocusInput,
  state: string,
  inputTruncated: boolean,
  dir: string,
  config: IntentFocusConfig,
  startedAt: number,
  target: RecordTarget,
  depth: number,
  model: string,
  mode: IntentFocusMode,
): Promise<IntentFocusResult> {
  const { deps, outcomes, now } = ctx;
  const headers = loadSkillHeaders(dir);
  const index = loadOntologyIndex(dir);
  const warnings = [...headers.warnings, ...index.warnings];

  if (headers.skills.length === 0) {
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'ok', skillCount: 0, focusableCount: 0, selectedCount: 0 }),
      intentFocusMode: mode,
      model,
      roundMs: 0,
      warnings,
    });
    outcomes.log(target, 'done', EMPTY_REASON.noSkills, 0, 0, now() - startedAt, mode);
    return EMPTY_RESULT;
  }

  // LLM 模式候选技能 = 可聚焦本体技能（非本体技能完全排除，不占候选上限）
  const ontologyHeaders = headers.skills.filter(
    (header): header is SkillHeader =>
      header.metadata.ontologyId !== null && header.metadata.ontologyName !== null,
  );
  const skillResult = buildSkillCandidates(ontologyHeaders, index, config.maxSkills);
  const ontologyCandidates = selectOntologySkillCandidates(skillResult.candidates);

  if (ontologyCandidates.length === 0) {
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({
        kind: 'ok',
        skillCount: headers.skills.length,
        focusableCount: 0,
        selectedCount: 0,
      }),
      intentFocusMode: mode,
      model,
      roundMs: 0,
      batches: 0,
      truncated: skillResult.truncated,
      depth,
      skills: skillResult.excluded,
      warnings,
    });
    outcomes.log(target, 'done', EMPTY_REASON.noFocusableSkills, 0, 0, now() - startedAt, mode);
    return EMPTY_RESULT;
  }

  const rewrite = await runRewriteStage(
    {
      config,
      enabled: deps.isRewriteEnabled?.(input.userId, input.agentName) === true,
      ...(deps.rewriteLlm ? { rewriteLlm: deps.rewriteLlm } : {}),
      ...(deps.readHistory ? { readHistory: deps.readHistory } : {}),
      ...(deps.logger ? { logger: deps.logger } : {}),
      now,
    },
    {
      userId: input.userId,
      agentName: input.agentName,
      threadId: input.threadId,
      userInput: input.userInput,
      deadline: startedAt + config.timeoutMs,
      ...(input.model ? { model: input.model } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onUsage ? { onUsage: input.onUsage } : {}),
    },
  );
  const rewriteFields = toRewriteRecordFields(rewrite);
  const focusState = rewrite.state;

  const outcome = await callFocusLlm(ctx, target, input, config, ontologyCandidates, index, focusState);

  if (!outcome.focused || !outcome.selection) {
    const early = outcome.earlyExit ?? {
      kind: 'degraded' as const,
      reason: 'llm_skill_failed' as const,
      message: 'LLM 聚焦端口未装配',
    };
    const disposition =
      early.kind === 'empty'
        ? decideDisposition({ kind: 'empty', reason: early.reason })
        : decideDisposition({ kind: 'degraded', reason: early.reason });
    const earlyView = buildOntologyIndexView(outcome.selectedOntologies);
    const earlyConcepts = focusedConceptEntries(outcome.concepts, earlyView);
    await outcomes.write(target, state, inputTruncated, {
      ...disposition,
      intentFocusMode: mode,
      model,
      roundMs: now() - startedAt,
      candidateCount: ontologyCandidates.length,
      batches: 0,
      truncated: skillResult.truncated,
      depth,
      skills: outcome.skills,
      capabilities: {
        behaviors: outcome.behaviors,
        functions: outcome.functions,
        conceptQueries: outcome.conceptQueries,
      },
      concepts: earlyConcepts,
      warnings,
      rewrite: rewriteFields,
      error: early.kind === 'degraded' ? (early.message ?? early.reason) : null,
    });
    outcomes.log(target, 'done', early.reason, ontologyCandidates.length, 0, now() - startedAt, mode);
    return EMPTY_RESULT;
  }

  const selectionCaps: CapabilitySelection = {
    behaviors: outcome.selection.behaviors,
    functions: outcome.selection.functions,
    conceptQueries: outcome.selection.conceptQueries,
  };
  const layers = buildLlmLayers(
    selectionCaps,
    outcome.selection.skills,
    outcome.selection.selectedOntologies,
    outcome.selection.concepts,
  );
  const ontologyView = buildOntologyIndexView(outcome.selection.selectedOntologies);
  const directConcepts = focusedConceptEntries(outcome.selection.concepts, ontologyView);
  const tail = runFocusTail({
    layers,
    selection: selectionCaps,
    selectedOntologies: outcome.selection.selectedOntologies,
    ontologyView,
    depth,
  });
  const roundMs = now() - startedAt;
  const allWarnings = [...warnings, ...outcome.warnings, ...tail.warnings];

  await outcomes.write(target, state, inputTruncated, {
    ...decideDisposition({
      kind: 'ok',
      skillCount: headers.skills.length,
      focusableCount: ontologyCandidates.length,
      selectedCount: outcome.selectedSkillCandidates.length,
    }),
    intentFocusMode: mode,
    model,
    roundMs,
    candidateCount: ontologyCandidates.length,
    batches: 0,
    truncated: skillResult.truncated || tail.expansion.truncated,
    depth,
    skills: outcome.skills,
    capabilities: selectionCaps,
    concepts: [
      ...directConcepts,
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
    rewrite: rewriteFields,
    error: null,
    layers,
    // LLM 模式不触发澄清：记录不写 clarification 键
  });

  deps.logger?.info(
    {
      event: 'intent-focus.done',
      thread_id: input.threadId,
      agent_name: input.agentName,
      intent_focus_mode: mode,
      stage: 'prompt',
      reason: null,
      depth,
      skills_selected: outcome.selectedSkillCandidates.length,
      concepts: directConcepts.length + tail.expansion.upstream.concepts.length,
      behaviors: selectionCaps.behaviors.length,
      functions: selectionCaps.functions.length,
      concept_queries: selectionCaps.conceptQueries.length,
      focus_paths: tail.focusPaths.length,
      upstream_behaviors: tail.expansion.upstream.behaviors.length,
      downstream_behaviors: tail.expansion.downstream.behaviors.length,
      prompt_chars: tail.prompt.length,
      round_ms: roundMs,
    },
    `意图聚焦（LLM）：入选 ${outcome.selectedSkillCandidates.length} 个技能、` +
      `${selectionCaps.behaviors.length} 个行为、${selectionCaps.functions.length} 个函数、` +
      `${selectionCaps.conceptQueries.length} 个取数行为（阶数 ${depth}：上游 +` +
      `${tail.expansion.upstream.behaviors.length}，下游 +${tail.expansion.downstream.behaviors.length}）`,
  );

  return {
    prompt: tail.prompt,
    toolTips: buildFocusToolTips(selectionCaps, tail.expansion.downstream.behaviors),
    planEligible: tail.planEligible,
  };
}

async function callFocusLlm(
  ctx: LlmModeContext,
  target: RecordTarget,
  input: IntentFocusInput,
  config: IntentFocusConfig,
  candidates: readonly SkillCandidate[],
  index: OntologyIndex,
  query: string,
): Promise<LlmFocusRunOutcome> {
  const llm = ctx.deps.focusLlm;
  if (!llm) {
    ctx.outcomes.degraded(target, 'skill', 'llm_skill_failed', ['LLM 聚焦端口未装配'], 'llm');
    return {
      focused: false,
      earlyExit: {
        kind: 'degraded',
        reason: 'llm_skill_failed',
        message: 'LLM 聚焦端口未装配',
      },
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
  return runLlmFocus({
    query,
    candidates,
    index,
    llm,
    timeoutMs: config.timeoutMs,
    ...(input.model ? { model: input.model } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    now: ctx.now,
    ...(input.onUsage ? { onUsage: input.onUsage } : {}),
    logStep: (fields) => ctx.outcomes.llmStep(target, fields),
    logDegraded: (step, reason, detail) =>
      ctx.outcomes.degraded(
        target,
        step,
        reason,
        [detail.slice(0, 200)],
        'llm',
        reason !== 'llm_aborted',
      ),
  });
}
