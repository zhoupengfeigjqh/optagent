/**
 * 042：非 LLM（Laya）模式的意图聚焦编排。
 *
 * 与 LLM 模式完全一致的判定骨架（技能 → 概念 → step3 确定性提取 → 仅概念分支 → 共用尾部），
 * 只是把 step1 / step2 的语义选择换成 Laya 逐候选 `noul` 判分 + 阈值 + top-K 截断；
 * 无分数契约、澄清、仅概念提示均与 LLM 模式对齐（行为/函数 `score` 恒为 `null`）。
 */
import type { IntentFocusConfig } from '../../config.js';
import type { IntentFocusMode } from '../focus-mode.js';
import { BatchDecider, type DecideClient } from './batch-decider.js';
import { extractCapabilitiesFromConcepts } from './capability-extract.js';
import {
  batchQuestions,
  buildConceptCandidates,
  buildConceptQuestions,
  buildSkillQuestions,
  selectedOntologyIds,
} from './candidates.js';
import { FOCUS_MAX_SELECTED_CONCEPTS, FOCUS_MAX_SELECTED_SKILLS } from './focus-limits.js';
import { buildOntologyIndexView } from './ontology-index.js';
import {
  buildLlmLayers,
  finishConceptOnlyFocus,
  finishFocusedFocus,
  focusedConceptEntries,
} from './run-tail.js';
import { EMPTY_SELECTION, type FocusOutcomeWriter } from './run-outcomes.js';
import type { RecordTarget } from './run-record.js';
import {
  EMPTY_RESULT,
  focusDirAndDepth,
  prepareFocusSetup,
  runFocusRewrite,
} from './run-shared.js';
import type { IntentFocusInput, IntentFocusResult, IntentFocusRunnerDeps } from './runner.types.js';
import { selectConcepts, selectSkills } from './selection.js';
import { EMPTY_REASON, MAX_QUESTIONS_PER_BATCH, decideDisposition } from './state.js';
import type { CapabilitySelection, SkillDecision } from './types.js';

export interface NonLlmModeContext {
  deps: IntentFocusRunnerDeps;
  outcomes: FocusOutcomeWriter;
  now: () => number;
}

export async function runNonLlmMode(
  ctx: NonLlmModeContext,
  input: IntentFocusInput,
  state: string,
  inputTruncated: boolean,
  startedAt: number,
  target: RecordTarget,
  config: IntentFocusConfig,
  client: DecideClient,
): Promise<IntentFocusResult> {
  const mode: IntentFocusMode = 'non_llm';
  const { dir, depth } = focusDirAndDepth(ctx.deps, input);
  const decider = new BatchDecider({
    client,
    ...(ctx.deps.logger ? { logger: ctx.deps.logger } : {}),
    now: ctx.now,
  });
  const deadline = startedAt + config.timeoutMs;

  try {
    return await runNonLlmInner(ctx, {
      input,
      state,
      inputTruncated,
      dir,
      config,
      decider,
      deadline,
      startedAt,
      depth,
      mode,
      target,
    });
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    await ctx.outcomes.fail(target, state, inputTruncated, {
      reason: 'unexpected_error',
      message,
      model: config.model,
      roundMs: ctx.now() - startedAt,
      intentFocusMode: mode,
    });
    return EMPTY_RESULT;
  }
}

interface InnerInput {
  input: IntentFocusInput;
  state: string;
  inputTruncated: boolean;
  dir: string;
  config: IntentFocusConfig;
  decider: BatchDecider;
  deadline: number;
  startedAt: number;
  depth: number;
  mode: IntentFocusMode;
  target: RecordTarget;
}

async function runNonLlmInner(
  ctx: NonLlmModeContext,
  args: InnerInput,
): Promise<IntentFocusResult> {
  const { deps, outcomes, now } = ctx;
  const {
    input,
    state,
    inputTruncated,
    dir,
    config,
    decider,
    deadline,
    startedAt,
    depth,
    mode,
    target,
  } = args;

  const setup = prepareFocusSetup(dir, config.maxSkills);
  const { headers, index, warnings, skillResult, candidates } = setup;

  if (headers.skills.length === 0) {
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'ok', skillCount: 0, focusableCount: 0, selectedCount: 0 }),
      intentFocusMode: mode,
      model: config.model,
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
      model: config.model,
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

  const rewrite = await runFocusRewrite({ deps, input, config, deadline, now });
  const rewriteFields = rewrite.rewriteFields;
  const focusState = rewrite.focusState;

  const skillBatches = batchQuestions(
    candidates,
    buildSkillQuestions(candidates),
    MAX_QUESTIONS_PER_BATCH,
  );
  const skillDecided = await decider.decideAll(focusState, skillBatches, deadline, 'skill');
  if (Object.keys(skillDecided.scores).length === 0) {
    const reason = skillDecided.failureReason ?? 'all_batches_failed';
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'failed', reason }),
      intentFocusMode: mode,
      model: config.model,
      roundMs: now() - startedAt,
      candidateCount: candidates.length,
      batches: skillBatches.length,
      truncated: skillResult.truncated,
      depth,
      skills: skillResult.excluded,
      warnings,
      rewrite: rewriteFields,
      error: skillDecided.failures.join('; '),
    });
    outcomes.degraded(target, 'skill', reason, skillDecided.failures, mode);
    return EMPTY_RESULT;
  }

  const skillDecisions = selectSkills(
    candidates,
    skillDecided.scores,
    config.skillThreshold,
    FOCUS_MAX_SELECTED_SKILLS,
  );
  const allSkillDecisions: SkillDecision[] = [...skillResult.excluded, ...skillDecisions];
  const selectedNames = new Set(
    skillDecisions.filter((decision) => decision.selected).map((decision) => decision.header.name),
  );
  const selectedCandidates = candidates.filter((candidate) =>
    selectedNames.has(candidate.header.name),
  );

  if (selectedCandidates.length === 0) {
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({
        kind: 'ok',
        skillCount: headers.skills.length,
        focusableCount: candidates.length,
        selectedCount: 0,
      }),
      intentFocusMode: mode,
      model: config.model,
      roundMs: now() - startedAt,
      candidateCount: candidates.length,
      batches: skillBatches.length,
      truncated: skillResult.truncated,
      depth,
      skills: allSkillDecisions,
      warnings,
      rewrite: rewriteFields,
      error: skillDecided.failures.join('; ') || null,
    });
    outcomes.log(
      target,
      'done',
      EMPTY_REASON.belowThreshold,
      candidates.length,
      skillBatches.length,
      now() - startedAt,
      mode,
    );
    return EMPTY_RESULT;
  }

  const selectedIds = selectedOntologyIds(selectedCandidates);
  const selectedOntologies = index.all.filter((ontology) => selectedIds.has(ontology.ontologyId));
  const conceptResult = buildConceptCandidates(selectedCandidates, index, config.maxCapabilities);
  const totalCandidates = candidates.length + conceptResult.candidates.length;

  if (conceptResult.candidates.length === 0) {
    const roundMs = now() - startedAt;
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'empty', reason: EMPTY_REASON.noConceptCandidates }),
      intentFocusMode: mode,
      model: config.model,
      roundMs,
      candidateCount: totalCandidates,
      batches: skillBatches.length,
      truncated: skillResult.truncated,
      depth,
      skills: allSkillDecisions,
      capabilities: EMPTY_SELECTION,
      concepts: [],
      warnings,
      rewrite: rewriteFields,
      error: skillDecided.failures.join('; ') || null,
    });
    outcomes.log(
      target,
      'done',
      EMPTY_REASON.noConceptCandidates,
      totalCandidates,
      skillBatches.length,
      roundMs,
      mode,
    );
    return EMPTY_RESULT;
  }

  const conceptBatches = batchQuestions(
    conceptResult.candidates,
    buildConceptQuestions(conceptResult.candidates),
    MAX_QUESTIONS_PER_BATCH,
  );
  const conceptDecided = await decider.decideAll(focusState, conceptBatches, deadline, 'concept');
  const totalBatches = skillBatches.length + conceptBatches.length;
  const combinedFailures = [...skillDecided.failures, ...conceptDecided.failures];

  if (Object.keys(conceptDecided.scores).length === 0) {
    const reason = conceptDecided.failureReason ?? 'all_batches_failed';
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'failed', reason }),
      intentFocusMode: mode,
      model: config.model,
      roundMs: now() - startedAt,
      candidateCount: totalCandidates,
      batches: totalBatches,
      truncated: skillResult.truncated || conceptResult.truncated,
      depth,
      skills: allSkillDecisions,
      capabilities: EMPTY_SELECTION,
      concepts: [],
      warnings,
      rewrite: rewriteFields,
      error: conceptDecided.failures.join('; '),
    });
    outcomes.degraded(target, 'concept', reason, conceptDecided.failures, mode);
    return EMPTY_RESULT;
  }

  const selectedConcepts = selectConcepts(
    conceptResult.candidates,
    conceptDecided.scores,
    config.ontologyConceptThreshold,
    FOCUS_MAX_SELECTED_CONCEPTS,
  );
  if (selectedConcepts.length === 0) {
    const roundMs = now() - startedAt;
    await outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'empty', reason: EMPTY_REASON.belowThreshold }),
      intentFocusMode: mode,
      model: config.model,
      roundMs,
      candidateCount: totalCandidates,
      batches: totalBatches,
      truncated: skillResult.truncated || conceptResult.truncated,
      depth,
      skills: allSkillDecisions,
      capabilities: EMPTY_SELECTION,
      concepts: [],
      warnings,
      rewrite: rewriteFields,
      error: combinedFailures.join('; ') || null,
    });
    outcomes.log(
      target,
      'done',
      EMPTY_REASON.belowThreshold,
      totalCandidates,
      totalBatches,
      roundMs,
      mode,
    );
    return EMPTY_RESULT;
  }

  const extraction = extractCapabilitiesFromConcepts(selectedConcepts, selectedOntologies);
  const conceptOnly = extraction.behaviors.length === 0 && extraction.functions.length === 0;
  const selectionCaps: CapabilitySelection = {
    behaviors: extraction.behaviors,
    functions: extraction.functions,
    conceptQueries: extraction.conceptQueries,
  };
  const layers = buildLlmLayers(
    selectionCaps,
    allSkillDecisions,
    selectedOntologies,
    selectedConcepts,
  );
  const ontologyView = buildOntologyIndexView(selectedOntologies);
  const scoreByKey = new Map(
    selectedConcepts.map(
      (concept) => [`${concept.ontologyId}\u0000${concept.name}`, concept.score] as const,
    ),
  );
  const directConcepts = focusedConceptEntries(selectedConcepts, ontologyView, scoreByKey);
  const roundMs = now() - startedAt;
  const errorText = combinedFailures.join('; ') || null;
  const truncated = skillResult.truncated || conceptResult.truncated;

  if (conceptOnly) {
    return finishConceptOnlyFocus(ctx, {
      input,
      state,
      inputTruncated,
      target,
      depth,
      mode,
      model: config.model,
      roundMs,
      skillCount: headers.skills.length,
      focusableCount: candidates.length,
      selectedCount: selectedCandidates.length,
      candidateCount: totalCandidates,
      batches: totalBatches,
      truncated,
      skills: allSkillDecisions,
      capabilities: EMPTY_SELECTION,
      concepts: directConcepts,
      focusedConcepts: selectedConcepts,
      selectedOntologies,
      layers,
      warnings,
      rewrite: rewriteFields,
      error: errorText,
    });
  }

  return finishFocusedFocus(ctx, {
    input,
    state,
    inputTruncated,
    target,
    depth,
    mode,
    model: config.model,
    roundMs,
    skillCount: headers.skills.length,
    focusableCount: candidates.length,
    selectedCount: selectedCandidates.length,
    candidateCount: totalCandidates,
    batches: totalBatches,
    truncated,
    skills: allSkillDecisions,
    capabilities: selectionCaps,
    layers,
    selectedOntologies,
    ontologyView,
    directConcepts,
    warnings,
    rewrite: rewriteFields,
    error: errorText,
  });
}
