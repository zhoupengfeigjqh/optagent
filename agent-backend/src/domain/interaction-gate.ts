
import type { ClarificationOption } from './clarification.js';

function genInteractionId(now: number): string {
  return `i_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function genClarificationId(now: number): string {
  return `c_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export interface InteractionRequestInput {
  callId: string;
  toolName: string;
  toolLabel?: string;
  toolDescription?: string;
  schema: Record<string, unknown>;
  proposedArgs: Record<string, unknown>;
  rulesField?: string;
  /** 挂起超时（秒）；缺省 300 */
  timeoutSeconds?: number;
  /** 澄清弹窗标题；缺省用编排层传入的固定文案 */
  title?: string;
  /**
   * 澄清负载（2026-12-01）：带此项即发起**澄清类**挂起，工具字段退化为占位。
   *
   * 澄清与工具确认共用同一闸门（同一并发上限），但**结局类型不同**，
   * 因此单独走 `settleClarification`，不复用工具的 args 载荷。
   */
  clarification?: ClarificationRequestInput;
}

/** 澄清候选（领域层形状）；wire 形状见 `ClarificationWireOption` */
export interface ClarificationRequestInput {
  options: ClarificationOption[];
  minSelect: number;
  allowSkip: boolean;
  title: string;
  /** 挂起时限（秒）；缺省 300 */
  timeoutSeconds?: number;
}

/** 澄清负载的 wire 形状（snake_case，与既有 interaction 负载一致） */
export interface ClarificationWireOption {
  id: string;
  label: string;
  description?: string;
  group?: string;
  tags?: string[];
  score?: number;
}

export interface ClarificationWirePayload {
  clarification_id: string;
  title: string;
  options: ClarificationWireOption[];
  min_select: number;
  allow_skip: boolean;
  timeout_seconds: number;
}

export interface ClarificationSnapshot extends ClarificationWirePayload {
  remaining_seconds: number;
}

/** 澄清结局：`reject` 与 `expired` 在业务上等价于「无用户选择」 */
export type ClarificationOutcome =
  | { kind: 'submit'; selected: string[] }
  | { kind: 'reject'; reason: 'user' | 'aborted' }
  | { kind: 'expired' };

export type ClarificationSettleResult =
  | { result: 'settled'; outcome: ClarificationOutcome }
  | { result: 'already-resolved'; outcome: ClarificationOutcome }
  | { result: 'expired' }
  | { result: 'not-found' };

export interface InteractionRequestPayload {
  interaction_id: string;
  call_id: string;
  tool_name: string;
  /**
   * 工具的人读名称（2026-10-27）：弹窗"工具："一行与窗口标题都用它。
   * **恒为字符串**（无中文名时等于 `tool_name`），前端仍保留 `|| tool_name` 兼容旧快照。
   */
  tool_label: string;
  tool_description: string;
  title: string;
  schema: Record<string, unknown>;
  proposed_args: Record<string, unknown>;
  required: string[];
  timeout_seconds: number;
  rules_field?: string;
  /** 澄清负载；存在即代表这是**澄清类**挂起（工具字段退化为占位） */
  clarification?: ClarificationWirePayload;
}

export interface InteractionSnapshot extends InteractionRequestPayload {
  remaining_seconds: number;
}

/**
 * 挂起解除时的结局。
 *
 * `reject.reason`（2026-10-29）：区分"用户主动拒绝"与"本轮被中断/收尾"。
 * 两者的工具结果都要标红，但**文案必须不同**——中断不是用户的决定，
 * 写"用户拒绝了本次调用"是错误归因（宪章原则九：不假装正常）。
 */
export type InteractionOutcome =
  | { kind: 'submit'; args: Record<string, unknown> }
  | { kind: 'reject'; reason: 'user' | 'aborted' }
  | { kind: 'expired' };

export interface InteractionSink {
  request(input: InteractionRequestInput): Promise<InteractionOutcome>;
}

export type SettleResult =
  | { result: 'settled'; outcome: InteractionOutcome }
  | { result: 'already-resolved'; outcome: InteractionOutcome }
  | { result: 'expired' }
  | { result: 'not-found' };

export interface InteractionGateDeps {
  /** 单 run 同时挂起的上限（默认 3），超出 FIFO 排队 */
  maxPending?: number;
  now?: () => number;
  onCreated?: (payload: InteractionRequestPayload) => void;
  onLog?: (msg: string) => void;
}

interface PendingEntry {
  state: 'waiting' | 'resolved' | 'expired';
  payload: InteractionRequestPayload;
  resolve: (outcome: InteractionOutcome) => void;
  /** 澄清类挂起的解除回调；工具类挂起为 undefined */
  clarificationResolve?: (outcome: ClarificationOutcome) => void;
  outcome?: InteractionOutcome;
  clarificationOutcome?: ClarificationOutcome;
  timer?: ReturnType<typeof setTimeout>;
  createdAt: number;
}

const DEFAULT_TIMEOUT_SECONDS = 300;
const DEFAULT_MAX_PENDING = 3;

export class InteractionGate {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly waiters: Array<() => void> = [];
  private readonly maxPending: number;
  private readonly now: () => number;
  private disposed = false;

  constructor(private readonly deps: InteractionGateDeps = {}) {
    this.maxPending = deps.maxPending ?? DEFAULT_MAX_PENDING;
    this.now = deps.now ?? Date.now;
  }

  async request(input: InteractionRequestInput): Promise<InteractionOutcome> {
    if (this.disposed) return { kind: 'reject', reason: 'aborted' };
    if (this.waitingSize() >= this.maxPending) {
      await this.acquireSlot();
      if (this.disposed) return { kind: 'reject', reason: 'aborted' };
    }

    const createdAt = this.now();
    const timeoutSeconds = input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const toolLabel =
      typeof input.toolLabel === 'string' && input.toolLabel.trim() !== ''
        ? input.toolLabel.trim()
        : input.toolName;
    const payload: InteractionRequestPayload = {
      interaction_id: genInteractionId(createdAt),
      call_id: input.callId,
      tool_name: input.toolName,
      tool_label: toolLabel,
      tool_description: typeof input.toolDescription === 'string' ? input.toolDescription : '',
      title: `确认调用参数：${toolLabel}`,
      schema: input.schema,
      proposed_args: input.proposedArgs,
      required: extractRequired(input.schema),
      timeout_seconds: timeoutSeconds,
      ...(input.rulesField ? { rules_field: input.rulesField } : {}),
    };

    let resolveFn!: (outcome: InteractionOutcome) => void;
    const promise = new Promise<InteractionOutcome>((resolve) => {
      resolveFn = resolve;
    });
    const entry: PendingEntry = {
      state: 'waiting',
      payload,
      resolve: resolveFn,
      createdAt,
    };
    entry.timer = setTimeout(() => this.expire(payload.interaction_id), timeoutSeconds * 1000);
    this.pending.set(payload.interaction_id, entry);

    this.deps.onCreated?.(payload);
    this.deps.onLog?.(
      `interaction 挂起：${payload.tool_name}（${payload.interaction_id}，超时 ${timeoutSeconds}s）`,
    );
    return promise;
  }

  /**
   * 发起澄清挂起（2026-12-01）。
   *
   * 与工具确认共用并发上限与挂起表，但**结局类型不同**：澄清的落定载荷是
   * 候选 id 列表，不是工具参数——两者混用会让"提交参数"与"选择聚焦点"串味。
   */
  async requestClarification(input: ClarificationRequestInput): Promise<ClarificationOutcome> {
    if (this.disposed) return { kind: 'reject', reason: 'aborted' };
    if (this.waitingSize() >= this.maxPending) {
      await this.acquireSlot();
      if (this.disposed) return { kind: 'reject', reason: 'aborted' };
    }

    const createdAt = this.now();
    const timeoutSeconds = input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const clarificationId = genClarificationId(createdAt);
    const clarification: ClarificationWirePayload = {
      clarification_id: clarificationId,
      title: input.title,
      options: input.options.map((option) => ({
        id: option.id,
        label: option.label,
        ...(option.description ? { description: option.description } : {}),
        ...(option.group ? { group: option.group } : {}),
        ...(option.tags ? { tags: option.tags } : {}),
        ...(option.score === null || option.score === undefined ? {} : { score: option.score }),
      })),
      min_select: input.minSelect,
      allow_skip: input.allowSkip,
      timeout_seconds: timeoutSeconds,
    };
    const payload: InteractionRequestPayload = {
      interaction_id: clarificationId,
      call_id: '',
      tool_name: '',
      tool_label: '',
      tool_description: '',
      title: input.title,
      schema: {},
      proposed_args: {},
      required: [],
      timeout_seconds: timeoutSeconds,
      clarification,
    };

    let resolveFn!: (outcome: ClarificationOutcome) => void;
    const promise = new Promise<ClarificationOutcome>((resolve) => {
      resolveFn = resolve;
    });
    const entry: PendingEntry = {
      state: 'waiting',
      payload,
      resolve: resolveFn as unknown as (outcome: InteractionOutcome) => void,
      clarificationResolve: resolveFn,
      createdAt,
    };
    entry.timer = setTimeout(() => this.expire(clarificationId), timeoutSeconds * 1000);
    this.pending.set(clarificationId, entry);

    this.deps.onCreated?.(payload);
    this.deps.onLog?.(
      `clarification 挂起：${clarification.options.length} 个候选（${clarificationId}，超时 ${timeoutSeconds}s）`,
    );
    return promise;
  }

  /**
   * 用户提交（submit，带 args）或拒绝（reject）。
   * 幂等：重复 settle 返回首次结果；expired/not-found 返回对应状态不生效。
   */
  settle(
    interactionId: string,
    action: 'submit' | 'reject',
    args?: Record<string, unknown>,
  ): SettleResult {
    const entry = this.pending.get(interactionId);
    if (!entry) return { result: 'not-found' };
    if (entry.state === 'expired') return { result: 'expired' };
    if (entry.state === 'resolved') {
      return { result: 'already-resolved', outcome: entry.outcome! };
    }
    const outcome: InteractionOutcome =
      action === 'submit'
        ? { kind: 'submit', args: args ?? {} }
        : { kind: 'reject', reason: 'user' };
    this.resolveEntry(entry, outcome);
    this.deps.onLog?.(
      `interaction ${outcome.kind === 'submit' ? '已提交' : '被拒绝'}：${entry.payload.tool_name}（${interactionId}）`,
    );
    return { result: 'settled', outcome };
  }

  /**
   * 澄清落定：提交选择或跳过。
   *
   * 幂等：重复提交返回首次结果（`already-resolved`），**不二次并入**。
   */
  settleClarification(
    clarificationId: string,
    action: 'submit' | 'reject',
    selected: readonly string[] = [],
  ): ClarificationSettleResult {
    const entry = this.pending.get(clarificationId);
    if (!entry || !entry.clarificationResolve) return { result: 'not-found' };
    if (entry.state === 'expired') return { result: 'expired' };
    if (entry.state === 'resolved') {
      return { result: 'already-resolved', outcome: entry.clarificationOutcome! };
    }
    const outcome: ClarificationOutcome =
      action === 'submit'
        ? { kind: 'submit', selected: [...selected] }
        : { kind: 'reject', reason: 'user' };
    this.resolveClarificationEntry(entry, outcome);
    this.deps.onLog?.(
      `clarification ${action === 'submit' ? '已提交' : '被跳过'}：${clarificationId}`,
    );
    return { result: 'settled', outcome };
  }

  drain(): void {
    for (const entry of this.pending.values()) {
      if (entry.state !== 'waiting') continue;
      if (entry.clarificationResolve) {
        this.resolveClarificationEntry(entry, { kind: 'reject', reason: 'aborted' });
        this.deps.onLog?.(`clarification 因中断收尾（${entry.payload.interaction_id}）`);
        continue;
      }
      this.resolveEntry(entry, { kind: 'reject', reason: 'aborted' });
      this.deps.onLog?.(
        `interaction 因中断收尾：${entry.payload.tool_name}（${entry.payload.interaction_id}）`,
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    this.drain();
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.pending.clear();
    this.flushWaiters();
  }

  /** 工具类挂起快照；澄清类挂起**不在其中**（两类弹窗互斥） */
  snapshot(): InteractionSnapshot | null {
    for (const entry of this.pending.values()) {
      if (entry.state !== 'waiting') continue;
      if (entry.payload.clarification) continue;
      const elapsed = Math.floor((this.now() - entry.createdAt) / 1000);
      return {
        ...entry.payload,
        remaining_seconds: Math.max(0, entry.payload.timeout_seconds - elapsed),
      };
    }
    return null;
  }

  /** 澄清类挂起快照；工具类挂起**不在其中** */
  clarificationSnapshot(): ClarificationSnapshot | null {
    for (const entry of this.pending.values()) {
      if (entry.state !== 'waiting') continue;
      const clarification = entry.payload.clarification;
      if (!clarification) continue;
      const elapsed = Math.floor((this.now() - entry.createdAt) / 1000);
      return {
        ...clarification,
        remaining_seconds: Math.max(0, clarification.timeout_seconds - elapsed),
      };
    }
    return null;
  }

  waitingCount(): number {
    let n = 0;
    for (const entry of this.pending.values()) {
      if (entry.state === 'waiting') n++;
    }
    return n;
  }

  pendingOf(
    interactionId: string,
  ): { state: 'waiting' | 'resolved' | 'expired'; payload: InteractionRequestPayload } | null {
    const entry = this.pending.get(interactionId);
    if (!entry) return null;
    return { state: entry.state, payload: entry.payload };
  }

  private expire(interactionId: string): void {
    const entry = this.pending.get(interactionId);
    if (!entry || entry.state !== 'waiting') return;
    if (entry.clarificationResolve) {
      entry.state = 'expired';
      entry.clarificationOutcome = { kind: 'expired' };
      this.finishEntry(entry);
      entry.clarificationResolve({ kind: 'expired' });
      this.deps.onLog?.(`clarification 超时过期（${interactionId}）`);
      return;
    }
    entry.state = 'expired';
    entry.outcome = { kind: 'expired' };
    entry.resolve({ kind: 'expired' });
    this.releaseSlot();
    this.deps.onLog?.(`interaction 超时过期：${entry.payload.tool_name}（${interactionId}）`);
  }

  private resolveEntry(entry: PendingEntry, outcome: InteractionOutcome): void {
    entry.state = 'resolved';
    entry.outcome = outcome;
    this.finishEntry(entry);
    entry.resolve(outcome);
  }

  private resolveClarificationEntry(entry: PendingEntry, outcome: ClarificationOutcome): void {
    entry.state = 'resolved';
    entry.clarificationOutcome = outcome;
    this.finishEntry(entry);
    entry.clarificationResolve?.(outcome);
  }

  private finishEntry(entry: PendingEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    this.releaseSlot();
  }

  /** 并发上限：超出则 FIFO 排队，等前一挂起点落定（settle/expire/drain 都释放槽位）。
   *  槽位按**等待中**的数量计——已落定/过期的条目为幂等读留档，不占槽位。 */
  private async acquireSlot(): Promise<void> {
    while (this.waitingSize() >= this.maxPending) {
      this.deps.onLog?.('interaction 达并发上限，排队等待');
      await new Promise<void>((release) => {
        this.waiters.push(release);
      });
    }
  }

  private waitingSize(): number {
    let n = 0;
    for (const entry of this.pending.values()) {
      if (entry.state === 'waiting') n++;
    }
    return n;
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    next?.();
  }

  private flushWaiters(): void {
    while (this.waiters.length > 0) {
      this.waiters.shift()!();
    }
  }
}

function extractRequired(schema: Record<string, unknown>): string[] {
  const required = schema.required;
  return Array.isArray(required) ? required.filter((r): r is string => typeof r === 'string') : [];
}
