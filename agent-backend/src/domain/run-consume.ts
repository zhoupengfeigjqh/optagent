import type { HistoryMessage, RunRuntime } from '../types.js';
import { formatCurrentTime, genMessageId, toSeconds } from './message-format.js';
import { normalizeToolTips, renderToolTipsInstruction } from './next-actions.js';
import type { FocusToolTip } from './intent-focus/types.js';
import { buildPromptMessages } from './prompt-builder.js';
import type { FinalizeTurn, RunFinalizer } from './run-finalize.js';
import type { RunImpl } from './run-impl.js';
import type { RunManagerDeps, StartRunOptions } from './run-manager.js';
import { addUsage, isZeroUsage, UsageAccumulator, ZERO_USAGE } from './usage.js';

/** `consumeTurn` 需要的编排侧能力（由 `RunManager` 提供，避免反向依赖整个 manager） */
export interface ConsumeContext {
  deps: RunManagerDeps;
  now: () => number;
  finalizer: RunFinalizer;
  onSettled: (threadId: string) => void;
}

async function buildPrompt(
  deps: RunManagerDeps,
  opts: StartRunOptions,
  userMessage: HistoryMessage,
): Promise<{ messages: HistoryMessage[]; systemExtra?: string }> {
  const { userId, threadId } = opts;
  // 009：本轮数据的归属数字人＝执行本轮的实例（会话归属不可变更，故恒等于会话归属）
  const { agentName } = opts.agent.key;
  // 032：产物清单要扫目录 + 逐个读 meta，是四路上下文里唯一有异步 IO 的一路。
  // 先发起、再跑三路同步读，把这段 IO 藏在同步读后面（内容与顺序不变）。
  const producedPending = deps.produced?.(userId, agentName, threadId);
  const summaryData = deps.summary?.read(userId, agentName, threadId) ?? {
    summary: '',
    coveredCount: 0,
  };
  const allMessages = deps.history.readAll(userId, agentName, threadId);
  const records = deps.toolEvents?.readAll(userId, agentName, threadId) ?? [];
  return buildPromptMessages({
    threadId,
    summaryData,
    allMessages,
    userMessage,
    records,
    producedText: (await producedPending) ?? '',
    nowText: formatCurrentTime(new Date()),
    ...(opts.guidance ? { guidance: opts.guidance } : {}),
  });
}

/**
 * 034：本轮 user 行的落盘形态（写入先行）。
 *
 * `id` / `ts` 在开跑时定稿，收尾不再生成；`client_message_id` 只随落盘行走，
 * 不进入交给提示词的那一份。
 */
export function buildStoredUserMessage(opts: StartRunOptions, now: number): HistoryMessage {
  const message: HistoryMessage = {
    id: genMessageId(now),
    role: 'user',
    content: opts.displayContent ?? opts.userMessage,
    ts: new Date(now).toISOString(),
    agent_name: opts.agent.key.agentName,
  };
  if (opts.attachments && opts.attachments.length > 0) message.attachments = opts.attachments;
  if (opts.skill) message.skill = opts.skill;
  if (opts.clientMessageId !== undefined) message.client_message_id = opts.clientMessageId;
  return message;
}

export async function consumeTurn(
  ctx: ConsumeContext,
  run: RunImpl,
  opts: StartRunOptions,
): Promise<void> {
  const { userId, threadId, agent, thinking } = opts;
  const userMessage: HistoryMessage = { role: 'user', content: opts.userMessage };
  if (opts.attachments && opts.attachments.length > 0) userMessage.attachments = opts.attachments;
  if (opts.skill) userMessage.skill = opts.skill;
  const runtime: RunRuntime = { availableTools: [] };
  // 007 修订：SOUL 开关判定（逐次现读）——开关开启时条数上限同时驱动
  const naConfig = ctx.deps.nextActionsConfig?.(userId, agent.key.agentName) ?? null;
  // 供收尾（run-finalize）装配素材：运行期事实 + 卡片条数上限
  const turn: FinalizeTurn = {
    userId,
    threadId,
    runtime,
    ...(naConfig ? { nextActionsMax: naConfig.max } : {}),
  };
  const intentFocus = ctx.deps.intentFocus;
  // 一轮合计：意图聚焦（改写 / LLM 聚焦）与规划等辅助 LLM 调用都汇到这里，
  // 收尾时与主对话 usage 相加后统一入账（usage_records 单行 + SSE + 消息）。
  const auxUsage = new UsageAccumulator();
  const skipFocus =
    opts.skipIntentFocus === true ||
    (opts.guidance ?? '').trim() !== '' ||
    (opts.skill ?? '') !== '';
  let outcome: { ok: boolean; error_code?: string } = { ok: false, error_code: 'INTERNAL_ERROR' };
  /** 032：首个对用户可见的正文增量时刻（TTFT 的终点）；未出字则保持 null */
  let firstTokenAt: number | null = null;
  /**
   * 032：意图聚焦与上下文组装**并行**发起。
   *
   * judge 的入参不含任何上下文消息（只有 userId/threadId/messageId/userInput/skip/model/signal），
   * 因此两者无数据依赖。原先是「先读完整份历史，再发改写请求」，把两次网络往返串成了 3-4 段；
   * 现在历史读盘藏在改写与判定的往返里。异常在此吸收为 `null`，由调用处按"不聚焦"继续，
   * 与原先的 try/catch 降级语义一致。
   */
  // 032：工具装配要问每台外部服务"你会哪些能力"，这段 RPC 原先排在聚焦之后。
  // 它不依赖任何上下文，提前打出去，真正装配时直接命中清单缓存。
  // 失败**一律不影响本轮**（同步抛错也吞掉）：预热是可选加速，绝不能变成功能前置条件。
  try {
    opts.agent.prefetchTools?.();
  } catch {
    // 预热失败 → 装配路径照常重新请求，行为与改造前一致
  }
  const judgePending =
    intentFocus === undefined
      ? null
      : intentFocus
          .judge({
            userId,
            agentName: agent.key.agentName,
            threadId,
            messageId: run.assistantMessageId,
            userInput: opts.userMessage,
            skip: skipFocus,
            ...(opts.model ? { model: opts.model } : {}),
            signal: run.controller.signal,
            onUsage: auxUsage.add,
          })
          .catch((err: unknown) => {
            ctx.deps.logger?.warn(
              {
                event: 'intent-focus.degraded',
                alert: true,
                stage: 'judge',
                reason: 'judge_threw',
                thread_id: threadId,
                agent_name: agent.key.agentName,
              },
              `意图聚焦判定异常，本轮按不聚焦处理：${(err as Error).message}`,
            );
            return null;
          });
  try {
    let prompt: { messages: HistoryMessage[]; systemExtra?: string };
    try {
      prompt = await buildPrompt(ctx.deps, opts, userMessage);
    } catch (err) {
      run.state = 'error';
      outcome = { ok: false, error_code: 'PROMPT_BUILD_FAILED' };
      ctx.deps.logger?.error(
        {
          err,
          alert: true,
          event: 'run.prompt.failed',
          scope: 'run',
          user_id: userId,
          thread_id: threadId,
          agent_name: agent.key.agentName,
        },
        '组装本轮上下文失败，本轮未开始（实例保留）',
      );
      // 本轮虽未进入模型收尾，但并行发起的聚焦/改写可能已完成并消耗了 token，
      // 已发生的调用照计（不写 assistant 行，只入 usage_records + error 事件）。
      const promptFailureUsage = auxUsage.snapshot();
      if (!isZeroUsage(promptFailureUsage)) {
        ctx.finalizer.recordUsageOnly(turn, run.agentName, promptFailureUsage);
      }
      run.emit({
        type: 'error',
        data: {
          error: { code: 'PROMPT_BUILD_FAILED', message: '读取会话上下文失败，请重试' },
          duration_seconds: toSeconds(ctx.now() - run.startedAt),
          agent_name: run.agentName,
          ...(isZeroUsage(promptFailureUsage)
            ? {}
            : {
                usage: {
                  input_tokens: promptFailureUsage.inputTokens,
                  output_tokens: promptFailureUsage.outputTokens,
                },
              }),
        },
      });
      // 本轮已失败：并行的聚焦请求必须一起取消。
      // 否则额度已归还（finally → onSettled）后它还在调判定模型，并落一条对应
      // 永不入库 messageId 的"幽灵"聚焦记录——客户端重试即可无限产生额度外消耗。
      run.controller.abort();
      return;
    }
    let systemExtra = prompt.systemExtra;
    let focusToolTips: readonly FocusToolTip[] = [];
    let focusPrompt: string | undefined;
    /** 028（2026-11-29）：本体 skill + 本体行为/函数未同时聚焦 → 装配层跳过规划 */
    let focusPlanEligible = true;
    if (judgePending !== null) {
      const focus = await judgePending;
      if (focus !== null) {
        focusToolTips = focus.toolTips;
        focusPlanEligible = focus.planEligible !== false;
        if (focus.prompt !== '') {
          focusPrompt = focus.prompt;
          systemExtra = systemExtra ? `${systemExtra}\n\n${focus.prompt}` : focus.prompt;
        }
      }
    }
    // 先过公共读取器再渲染，避免客户端把 systemExtra 撑大或塞进非对象条目。
    const toolTipsText = renderToolTipsInstruction(normalizeToolTips(opts.toolTips));
    if (toolTipsText !== '') {
      systemExtra = systemExtra ? `${systemExtra}\n\n${toolTipsText}` : toolTipsText;
    }
    turn.focusToolTips = focusToolTips;

    for await (const ev of agent.run({
      threadId,
      messages: prompt.messages,
      ...(systemExtra ? { systemExtra } : {}),
      ...(opts.skill ? { skill: opts.skill } : {}),
      thinking,
      ...(opts.model ? { model: opts.model } : {}),
      signal: run.controller.signal,
      interactionSink: run.gate,
      // 020 / 021 共用的兜底中止：纯中断，不写业务原因（走 ABORTED 收尾）。
      interruptRun: () => run.stop(),
      runtime,
      ...(naConfig ? { nextActionsMax: naConfig.max } : {}),
      ...(focusToolTips.length > 0 ? { focusToolTips } : {}),
      ...(focusPrompt !== undefined ? { focusPrompt } : {}),
      ...(focusPlanEligible ? {} : { planEligible: false }),
      onUsage: auxUsage.add,
    })) {
      switch (ev.type) {
        case 'thinking_delta':
          run.emit({ type: 'thinking', data: { delta: ev.delta } });
          break;
        case 'content_delta': {
          const visible = run.tailCapture.push(ev.delta);
          if (visible !== '') {
            if (firstTokenAt === null) firstTokenAt = ctx.now();
            run.buffer += visible;
            run.emit({ type: 'content', data: { delta: visible } });
          }
          break;
        }
        case 'tool_call_start': {
          const startedAtMs = ctx.now();
          const startedAt = new Date(startedAtMs).toISOString();
          run.toolCalls.set(ev.callId, {
            name: ev.name,
            startedAt,
            startedAtMs,
            ...(ev.label !== undefined ? { label: ev.label } : {}),
          });
          run.calledTools.add(ev.name);
          // 落 tool-events.jsonl（写盘失败只告警，不影响对话，见 appendStart 内部兜底）
          ctx.deps.toolEvents?.appendStart(userId, agent.key.agentName, threadId, {
            callId: ev.callId,
            messageId: run.assistantMessageId,
            name: ev.name,
            ...(ev.label !== undefined ? { label: ev.label } : {}),
            startedAt,
            ...(ev.argsDigest ? { argsDigest: ev.argsDigest } : {}),
          });
          run.emit({
            type: 'tool_call',
            data: {
              call_id: ev.callId,
              name: ev.name,
              ...(ev.label !== undefined ? { label: ev.label } : {}),
              status: 'running',
            },
          });
          break;
        }
        case 'tool_call_end': {
          const meta = run.toolCalls.get(ev.callId);
          run.toolCalls.delete(ev.callId);
          const endedAtMs = ctx.now();
          void ctx.deps.toolEvents?.appendEnd(userId, agent.key.agentName, threadId, {
            callId: ev.callId,
            messageId: run.assistantMessageId,
            name: meta?.name ?? ev.name,
            ...(meta?.label !== undefined ? { label: meta.label } : {}),
            startedAt: meta?.startedAt ?? new Date(endedAtMs).toISOString(),
            status: ev.status,
            durationMs: meta ? Math.max(0, endedAtMs - meta.startedAtMs) : 0,
            resultText: ev.resultText ?? '',
          });
          run.emit({ type: 'tool_call_end', data: { call_id: ev.callId, status: ev.status } });
          break;
        }
        /**
         * 028 FR-034：计划进度**只转发、不留痕**——不写历史、不落盘、不进尾部块，
         * 刷新页面不恢复（这也是它敢放在 `tool_call` 旁边直接 emit 的原因）。
         */
        case 'plan_progress':
          run.emit({
            type: 'plan_progress',
            data: { seq_id: ev.seqId, label: ev.label, phase: ev.phase },
          });
          break;
        case 'done': {
          const held = run.tailCapture.flush();
          if (held !== '') {
            run.buffer += held;
            run.emit({ type: 'content', data: { delta: held } });
          }
          run.nextActionsTail = run.tailCapture.captured;
          if (run.tailCapture.overflowed) {
            ctx.deps.logger?.warn(
              {
                event: 'next-actions.tail.overflow',
                thread_id: threadId,
                agent_name: agent.key.agentName,
              },
              '下一步动作提示尾部块超过大小上限，本轮按无卡片处理',
            );
          }
          // 不能记成成功（否则 run.end 日志与用户所见相反）
          outcome = (await ctx.finalizer.done(run, turn, addUsage(ev.usage, auxUsage.snapshot())))
            ? { ok: true }
            : { ok: false, error_code: 'HISTORY_WRITE_FAILED' };
          return;
        }
        case 'error': {
          const totalUsage = addUsage(ev.usage ?? ZERO_USAGE, auxUsage.snapshot());
          if (ev.code === 'ABORTED') {
            ctx.finalizer.aborted(run, turn, totalUsage);
            outcome = { ok: false, error_code: 'ABORTED' };
            return;
          }
          await ctx.finalizer.error(run, turn, {
            ...ev,
            ...(ev.usage !== undefined || !isZeroUsage(totalUsage) ? { usage: totalUsage } : {}),
          });
          outcome = { ok: false, error_code: ev.code };
          return;
        }
      }
    }
    outcome = { ok: false, error_code: 'LLM_ERROR' };
    {
      const totalUsage = auxUsage.snapshot();
      await ctx.finalizer.error(run, turn, {
        code: 'LLM_ERROR',
        message: 'LLM 流异常结束',
        ...(isZeroUsage(totalUsage) ? {} : { usage: totalUsage }),
      });
    }
  } catch (err) {
    const alreadySettled = run.hasTerminalState();
    run.state = 'error';
    outcome = { ok: false, error_code: 'INTERNAL_ERROR' };
    ctx.deps.logger?.error(
      {
        err,
        alert: true,
        event: 'agent.crashed',
        user_id: userId,
        thread_id: threadId,
        agent_name: agent.key.agentName,
      },
      'Agent 实例崩溃，已销毁',
    );
    ctx.deps.onCrash?.(agent.key, err);
    // 崩溃同样落盘（2026-10-27）：user 行已在开跑时写入，这里只补 assistant 失败记录，
    // 避免"刷新后消息凭空出现"
    if (!alreadySettled) {
      const totalUsage = auxUsage.snapshot();
      await ctx.finalizer.error(run, turn, {
        code: 'INTERNAL_ERROR',
        message: '内部错误，请重试',
        ...(isZeroUsage(totalUsage) ? {} : { usage: totalUsage }),
      });
    }
  } finally {
    ctx.onSettled(threadId);
    run.gate.dispose();
    const durationMs = ctx.now() - run.startedAt;
    // 三段互斥且可加和：请求进入→开跑（t_prepare）/ 开跑→首字（t_first）/ 首字→收尾（t_tail），
    // 相加即「请求进入→收尾」（total_ms）。`duration_ms` 仍是后两段之和，沿用旧义。
    const prepareMs =
      run.requestStartedAt > 0 ? Math.max(0, run.startedAt - run.requestStartedAt) : 0;
    const ttftMs = firstTokenAt === null ? null : Math.max(0, firstTokenAt - run.startedAt);
    ctx.deps.logger?.[outcome.ok ? 'info' : 'warn'](
      {
        event: 'run.end',
        scope: 'run',
        ...(run.turnId === '' ? {} : { turn_id: run.turnId }),
        ok: outcome.ok,
        duration_ms: durationMs,
        t_prepare_ms: prepareMs,
        total_ms: prepareMs + durationMs,
        // 未出字（错误/中断）时不给首字段，避免把 0 或全量误读成「秒出」。
        ...(ttftMs === null
          ? {}
          : { ttft_ms: ttftMs, t_first_ms: ttftMs, t_tail_ms: Math.max(0, durationMs - ttftMs) }),
        ...(outcome.error_code ? { error_code: outcome.error_code } : {}),
        user_id: userId,
        thread_id: threadId,
        agent_name: run.agentName,
      },
      `对话轮次结束：${outcome.ok ? '成功' : `失败（${outcome.error_code ?? '未知'}）`}，耗时 ${durationMs}ms`,
    );
  }
}
