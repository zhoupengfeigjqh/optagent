import type { IntentFocusConfig } from '../../config.js';
import type { ModelSelection, UsageInfo } from '../../types.js';
import type { RewriteFocusRecord } from './store.js';
import {
  REWRITE_SYSTEM_PROMPT,
  buildRewriteMessages,
  normalizeRewrite,
  pickRecentTurns,
  type RewriteHistoryMessage,
} from './rewrite-prompt.js';
import { matchRewriteKeyword } from './rewrite-rule.js';
import { prepareState } from './state.js';

/**
 * 阶段推进所需的最小剩余预算（毫秒）。
 *
 * 低于它就**不发起**改写：一次改写要经过模型首字 + 生成，300ms 连排队都不够，
 * 发出去只会变成"用户多等 300ms 然后还是原文"——不如立刻回退。
 */
export const MIN_REWRITE_BUDGET_MS = 300;

/** 改写超时的安全余量：不能把阶段预算吃干净，否则后续技能评分必然超时 */
export const REWRITE_BUDGET_MARGIN_MS = 100;

export interface RewriteLlmRequest {
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  model?: ModelSelection;
  timeoutMs: number;
  signal?: AbortSignal;
  /** token 用量回调（上游返回 done.usage 时触发；缺省不统计） */
  onUsage?: (usage: UsageInfo) => void;
}

export interface RewriteLlm {
  complete(req: RewriteLlmRequest): Promise<string>;
}

export type ReadHistory = (
  userId: string,
  agentName: string,
  threadId: string,
) => ReadonlyArray<RewriteHistoryMessage>;

/**
 * 说明性原因（`null` = 改写成功且素材完整）。
 *
 * 2026-11-29：Laya 判定下线后，`judge_failed` / `below_threshold` 一并消失，
 * 取而代之的是「未判定」的两种情形（首轮 / 历史读失败）与「判定为否」的一种（未命中关键词）。
 */
export type RewriteReason =
  | 'first_turn'
  | 'history_failed'
  | 'no_keywords'
  | 'no_keyword'
  | 'budget_exhausted'
  | 'llm_failed'
  | 'empty_output'
  | 'no_change';

export interface RewriteOutcome {
  state: string;
  truncated: boolean;
  origin: 'rewrite' | 'original';
  /** `null` = 未判定（开关关 / 首轮 / 无技能短路）；`false` = 判为不需要改写 */
  needRewrite: boolean | null;
  /** 命中的关键词（配置项原文，不是用户输入片段）；未命中为 `null` */
  keyword: string | null;
  rewrite: string;
  rewriteTruncated: boolean;
  rewriteMs: number | null;
  historyTurns: number;
  reason: RewriteReason | null;
}

export interface RewriteStageLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface RewriteStageDeps {
  config: IntentFocusConfig;
  enabled: boolean;
  /** 缺省 = 改写不可用（本轮按原文聚焦，零副作用） */
  rewriteLlm?: RewriteLlm;
  readHistory?: ReadHistory;
  logger?: RewriteStageLogger;
  now?: () => number;
}

export interface RewriteStageInput {
  userId: string;
  agentName: string;
  threadId: string;
  userInput: string;
  /** 意图聚焦阶段的总截止时间（毫秒时间戳） */
  deadline: number;
  model?: ModelSelection;
  signal?: AbortSignal;
  /** token 用量回调（透传给改写 LLM 请求） */
  onUsage?: (usage: UsageInfo) => void;
}

export async function runRewriteStage(
  deps: RewriteStageDeps,
  input: RewriteStageInput,
): Promise<RewriteOutcome> {
  const now = deps.now ?? Date.now;
  const prepared = prepareState(input.userInput);
  const original = (): RewriteOutcome => ({
    state: prepared.state,
    truncated: prepared.truncated,
    origin: 'original',
    needRewrite: null,
    keyword: null,
    rewrite: '',
    rewriteTruncated: false,
    rewriteMs: null,
    historyTurns: 0,
    reason: null,
  });

  if (!deps.enabled || !deps.rewriteLlm) {
    logSkipped(deps, input, 'switch_off');
    return original();
  }

  // 1. 首轮不判也不改写：新建会话的第一轮没有上文，任何"消解"都只能靠猜。
  //    历史读失败按同一口径处理（保守），但原因要能区分，否则排查会误以为是首轮。
  let turns: ReturnType<typeof pickRecentTurns> = [];
  let historyFailed = false;
  if (deps.readHistory) {
    try {
      turns = pickRecentTurns(deps.readHistory(input.userId, input.agentName, input.threadId));
    } catch (err) {
      historyFailed = true;
      logDegraded(deps, input, 'history', 'history_failed', errorMessage(err));
    }
  }
  if (turns.length === 0) {
    const reason: RewriteReason = historyFailed ? 'history_failed' : 'first_turn';
    logSkipped(deps, input, reason);
    return { ...original(), reason };
  }

  // 2. 关键词命中即改写（唯一判据，无远程调用）
  const keywords = deps.config.rewriteKeywords;
  if (keywords.length === 0) {
    logSkipped(deps, input, 'no_keywords');
    return { ...original(), needRewrite: false, historyTurns: turns.length, reason: 'no_keywords' };
  }
  const keyword = matchRewriteKeyword(prepared.state, keywords);
  if (keyword === null) {
    logDone(deps, input, {
      keyword: null,
      needRewrite: false,
      historyTurns: turns.length,
      chars: 0,
      truncated: false,
      ms: null,
    });
    return { ...original(), needRewrite: false, historyTurns: turns.length, reason: 'no_keyword' };
  }

  const remaining = input.deadline - now();
  if (remaining < MIN_REWRITE_BUDGET_MS) {
    logSkipped(deps, input, 'budget_exhausted');
    return {
      ...original(),
      needRewrite: true,
      keyword,
      historyTurns: turns.length,
      reason: 'budget_exhausted',
    };
  }

  const timeoutMs = Math.max(
    1,
    Math.min(deps.config.rewriteTimeoutMs, remaining - REWRITE_BUDGET_MARGIN_MS),
  );
  const startedAt = now();
  let raw: string;
  try {
    raw = await deps.rewriteLlm.complete({
      systemPrompt: REWRITE_SYSTEM_PROMPT,
      messages: buildRewriteMessages(turns, input.userInput),
      ...(input.model ? { model: input.model } : {}),
      timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onUsage ? { onUsage: input.onUsage } : {}),
    });
  } catch (err) {
    const ms = now() - startedAt;
    logDegraded(deps, input, 'rewrite', 'llm_failed', errorMessage(err));
    return {
      ...original(),
      needRewrite: true,
      keyword,
      rewriteMs: ms,
      historyTurns: turns.length,
      reason: 'llm_failed',
    };
  }

  const ms = now() - startedAt;
  const normalized = normalizeRewrite(raw);
  if (normalized.text === '') {
    logDegraded(deps, input, 'rewrite', 'empty_output', '改写结果归一化后为空');
    return {
      ...original(),
      needRewrite: true,
      keyword,
      rewriteMs: ms,
      historyTurns: turns.length,
      reason: 'empty_output',
    };
  }

  // 3. 与原话逐字等价视为无效改写：采用它只是白拼一次素材，回退原文更直观。
  //    （2026-11-29 删除 drift 守卫：编造实体的风险由"用户可读原话 + 聚焦只用于选技能"承担，
  //      换来"命中即改写、改写即采用"的确定口径。）
  const originalText = input.userInput.trim();
  if (normalized.text === originalText || normalized.text === prepared.state.trim()) {
    logDegraded(deps, input, 'rewrite', 'no_change', '改写结果与原话一致');
    return {
      ...original(),
      needRewrite: true,
      keyword,
      rewriteMs: ms,
      historyTurns: turns.length,
      reason: 'no_change',
    };
  }

  logDone(deps, input, {
    keyword,
    needRewrite: true,
    historyTurns: turns.length,
    chars: Array.from(normalized.text).length,
    truncated: normalized.truncated,
    ms,
  });
  return {
    state: normalized.text,
    truncated: false,
    origin: 'rewrite',
    needRewrite: true,
    keyword,
    rewrite: normalized.text,
    rewriteTruncated: normalized.truncated,
    rewriteMs: ms,
    historyTurns: turns.length,
    reason: null,
  };
}

/**
 * 把阶段产出映射成留档字段（**唯一映射点**）。
 *
 * 放在这里而不是 runner：字段名是契约的一部分，`RewriteOutcome` 改名时
 * 编译期就能发现漏改（`RewriteFocusRecord` 的键必须全给）。
 */
export function toRewriteRecordFields(outcome: RewriteOutcome): Required<RewriteFocusRecord> {
  return {
    need_rewrite: outcome.needRewrite,
    rewrite_keyword: outcome.keyword,
    rewrite_query: outcome.rewrite,
    rewrite_truncated: outcome.rewriteTruncated,
    rewrite_ms: outcome.rewriteMs,
    rewrite_history_turns: outcome.historyTurns,
    rewrite_reason: outcome.reason,
  };
}

/* ---------- 结构化日志（字段口径见契约 §9；禁止记录用户原文与改写全文） ---------- */

function logDone(
  deps: RewriteStageDeps,
  input: RewriteStageInput,
  fields: {
    keyword: string | null;
    needRewrite: boolean;
    historyTurns: number;
    chars: number;
    truncated: boolean;
    ms: number | null;
  },
): void {
  deps.logger?.info(
    {
      event: 'intent-focus.rewrite.done',
      thread_id: input.threadId,
      agent_name: input.agentName,
      need_rewrite: fields.needRewrite,
      keyword: fields.keyword,
      history_turns: fields.historyTurns,
      rewrite_chars: fields.chars,
      rewrite_truncated: fields.truncated,
      rewrite_ms: fields.ms,
    },
    fields.needRewrite
      ? `关键词「${fields.keyword}」命中，改写完成：${fields.chars} 字（历史 ${fields.historyTurns} 轮）`
      : '未命中改写关键词，本轮不改写',
  );
}

function logSkipped(
  deps: RewriteStageDeps,
  input: RewriteStageInput,
  reason: 'switch_off' | 'budget_exhausted' | 'first_turn' | 'history_failed' | 'no_keywords',
): void {
  const messages: Record<typeof reason, string> = {
    switch_off: '输入重写未开启，本轮跳过',
    budget_exhausted: '剩余预算不足，放弃改写',
    first_turn: '会话首轮无上下文，跳过改写判定',
    history_failed: '历史不可读，按首轮口径跳过改写',
    no_keywords: '未配置改写关键词（intent_focus.rewrite_keywords 为空），输入重写不生效',
  };
  deps.logger?.info(
    {
      event: 'intent-focus.rewrite.skipped',
      thread_id: input.threadId,
      agent_name: input.agentName,
      reason,
    },
    messages[reason],
  );
}

function logDegraded(
  deps: RewriteStageDeps,
  input: RewriteStageInput,
  stage: 'history' | 'rewrite',
  reason: string,
  detail: string,
): void {
  deps.logger?.warn(
    {
      event: 'intent-focus.rewrite.degraded',
      alert: true,
      stage,
      reason,
      detail,
      thread_id: input.threadId,
      agent_name: input.agentName,
    },
    `输入改写（${stage}）降级，本轮按原文聚焦：${reason}`,
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
