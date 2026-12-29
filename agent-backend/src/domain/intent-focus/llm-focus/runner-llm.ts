/**
 * 039：意图聚焦 LLM 模式的 runner 编排（从 `runner.ts` 拆出，保持单文件可维护）。
 *
 * 不检查 Laya `config` / `client`：配置块缺失时用缺省预算 30000ms、
 * rewrite 不触发（空关键词表）、记录 `model` 为请求模型名或 `'default'`。
 */
import { INTENT_FOCUS_DEFAULTS, type IntentFocusConfig } from '../../../config.js';
import type { IntentFocusMode } from '../../focus-mode.js';
import { buildOntologyIndexView } from '../ontology-index.js';
import type { FocusOutcomeWriter } from '../run-outcomes.js';
import type { RecordTarget } from '../run-record.js';
import {
  buildLlmLayers,
  finishConceptOnlyFocus,
  finishFocusedFocus,
  focusedConceptEntries,
} from '../run-tail.js';
import {
  EMPTY_RESULT,
  focusDirAndDepth,
  prepareFocusSetup,
  runFocusRewrite,
} from '../run-shared.js';
import type {
  IntentFocusInput,
  IntentFocusResult,
  IntentFocusRunnerDeps,
} from '../runner.types.js';
import { EMPTY_REASON, decideDisposition } from '../state.js';
import type { CapabilitySelection, OntologyIndex, SkillCandidate } from '../types.js';
import { runLlmFocus, type LlmFocusRunOutcome } from './run.js';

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
    ontologyConceptThreshold: INTENT_FOCUS_DEFAULTS.ontologyConceptThreshold,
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
  const { dir, depth } = focusDirAndDepth(ctx.deps, input);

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
  const setup = prepareFocusSetup(dir, config.maxSkills);
  const { headers, index, warnings, skillResult, candidates } = setup;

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

  if (candidates.length === 0) {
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

  const rewrite = await runFocusRewrite({
    deps,
    input,
    config,
    deadline: startedAt + config.timeoutMs,
    now,
  });
  const rewriteFields = rewrite.rewriteFields;
  const focusState = rewrite.focusState;

  const outcome = await callFocusLlm(ctx, target, input, config, candidates, index, focusState);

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
      candidateCount: candidates.length,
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
    outcomes.log(target, 'done', early.reason, candidates.length, 0, now() - startedAt, mode);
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
  const roundMs = now() - startedAt;
  const allWarnings = [...warnings, ...outcome.warnings];

  if (outcome.selection.conceptOnly) {
    return finishConceptOnlyFocus(ctx, {
      input,
      state,
      inputTruncated,
      target,
      depth,
      mode,
      model,
      roundMs,
      skillCount: headers.skills.length,
      focusableCount: candidates.length,
      selectedCount: outcome.selectedSkillCandidates.length,
      candidateCount: candidates.length,
      batches: 0,
      truncated: skillResult.truncated,
      skills: outcome.selection.skills,
      capabilities: selectionCaps,
      concepts: directConcepts,
      focusedConcepts: outcome.selection.concepts,
      selectedOntologies: outcome.selection.selectedOntologies,
      layers,
      warnings: allWarnings,
      rewrite: rewriteFields,
      error: null,
    });
  }

  return finishFocusedFocus(ctx, {
    input,
    state,
    inputTruncated,
    target,
    depth,
    mode,
    model,
    roundMs,
    skillCount: headers.skills.length,
    focusableCount: candidates.length,
    selectedCount: outcome.selectedSkillCandidates.length,
    candidateCount: candidates.length,
    batches: 0,
    truncated: skillResult.truncated,
    skills: outcome.skills,
    capabilities: selectionCaps,
    layers,
    selectedOntologies: outcome.selection.selectedOntologies,
    ontologyView,
    directConcepts,
    warnings: allWarnings,
    rewrite: rewriteFields,
    error: null,
  });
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
