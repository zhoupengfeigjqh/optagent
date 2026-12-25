import type { IntentFocusConfig } from '../../config.js';
import { agentDir } from '../dirs.js';
import type { IntentFocusMode } from '../focus-mode.js';
import { buildFocusToolTips } from '../next-actions.js';
import { loadSkillHeaders } from '../skill-header.js';
import { BatchDecider } from './batch-decider.js';
import {
  batchQuestions,
  buildCapabilityCandidates,
  buildCapabilityQuestions,
  buildSkillCandidates,
  buildSkillQuestions,
  selectedOntologyIds,
} from './candidates.js';
import { resolveConceptQueries } from './concept-queries.js';
import { clampDepth } from './expansion.js';
import { buildOntologyIndexView } from './ontology-index.js';
import { loadOntologyIndex } from './ontology-loader.js';
import { buildFocusLayers, mergeClarified } from './layers.js';
import { runLlmMode } from './llm-focus/runner-llm.js';
import { buildClarificationCandidates } from './clarification.js';
import { runClarificationStage } from './clarification-orchestrator.js';
import { FocusRecordWriter, type RecordTarget } from './run-record.js';
import { EMPTY_SELECTION, FocusOutcomeWriter } from './run-outcomes.js';
import { runFocusTail } from './run-tail.js';
import type {
  IntentFocusInput,
  IntentFocusPort,
  IntentFocusResult,
  IntentFocusRunnerDeps,
} from './runner.types.js';
import { runRewriteStage, toRewriteRecordFields } from './rewrite.js';
import { selectCapabilities, selectSkills } from './selection.js';
import { EMPTY_REASON, MAX_QUESTIONS_PER_BATCH, decideDisposition, prepareState } from './state.js';
import type {
  CapabilitySelection,
  SkillDecision,
} from './types.js';

export type {
  IntentFocusClient,
  IntentFocusInput,
  IntentFocusPort,
  IntentFocusResult,
  IntentFocusRunnerDeps,
  IntentFocusRunnerLogger,
} from './runner.types.js';

/** 统一空态：开关关闭 / 跳过 / 未配置 / 降级 / 无可用能力 */
const EMPTY_RESULT: IntentFocusResult = {
  prompt: '',
  toolTips: [],
  planEligible: false,
};

export class IntentFocusRunner implements IntentFocusPort {
  private readonly now: () => number;
  private readonly recorder: FocusRecordWriter;
  private readonly outcomes: FocusOutcomeWriter;

  constructor(private readonly deps: IntentFocusRunnerDeps) {
    this.now = deps.now ?? Date.now;
    this.recorder = new FocusRecordWriter({
      ...(deps.store ? { store: deps.store } : {}),
      ...(deps.logger ? { logger: deps.logger } : {}),
    });
    this.outcomes = new FocusOutcomeWriter({
      recorder: this.recorder,
      ...(deps.logger ? { logger: deps.logger } : {}),
    });
  }

  async judge(input: IntentFocusInput): Promise<IntentFocusResult> {
    // 开关关闭：零副作用（不读取、不判定、不落档，FR-060）
    if (!this.deps.isEnabled(input.userId, input.agentName)) return EMPTY_RESULT;

    const prepared = prepareState(input.userInput);
    const startedAt = this.now();
    const target = {
      userId: input.userId,
      agentName: input.agentName,
      threadId: input.threadId,
      messageId: input.messageId,
    };

    // 039：模式在跳过判定之前读取，保证跳过 / 未配置 / 早退记录都带真实模式
    const mode = this.deps.getMode?.(input.userId, input.agentName) ?? 'non_llm';

    if (input.skip) {
      await this.outcomes.write(target, prepared.state, prepared.truncated, {
        ...decideDisposition({ kind: 'skipped', reason: 'skip:preset_action' }),
        intentFocusMode: mode,
      });
      this.outcomes.log(
        target,
        'skipped',
        'skip:preset_action',
        0,
        0,
        this.now() - startedAt,
        mode,
      );
      return EMPTY_RESULT;
    }

    // 039：LLM 模式与 Laya 链路完全独立——不因缺少 Laya 配置 / client 判 unconfigured
    if (mode === 'llm') {
      return runLlmMode(
        { deps: this.deps, outcomes: this.outcomes, now: this.now },
        input,
        prepared.state,
        prepared.truncated,
        startedAt,
        target,
      );
    }

    const config = this.deps.config;
    const client = this.deps.client;
    if (!config || !client) {
      await this.outcomes.write(target, prepared.state, prepared.truncated, {
        ...decideDisposition({ kind: 'unconfigured', reason: 'no_config' }),
        intentFocusMode: mode,
      });
      this.deps.logger?.warn(
        {
          event: 'intent-focus.unconfigured',
          intent_focus_mode: mode,
          thread_id: input.threadId,
          agent_name: input.agentName,
          stage: 'config',
          reason: 'no_config',
        },
        '意图聚焦已开启但判定模型未配置，本轮按不聚焦处理',
      );
      return EMPTY_RESULT;
    }

    const dir = agentDir(this.deps.root, input.userId, input.agentName);
    const deadline = startedAt + config.timeoutMs;
    const decider = new BatchDecider({
      client,
      ...(this.deps.logger ? { logger: this.deps.logger } : {}),
      now: this.now,
    });
    const depth = clampDepth(this.deps.getDepth?.(input.userId, input.agentName) ?? 0);

    try {
      return await this.run(
        input,
        prepared.state,
        prepared.truncated,
        dir,
        config,
        decider,
        deadline,
        startedAt,
        depth,
        mode,
      );
    } catch (err) {
      // 兜底：目录不可读、YAML 结构异常等未预期错误一律降级（FR-054）
      const message = (err as Error)?.message ?? String(err);
      await this.outcomes.fail(target, prepared.state, prepared.truncated, {
        reason: 'unexpected_error',
        message,
        model: config.model,
        roundMs: this.now() - startedAt,
        intentFocusMode: mode,
      });
      return EMPTY_RESULT;
    }
  }

  private async run(
    input: IntentFocusInput,
    state: string,
    inputTruncated: boolean,
    dir: string,
    config: IntentFocusConfig,
    decider: BatchDecider,
    deadline: number,
    startedAt: number,
    depth: number,
    mode: IntentFocusMode,
  ): Promise<IntentFocusResult> {
    // 澄清挂起期间用户停留不计入聚焦预算：截止时间按停留时长顺延
    let focusDeadline = deadline;
    const target: RecordTarget = {
      userId: input.userId,
      agentName: input.agentName,
      threadId: input.threadId,
      messageId: input.messageId,
    };
    const headers = loadSkillHeaders(dir);
    const index = loadOntologyIndex(dir);
    const warnings = [...headers.warnings, ...index.warnings];
    const skillResult = buildSkillCandidates(headers.skills, index, config.maxSkills);

    if (headers.skills.length === 0) {
      await this.outcomes.write(target, state, inputTruncated, {
        ...decideDisposition({
          kind: 'ok',
          skillCount: 0,
          focusableCount: 0,
          selectedCount: 0,
        }),
        intentFocusMode: mode,
        model: config.model,
        roundMs: 0,
        warnings,
      });
      this.outcomes.log(target, 'done', EMPTY_REASON.noSkills, 0, 0, this.now() - startedAt, mode);
      return EMPTY_RESULT;
    }

    if (skillResult.candidates.length === 0) {
      await this.outcomes.write(target, state, inputTruncated, {
        ...decideDisposition({
          kind: 'ok',
          skillCount: headers.skills.length,
          focusableCount: 0,
          selectedCount: 0,
        }),
        intentFocusMode: mode,
        model: config.model,
        roundMs: 0,
        batches: 1,
        truncated: skillResult.truncated,
        skills: skillResult.excluded,
        warnings,
      });
      this.outcomes.log(
        target,
        'done',
        EMPTY_REASON.noFocusableSkills,
        0,
        0,
        this.now() - startedAt,
        mode,
      );
      return EMPTY_RESULT;
    }

    const rewrite = await runRewriteStage(
      {
        config,
        enabled: this.deps.isRewriteEnabled?.(input.userId, input.agentName) === true,
        ...(this.deps.rewriteLlm ? { rewriteLlm: this.deps.rewriteLlm } : {}),
        ...(this.deps.readHistory ? { readHistory: this.deps.readHistory } : {}),
        ...(this.deps.logger ? { logger: this.deps.logger } : {}),
        now: this.now,
      },
      {
        userId: input.userId,
        agentName: input.agentName,
        threadId: input.threadId,
        userInput: input.userInput,
        deadline,
        ...(input.model ? { model: input.model } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onUsage ? { onUsage: input.onUsage } : {}),
      },
    );
    const rewriteFields = toRewriteRecordFields(rewrite);
    /** 送入评分 / 发散的素材：改写成功即改写文本，否则与改造前逐字一致 */
    const focusState = rewrite.state;

    const skillBatches = batchQuestions(
      skillResult.candidates,
      buildSkillQuestions(skillResult.candidates),
      MAX_QUESTIONS_PER_BATCH,
    );
    const skillDecided = await decider.decideAll(focusState, skillBatches, focusDeadline, 'skill');

    if (Object.keys(skillDecided.scores).length === 0) {
      const reason = skillDecided.failureReason ?? 'all_batches_failed';
      await this.outcomes.write(target, state, inputTruncated, {
        ...decideDisposition({ kind: 'failed', reason }),
        intentFocusMode: mode,
        model: config.model,
        roundMs: this.now() - startedAt,
        candidateCount: skillResult.candidates.length,
        batches: skillBatches.length,
        truncated: skillResult.truncated,
        skills: skillResult.excluded,
        warnings,
        rewrite: rewriteFields,
        // 走到这里必然是全批失败，失败清单不可能为空
        error: skillDecided.failures.join('; '),
      });
      this.outcomes.degraded(target, 'skill', reason, skillDecided.failures, mode);
      return EMPTY_RESULT;
    }

    const skillDecisions = selectSkills(skillResult.candidates, skillDecided.scores, config.skillThreshold);
    const allSkillDecisions: SkillDecision[] = [...skillResult.excluded, ...skillDecisions];
    const selectedNames = new Set(
      skillDecisions.filter((decision) => decision.selected).map((decision) => decision.header.name),
    );
    const selectedCandidates = skillResult.candidates.filter((candidate) =>
      selectedNames.has(candidate.header.name),
    );

    if (selectedCandidates.length === 0) {
      await this.outcomes.write(target, state, inputTruncated, {
        ...decideDisposition({
          kind: 'ok',
          skillCount: headers.skills.length,
          focusableCount: skillResult.candidates.length,
          selectedCount: 0,
        }),
        intentFocusMode: mode,
        model: config.model,
        roundMs: this.now() - startedAt,
        candidateCount: skillResult.candidates.length,
        batches: skillBatches.length,
        truncated: skillResult.truncated,
        skills: allSkillDecisions,
        warnings,
        rewrite: rewriteFields,
        error: skillDecided.failures.join('; ') || null,
      });
      this.outcomes.log(
        target,
        'done',
        EMPTY_REASON.belowThreshold,
        skillResult.candidates.length,
        skillBatches.length,
        this.now() - startedAt,
        mode,
      );
      return EMPTY_RESULT;
    }

    const capabilityResult = buildCapabilityCandidates(
      selectedCandidates,
      index,
      config.maxCapabilities,
    );
    const capabilityBatches = batchQuestions(
      capabilityResult.candidates,
      buildCapabilityQuestions(capabilityResult.candidates),
      MAX_QUESTIONS_PER_BATCH,
    );

    const selectedIds = selectedOntologyIds(selectedCandidates);
    const selectedOntologies = index.all.filter((ontology) => selectedIds.has(ontology.ontologyId));

    let capabilitySelection: CapabilitySelection = EMPTY_SELECTION;
    let capabilityFailures: string[] = [];
    let capabilityScores: Record<string, number> = {};
    if (capabilityBatches.length > 0) {
      const capabilityDecided = await decider.decideAll(
        focusState,
        capabilityBatches,
        focusDeadline,
        'capability',
      );
      // 能力全批失败：技能已经选出来了，但本轮不给提示（FR-043：全部失败即降级）
      if (Object.keys(capabilityDecided.scores).length === 0) {
        const reason = capabilityDecided.failureReason ?? 'all_batches_failed';
        await this.outcomes.write(target, state, inputTruncated, {
          ...decideDisposition({ kind: 'failed', reason }),
          intentFocusMode: mode,
          model: config.model,
          roundMs: this.now() - startedAt,
          candidateCount: skillResult.candidates.length + capabilityResult.candidates.length,
          batches: skillBatches.length + capabilityBatches.length,
          truncated: skillResult.truncated || capabilityResult.truncated,
          skills: allSkillDecisions,
          warnings,
          rewrite: rewriteFields,
          error: capabilityDecided.failures.join('; '),
        });
        this.outcomes.degraded(target, 'capability', reason, capabilityDecided.failures, mode);
        return EMPTY_RESULT;
      }
      const picked = selectCapabilities(capabilityResult.candidates, capabilityDecided.scores, {
        behavior: config.ontologyBehaviorThreshold,
        function: config.ontologyFunctionThreshold,
      });
      capabilitySelection = {
        ...picked,
        conceptQueries: resolveConceptQueries(picked.functions, selectedOntologies, picked.behaviors),
      };
      capabilityFailures = capabilityDecided.failures;
      capabilityScores = capabilityDecided.scores;
    }

    let layers = buildFocusLayers({
      skills: skillDecisions.filter((decision) => decision.selected),
      behaviors: capabilitySelection.behaviors,
      functions: capabilitySelection.functions,
      conceptQueries: capabilitySelection.conceptQueries,
      ontologies: selectedOntologies,
    });

    const ontologyView = buildOntologyIndexView(selectedOntologies);

    // 澄清阶段（2026-12-01）：领域命中本体但行为与函数同时未命中 → 挂起问一次。
    // 用户停留时长不计入聚焦预算：截止时间顺延相同的毫秒数。
    const clarificationCandidates = buildClarificationCandidates(
      capabilityResult.candidates,
      capabilityScores,
      ontologyView,
    );
    const clarification = await runClarificationStage(
      { layers, candidates: clarificationCandidates },
      { ...(this.deps.gate ? { gate: this.deps.gate } : {}), now: this.now },
    );
    focusDeadline += clarification.pausedMs;
    // 顺延后仍超预算：说明处理本身耗时过长（与用户停留无关），记一条降级
    if (this.now() > focusDeadline) {
      this.outcomes.degraded(target, 'run', 'focus_budget_exhausted', [], mode);
    }
    this.outcomes.clarificationRound(target, {
      triggered: clarification.triggered,
      outcome: clarification.outcome,
      candidate_count: clarification.candidates.length,
      wait_ms: clarification.waitMs,
    });
    if (clarification.selectedIds.length > 0) {
      const merged = mergeClarified(
        layers,
        clarification.selectedIds,
        clarificationCandidates,
        ontologyView,
        selectedOntologies,
      );
      layers = {
        domains: layers.domains,
        objects: [...layers.objects, ...merged.objects],
        capabilities: [...layers.capabilities, ...merged.capabilities],
      };
    }
    const tail = runFocusTail({
      layers,
      selection: capabilitySelection,
      selectedOntologies,
      ontologyView,
      depth,
    });
    const { directConcepts, expansion, focusPaths } = tail;
    const roundMs = this.now() - startedAt;
    const allWarnings = [...warnings, ...tail.warnings];

    await this.outcomes.write(target, state, inputTruncated, {
      ...decideDisposition({
        kind: 'ok',
        skillCount: headers.skills.length,
        focusableCount: skillResult.candidates.length,
        selectedCount: selectedCandidates.length,
      }),
      intentFocusMode: mode,
      model: config.model,
      roundMs,
      candidateCount: skillResult.candidates.length + capabilityResult.candidates.length,
      batches: skillBatches.length + capabilityBatches.length,
      truncated: skillResult.truncated || capabilityResult.truncated || expansion.truncated,
      depth,
      skills: allSkillDecisions,
      capabilities: capabilitySelection,
      concepts: [
        ...directConcepts,
        ...expansion.upstream.concepts.map((concept) => ({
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
      upstreamBehaviors: expansion.upstream.behaviors,
      downstreamBehaviors: expansion.downstream.behaviors,
      prompt: tail.prompt,
      promptTruncated: tail.promptTruncated,
      warnings: allWarnings,
      rewrite: rewriteFields,
      error: [...skillDecided.failures, ...capabilityFailures].join('; ') || null,
      layers,
      ...(clarification.triggered
        ? {
            clarification: {
              triggered: true,
              outcome: clarification.outcome,
              candidates: clarification.recordCandidates,
              selected: clarification.selectedIds,
              waitMs: clarification.waitMs,
            },
          }
        : {}),
    });

    this.deps.logger?.info(
      {
        event: 'intent-focus.done',
        thread_id: input.threadId,
        agent_name: input.agentName,
        intent_focus_mode: mode,
        stage: 'prompt',
        reason: null,
        depth,
        skills_selected: selectedCandidates.length,
        concepts: directConcepts.length + expansion.upstream.concepts.length,
        behaviors: capabilitySelection.behaviors.length,
        functions: capabilitySelection.functions.length,
        concept_queries: capabilitySelection.conceptQueries.length,
        focus_paths: focusPaths.length,
        upstream_behaviors: expansion.upstream.behaviors.length,
        downstream_behaviors: expansion.downstream.behaviors.length,
        prompt_chars: tail.prompt.length,
        round_ms: roundMs,
      },
      `意图聚焦：入选 ${selectedCandidates.length} 个技能、${capabilitySelection.behaviors.length} 个行为、` +
        `${capabilitySelection.functions.length} 个函数、${capabilitySelection.conceptQueries.length} 个取数行为` +
        `（阶数 ${depth}：上游 +${expansion.upstream.behaviors.length}，下游 +${expansion.downstream.behaviors.length}）`,
    );

    return {
      prompt: tail.prompt,
      toolTips: buildFocusToolTips(capabilitySelection, expansion.downstream.behaviors),
      planEligible: tail.planEligible,
    };
  }

}