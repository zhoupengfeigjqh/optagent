/**
 * 一轮聚焦的结束态出口：落档字段组装 + 结果 / 降级日志。
 *
 * runner 只负责"怎么判定"，这里负责"怎么把结论写成一条记录并留下日志"。
 */
import { decideDisposition, type IntentFocusDisposition } from './state.js';
import type { IntentFocusMode } from '../focus-mode.js';
import type { ClarificationRecordInput } from './record.js';
import type {
  ClarificationLogEvent,
  ClarificationLogOutcome,
} from './clarification-logging.js';
import {
  CLARIFICATION_LOG_EVENTS,
  CLARIFICATION_LOG_REQUESTED,
} from './clarification-logging.js';
import type { ClarificationOutcome } from '../interaction-gate.js';

/** 闸门结局 → 日志结局（异常降级无结局，按失败处理） */
function toClarificationLogOutcome(outcome: ClarificationOutcome | null): ClarificationLogOutcome {
  if (outcome === null) return 'failed';
  if (outcome.kind === 'submit') return 'selected';
  if (outcome.kind === 'expired') return 'expired';
  return outcome.reason === 'aborted' ? 'aborted' : 'skipped';
}
import type { ConceptEntry } from './record.js';
import type { FocusRecordWriter, RecordFields, RecordTarget } from './run-record.js';
import type { RewriteFocusRecord } from './store.js';
import type { CapabilitySelection, ExpandedBehavior, FocusLayers, SkillDecision } from './types.js';

export const EMPTY_SELECTION: CapabilitySelection = {
  behaviors: [],
  functions: [],
  conceptQueries: [],
};

/** 一条结束态的载荷；缺省字段由 `toRecordFields` 补齐 */
export interface FocusOutcome {
  disposition: IntentFocusDisposition;
  reason?: string | null;
  /** 039：本轮真实意图聚焦模式（缺省 non_llm） */
  intentFocusMode?: IntentFocusMode;
  model?: string | null;
  roundMs?: number | null;
  candidateCount?: number;
  batches?: number;
  truncated?: boolean;
  skills?: readonly SkillDecision[];
  capabilities?: CapabilitySelection;
  concepts?: readonly ConceptEntry[];
  upstreamBehaviors?: readonly ExpandedBehavior[];
  downstreamBehaviors?: readonly ExpandedBehavior[];
  prompt?: string;
  promptTruncated?: boolean;
  warnings?: readonly string[];
  error?: string | null;
  rewrite?: Partial<RewriteFocusRecord>;
  depth?: number;
  /** 031：三层快照（可选） */
  layers?: FocusLayers;
  /** 031：澄清留痕（可选） */
  clarification?: ClarificationRecordInput;
}

export interface FocusOutcomeLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface FocusOutcomeDeps {
  recorder: FocusRecordWriter;
  logger?: FocusOutcomeLogger;
}

export class FocusOutcomeWriter {
  constructor(private readonly deps: FocusOutcomeDeps) {}

  async write(
    target: RecordTarget,
    state: string,
    inputTruncated: boolean,
    outcome: FocusOutcome,
  ): Promise<void> {
    await this.deps.recorder.write(target, state, inputTruncated, toRecordFields(outcome));
  }

  /** 异常降级：落档 + 告警（失败 MUST NOT 静默吞掉） */
  async fail(
    target: RecordTarget,
    state: string,
    inputTruncated: boolean,
    options: {
      reason: string;
      message: string;
      model: string | null;
      roundMs: number;
      intentFocusMode?: IntentFocusMode;
    },
  ): Promise<void> {
    await this.write(target, state, inputTruncated, {
      ...decideDisposition({ kind: 'failed', reason: options.reason }),
      ...(options.intentFocusMode ? { intentFocusMode: options.intentFocusMode } : {}),
      model: options.model,
      roundMs: options.roundMs,
      error: options.message,
    });
    this.deps.logger?.warn(
      {
        event: 'intent-focus.degraded',
        alert: true,
        stage: 'run',
        reason: options.reason,
        intent_focus_mode: options.intentFocusMode ?? 'non_llm',
        thread_id: target.threadId,
        agent_name: target.agentName,
        detail: options.message,
      },
      `意图聚焦异常，本轮按不聚焦处理：${options.message}`,
    );
  }

  log(
    target: RecordTarget,
    stage: string,
    reason: string | null,
    candidates: number,
    batches: number,
    roundMs: number,
    intentFocusMode: IntentFocusMode = 'non_llm',
  ): void {
    this.deps.logger?.info(
      {
        event: 'intent-focus.done',
        thread_id: target.threadId,
        agent_name: target.agentName,
        intent_focus_mode: intentFocusMode,
        stage,
        reason,
        candidates,
        batches,
        round_ms: roundMs,
      },
      reason === null ? '意图聚焦完成' : `意图聚焦：${reason}`,
    );
  }

  /**
   * 039：LLM 模式单步日志（step1 / step2）。
   *
   * 不含用户输入原文、提示词、模型原始响应；`status` 取值 done/empty/failed。
   */
  llmStep(
    target: RecordTarget,
    fields: {
      step: 'skill' | 'concept';
      status: 'done' | 'empty' | 'failed';
      duration_ms: number;
      candidate_count: number;
      selected_count: number;
    },
  ): void {
    const payload = {
      event: 'intent-focus.llm.step',
      thread_id: target.threadId,
      agent_name: target.agentName,
      message_id: target.messageId,
      intent_focus_mode: 'llm' as const,
      ...fields,
    };
    const msg = `意图聚焦 LLM 步骤（${fields.step}）：${fields.status}`;
    if (fields.status === 'failed') {
      this.deps.logger?.warn({ ...payload, alert: false }, msg);
      return;
    }
    this.deps.logger?.info(payload, msg);
  }

  /**
   * 澄清事件日志（2026-12-01）：发起 + 结局两条。
   *
   * 失败走 warn 且带 alert：澄清失败意味着本轮少了一层聚焦，不能静默。
   */
  clarificationRound(
    target: RecordTarget,
    result: {
      triggered: boolean;
      outcome: ClarificationOutcome | null;
      candidate_count: number;
      wait_ms: number;
    },
  ): void {
    if (!result.triggered) return;
    const outcome = toClarificationLogOutcome(result.outcome);
    const fields = {
      outcome,
      candidate_count: result.candidate_count,
      wait_ms: result.wait_ms,
    };
    this.clarification(target, CLARIFICATION_LOG_REQUESTED, fields);
    this.clarification(target, CLARIFICATION_LOG_EVENTS[outcome], fields);
  }

  private clarification(
    target: RecordTarget,
    event: ClarificationLogEvent,
    fields: {
      outcome: ClarificationLogOutcome;
      candidate_count: number;
      wait_ms: number;
    },
  ): void {
    const payload = {
      event,
      req_id: target.messageId ?? target.threadId,
      thread_id: target.threadId,
      agent_name: target.agentName,
      outcome: fields.outcome,
      candidate_count: fields.candidate_count,
      wait_ms: fields.wait_ms,
    };
    if (fields.outcome === 'failed') {
      this.deps.logger?.warn({ ...payload, alert: true }, '意图聚焦澄清失败');
      return;
    }
    this.deps.logger?.info(payload, '意图聚焦澄清');
  }

  degraded(
    target: RecordTarget,
    stage: string,
    reason: string,
    failures: readonly string[],
    intentFocusMode: IntentFocusMode = 'non_llm',
    alert = true,
  ): void {
    const payload = {
      event: 'intent-focus.degraded',
      alert,
      stage,
      reason,
      intent_focus_mode: intentFocusMode,
      thread_id: target.threadId,
      agent_name: target.agentName,
      failed: failures.length,
      detail: failures.join('; '),
    };
    this.deps.logger?.warn(payload, `意图聚焦（${stage}）失败，本轮按不聚焦处理`);
  }
}

function toRecordFields(outcome: FocusOutcome): RecordFields {
  return {
    disposition: outcome.disposition,
    reason: outcome.reason ?? null,
    ...(outcome.intentFocusMode ? { intentFocusMode: outcome.intentFocusMode } : {}),
    model: outcome.model ?? null,
    roundMs: outcome.roundMs ?? null,
    candidateCount: outcome.candidateCount ?? 0,
    batches: outcome.batches ?? 0,
    truncated: outcome.truncated ?? false,
    ...(outcome.depth === undefined ? {} : { depth: outcome.depth }),
    skills: outcome.skills ?? [],
    capabilities: outcome.capabilities ?? EMPTY_SELECTION,
    concepts: outcome.concepts ?? [],
    upstreamBehaviors: outcome.upstreamBehaviors ?? [],
    downstreamBehaviors: outcome.downstreamBehaviors ?? [],
    prompt: outcome.prompt ?? '',
    promptTruncated: outcome.promptTruncated ?? false,
    warnings: outcome.warnings ?? [],
    error: outcome.error ?? null,
    ...(outcome.rewrite ? { rewrite: outcome.rewrite } : {}),
    ...(outcome.layers ? { layers: outcome.layers } : {}),
    ...(outcome.clarification ? { clarification: outcome.clarification } : {}),
  };
}
