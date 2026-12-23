import type { Logger } from 'pino';
import type {
  FileReference,
  HistoryMessage,
  LlmEvent,
  ModelSelection,
  PoolKey,
  RunRuntime,
  UsageInfo,
  UsageStore,
} from '../types.js';
import type { HistoryStore } from './history.js';
import type {
  ClarificationSnapshot,
  InteractionSink,
  InteractionSnapshot,
} from './interaction-gate.js';
import { validateClarificationSelection } from './clarification.js';
import { validateInteractionArgs } from './interaction-schema.js';
import { genMessageId } from './message-format.js';
import type { NextActionsStore } from './next-actions.js';
import type {
  ResolveClarificationResult,
  ResolveInteractionResult,
  RunState,
  SsePayload,
} from './run-events.js';
import { RunFinalizer } from './run-finalize.js';
import { RunImpl, type Run } from './run-impl.js';
import { buildStoredUserMessage, consumeTurn } from './run-consume.js';
import type { IntentFocusPort } from './intent-focus/runner.js';
import type { FocusToolTip } from './intent-focus/types.js';
import type { ToolEventStore } from './tool-events.js';

export type { ResolveClarificationResult, ResolveInteractionResult, RunState, SsePayload, Run };

export interface AgentRunRequest {
  threadId: string;
  messages: HistoryMessage[];
  systemExtra?: string;
  thinking: boolean;
  model?: ModelSelection;
  signal: AbortSignal;
  interruptRun?: () => void;
  skill?: string;
  interactionSink?: InteractionSink;
  runtime?: RunRuntime;
  /**
   * 007 修订（Tail Protocol）：本轮「下一步动作提示」的条数上限。
   * 存在 = 该数字人开关已开启，`agent-factory` 据此在 System Prompt 末尾追加尾部块指令
   * （候选目录取 `focusToolTips`）；缺省 = 不追加（模型不感知该协议）。
   */
  nextActionsMax?: number;
  /**
   * 016：本轮意图聚焦选出的本体能力（行为 + 函数）。
   *
   * 既是尾部块指令里的**唯一候选目录**（卡片的 `tool_tips` 只能从这份清单抄），
   * 也是"本轮能不能产卡片"的判据（空 = 不追加指令、不产卡片）。
   */
  focusToolTips?: readonly FocusToolTip[];
  focusPrompt?: string;
  /**
   * 028（2026-11-29）：本轮是否允许规划。
   *
   * `false` = 意图聚焦未同时命中本体 skill 与本体行为/函数，规划无可依附的起点，装配层 MUST 跳过规划。
   * 缺席 = 允许（未接入该判据的调用方沿用原行为）。
   */
  planEligible?: boolean;
  /**
   * token 用量回调：本轮内辅助 LLM 调用（如规划）每次拿到上游 usage 时上报。
   *
   * 主对话循环的 usage 仍随 `done` / `error` 事件回传；本回调只补记事件之外的部分，
   * 由调用方（`consumeTurn`）合并后统一入账。
   */
  onUsage?: (usage: UsageInfo) => void;
}

export interface RunAgentLike {
  readonly key: PoolKey;
  activeThreads: number;
  /**
   * 032：提前拉取外部服务能力清单（可选）。失败静默，装配路径仍会自行请求，
   * 因此调用方不得依赖它成功。缺席 = 不做预热，行为与改造前一致。
   */
  prefetchTools?(): void;
  run(req: AgentRunRequest): AsyncIterable<LlmEvent>;
}

export class ThreadRunActiveError extends Error {
  readonly code = 'THREAD_RUN_ACTIVE';
  constructor(threadId: string) {
    super(`对话 ${threadId} 已有进行中的回复，请等本轮结束后再发送`);
    this.name = 'ThreadRunActiveError';
  }
}

/** 同一用户并发额度已满（跨数字人累计）；上层映射 409 THREAD_BUSY_LIMIT */
export class ThreadBusyLimitError extends Error {
  readonly code = 'THREAD_BUSY_LIMIT';
  constructor(limit: number) {
    super(`当前并发对话已达上限（${limit}），请稍后再试`);
    this.name = 'ThreadBusyLimitError';
  }
}

export interface StartRunOptions {
  userId: string;
  threadId: string;
  agent: RunAgentLike;
  userMessage: string;
  displayContent?: string;
  /** 033：随 user 行落库的幂等键（不参与提示词） */
  clientMessageId?: string;
  thinking: boolean;
  attachments?: FileReference[];
  skill?: string;
  model?: ModelSelection;
  guidance?: string;
  skipIntentFocus?: boolean;
  toolTips?: readonly FocusToolTip[];
  /** 本轮关联键（请求进入时生成）；缺席 = 非请求触发的轮次（如定时任务），日志不带该字段 */
  turnId?: string;
  /**
   * 请求进入时刻（本轮真正的 T0）。缺席 = 上游未测，`run.end` 的 `t_prepare_ms` 记 0。
   * 有了它，`run.startedAt - requestStartedAt` 才是「请求进入 → 开跑」那一段。
   */
  requestStartedAt?: number;
  /**
   * 034：复用上一轮已落盘、尚未收尾的 user 行（同 `client_message_id` 的重试）。
   *
   * 存在时不再新增 user 行，只在本轮收尾时追加 assistant——这是「任一轮最多一条 user 行」
   * 不变式在写入先行之后的落点。
   */
  reuseUserMessage?: HistoryMessage;
}

export interface RunManagerDeps {
  history: HistoryStore;
  usage: UsageStore;
  logger?: Logger;
  summary?: {
    read(
      userId: string,
      agentName: string,
      threadId: string,
    ): { summary: string; coveredCount: number };
    trigger(userId: string, agentName: string, threadId: string): Promise<void>;
  };
  onCrash?: (key: PoolKey, err: unknown) => void;
  now?: () => number;
  toolEvents?: ToolEventStore;
  produced?: (userId: string, agentName: string, threadId: string) => Promise<string>;
  nextActions?: Pick<NextActionsStore, 'clear' | 'finalize'>;
  /**
   * 007 修订：某数字人的「下一步动作提示」配置（读 SOUL.md frontmatter，逐次现读）。
   * `null` = 开关关闭（不追加尾部块指令、收尾不定稿卡片）；开启时带条数上限。
   */
  nextActionsConfig?: (
    userId: string,
    agentName: string,
  ) => { enabled: boolean; max: number } | null;
  llmInfo?: () => { provider: string; model: string };
  /**
   * 013：意图聚焦判定口（可选）。
   * 缺省 = 未装配（等同功能不可用）；是否存在由装配处按配置决定，
   * 每轮是否真正判定还要看该数字人 SOUL 开关（开关判定在 runner 内部完成）。
   */
  intentFocus?: IntentFocusPort;
  /**
   * 034：轮次开跑回调（写 `first_turn_at`）。
   *
   * 放在 `startRun` 而不是各路由：手动/定时/重试都经此汇聚，可见性判据才有唯一来源。
   * 返回 `false` 仅表示写盘失败，由装配处记日志；异常一律不影响开跑。
   */
  onRunStarted?: (userId: string, agentName: string, threadId: string) => boolean | void;
}

export class RunManager {
  private readonly active = new Map<string, RunImpl>();
  /**
   * 并发额度占位（threadId → userId）：已过 acquireQuota、但实例尚未就绪的启动请求；
   * 把「并发判定」与「run 注册」之间的 await 窗口封闭掉，杜绝超发。
   */
  private readonly reserving = new Map<string, string>();
  private readonly cancelRequested = new Set<string>();
  private draining = false;
  private readonly now: () => number;
  private readonly finalizer: RunFinalizer;

  constructor(private readonly deps: RunManagerDeps) {
    this.now = deps.now ?? Date.now;
    this.finalizer = new RunFinalizer({
      history: deps.history,
      usage: deps.usage,
      ...(deps.logger ? { logger: deps.logger } : {}),
      ...(deps.toolEvents ? { toolEvents: deps.toolEvents } : {}),
      ...(deps.summary ? { summary: deps.summary } : {}),
      ...(deps.nextActions ? { nextActions: deps.nextActions } : {}),
      ...(deps.llmInfo ? { llmInfo: deps.llmInfo } : {}),
      now: this.now,
    });
  }

  hasActive(threadId: string): boolean {
    return this.active.has(threadId) || this.reserving.has(threadId);
  }

  /**
   * 该用户当前占用的并发额度（THREAD_BUSY_LIMIT 判定）。
   * 口径为 userId（**跨数字人累计**）：用户 exit 后切到另一个数字人，
   * 前一个数字人的进行中 run 仍占额度。
   * 含"已占位未转正"的启动中请求——否则并发判定会漏算（见 acquireQuota）。
   */
  activeThreadCount(userId: string): number {
    let n = 0;
    for (const run of this.active.values()) {
      if (run.userId === userId) n++;
    }
    for (const uid of this.reserving.values()) {
      if (uid === userId) n++;
    }
    return n;
  }

  activeRunCount(): number {
    return this.active.size;
  }

  inFlightCount(): number {
    return this.active.size + this.reserving.size;
  }

  acquireQuota(userId: string, threadId: string, limit: number): () => void {
    if (this.active.has(threadId) || this.reserving.has(threadId)) {
      throw new ThreadRunActiveError(threadId);
    }
    if (this.activeThreadCount(userId) >= limit) {
      throw new ThreadBusyLimitError(limit);
    }
    this.reserving.set(threadId, userId);
    return () => {
      this.reserving.delete(threadId);
      // 取消标记随之清掉：请求已放弃，不能留给下一轮（否则下一轮会被"幽灵取消"）
      this.cancelRequested.delete(threadId);
    };
  }

  takeCancel(threadId: string): boolean {
    return this.cancelRequested.delete(threadId);
  }

  beginDrain(): void {
    this.draining = true;
    for (const run of this.active.values()) {
      if (run.state === 'running') run.state = 'draining';
    }
  }

  isDraining(): boolean {
    return this.draining;
  }

  stop(threadId: string): boolean {
    const run = this.active.get(threadId);
    if (run) {
      run.stop();
      return true;
    }
    if (this.reserving.has(threadId)) {
      this.cancelRequested.add(threadId);
      return true;
    }
    return false;
  }

  async awaitIdle(threadId: string, timeoutMs: number): Promise<boolean> {
    const run = this.active.get(threadId);
    if (run === undefined) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run.settled.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * 用户提交/拒绝一个待确认的 interaction（HITL）。
   * 校验 + 落定一体：submit 先按挂起时的 inputSchema 终验 args（防绕过），
   * 失败不落定（用户可修正后重提）。幂等：重复提交返回首次结果。
   */
  resolveInteraction(
    threadId: string,
    interactionId: string,
    action: 'submit' | 'reject',
    args?: Record<string, unknown>,
  ): ResolveInteractionResult {
    const run = this.active.get(threadId);
    if (!run) return { ok: false, code: 'NOT_FOUND', message: '该会话没有进行中的调用确认' };
    const pending = run.gate.pendingOf(interactionId);
    if (!pending) {
      return { ok: false, code: 'NOT_FOUND', message: `interaction 不存在：${interactionId}` };
    }
    if (pending.state === 'expired') {
      return { ok: false, code: 'EXPIRED', message: '该调用的确认等待已超时，请让数字人重新发起' };
    }
    if (action === 'submit') {
      const errors = validateInteractionArgs(pending.payload.schema, args ?? {});
      if (errors.length > 0) {
        return { ok: false, code: 'VALIDATION_FAILED', message: errors.join('；'), errors };
      }
    }
    const settled = run.gate.settle(interactionId, action, args);
    if (settled.result === 'not-found') {
      return { ok: false, code: 'NOT_FOUND', message: `interaction 不存在：${interactionId}` };
    }
    if (settled.result === 'expired') {
      return { ok: false, code: 'EXPIRED', message: '该调用的确认等待已超时，请让数字人重新发起' };
    }
    return { ok: true, result: settled.result };
  }

  pendingInteractionOf(threadId: string): InteractionSnapshot | null {
    const run = this.active.get(threadId);
    if (!run) return null;
    return run.gate.snapshot();
  }

  /**
   * 澄清落定（2026-12-01）。
   *
   * 与 `resolveInteraction` **并列**：澄清的载荷是候选 id 列表，不是工具参数，
   * 因此不复用工具的 schema 校验路径。幂等：重复提交返回首次结果，不二次并入。
   */
  resolveClarification(
    threadId: string,
    clarificationId: string,
    action: 'submit' | 'reject',
    selected: readonly string[] = [],
  ): ResolveClarificationResult {
    const run = this.active.get(threadId);
    if (!run) {
      return { ok: false, code: 'CLARIFICATION_NOT_FOUND', message: '该会话没有进行中的澄清' };
    }
    const pending = run.gate.pendingOf(clarificationId);
    if (!pending || !pending.payload.clarification) {
      return {
        ok: false,
        code: 'CLARIFICATION_NOT_FOUND',
        message: `澄清不存在：${clarificationId}`,
      };
    }
    if (pending.state === 'expired') {
      return { ok: false, code: 'CLARIFICATION_EXPIRED', message: '该澄清等待已超时，请重新发起' };
    }
    if (action === 'submit') {
      const errors = validateClarificationSelection(
        {
          options: pending.payload.clarification.options,
          minSelect: pending.payload.clarification.min_select,
        },
        selected,
      );
      if (errors.length > 0) {
        const messages = errors.map((error) => error.message);
        return {
          ok: false,
          code: 'CLARIFICATION_INVALID',
          message: messages.join('；'),
          errors: messages,
        };
      }
    }
    const settled = run.gate.settleClarification(clarificationId, action, selected);
    if (settled.result === 'not-found') {
      return {
        ok: false,
        code: 'CLARIFICATION_NOT_FOUND',
        message: `澄清不存在：${clarificationId}`,
      };
    }
    if (settled.result === 'expired') {
      return { ok: false, code: 'CLARIFICATION_EXPIRED', message: '该澄清等待已超时，请重新发起' };
    }
    return { ok: true, result: settled.result };
  }

  pendingClarificationOf(threadId: string): ClarificationSnapshot | null {
    const run = this.active.get(threadId);
    if (!run) return null;
    return run.gate.clarificationSnapshot();
  }

  stopAll(): void {
    for (const run of this.active.values()) run.stop();
  }

  startRun(opts: StartRunOptions): Run {
    const existing = this.active.get(opts.threadId);
    if (existing) throw new ThreadRunActiveError(opts.threadId);
    const run = new RunImpl(
      opts.threadId,
      opts.userId,
      opts.agent.key.agentName,
      // 交互审计：挂起/提交/拒绝/超时/中断收尾都落结构化日志（args 不落敏感值，键名在负载里）
      (message) =>
        this.deps.logger?.info(
          { event: 'interaction', thread_id: opts.threadId, user_id: opts.userId },
          message,
        ),
    );
    // 开跑时刻（不是请求进入时刻）：配额、取实例、MCP 就绪都已在调用方完成，
    // 故 `run.end` 的 `duration_ms` 只覆盖「开跑 → 收尾」，与首字延迟同起点、可直接相加。
    run.startedAt = this.now();
    run.turnId = opts.turnId ?? '';
    run.requestStartedAt = opts.requestStartedAt ?? 0;
    run.assistantMessageId = genMessageId(run.startedAt);
    if (opts.model) run.modelId = opts.model.model;
    // 034：user 行在开跑时定稿（`id`/`ts` 此后不再变化），复用路径直接沿用已落盘行
    run.userRecord = opts.reuseUserMessage ?? buildStoredUserMessage(opts, run.startedAt);
    // 034：到此才算真正开跑（配额、实例、MCP 就绪均已完成），标记首轮开始时刻。
    // 失败不阻断：可见性回退为「按历史判断」，本轮照常执行。
    try {
      this.deps.onRunStarted?.(opts.userId, opts.agent.key.agentName, opts.threadId);
    } catch (err) {
      this.deps.logger?.warn(
        {
          err,
          event: 'thread.first_turn.persist_failed',
          user_id: opts.userId,
          agent_name: opts.agent.key.agentName,
          thread_id: opts.threadId,
        },
        '首轮开始标记写入异常（本轮照常执行）',
      );
    }
    // 034：写入先行——user 行在注册 run 之前入串行链，assistant 的收尾写入必然排在其后。
    // 失败不阻断本轮：`userPersisted=false` 时由收尾补写。
    run.userPersisted =
      opts.reuseUserMessage !== undefined
        ? Promise.resolve(true)
        : this.deps.history
            .append(opts.userId, opts.agent.key.agentName, opts.threadId, run.userRecord)
            .then(() => true)
            .catch((err: unknown) => {
              this.deps.logger?.warn(
                {
                  err,
                  event: 'chat.user_message.persist_failed',
                  user_id: opts.userId,
                  agent_name: opts.agent.key.agentName,
                  thread_id: opts.threadId,
                  ...(opts.turnId !== undefined ? { turn_id: opts.turnId } : {}),
                },
                '本轮 user 消息落盘失败（本轮照常执行，收尾补写）',
              );
              return false;
            });
    this.reserving.delete(opts.threadId);
    this.cancelRequested.delete(opts.threadId);
    this.active.set(opts.threadId, run);
    // 007 修订：新一轮开始即清空上一轮的「下一步动作提示」快照（同步，无独立生成链后无顺序竞态）。
    this.deps.nextActions?.clear(opts.userId, opts.agent.key.agentName, opts.threadId);
    run.settled = this.consume(run, opts).catch((err: unknown) => {
      // consume 内部已兜底；此处防御性吞掉，保证 settled 不 reject
      this.deps.logger?.error({ err, event: 'run.consume.unhandled' }, 'run 收尾异常');
    });
    return run;
  }

  private async consume(run: RunImpl, opts: StartRunOptions): Promise<void> {
    return consumeTurn(
      {
        deps: this.deps,
        now: this.now,
        finalizer: this.finalizer,
        onSettled: (threadId) => this.active.delete(threadId),
      },
      run,
      opts,
    );
  }
}
