import type { HistoryMessage } from '../types.js';
import { InteractionGate } from './interaction-gate.js';
import { TailCapture } from './next-actions-tail.js';
import type { RunState, SsePayload } from './run-events.js';

export interface Run {
  readonly threadId: string;
  readonly state: RunState;
  subscribe(cb: (e: SsePayload) => void): () => void;
  stop(): void;
  readonly settled: Promise<void>;
}

export class RunImpl implements Run {
  state: RunState = 'running';

  /**
   * 是否已进入**终态**（终态事件已发或正在发）。
   *
   * 为什么不用 `state !== 'running'`：`draining` 是关机时的**非终态**中间态，
   * 用它判断会把「正在收尾的 run」当成「已收尾」，导致该 run 随后抛异常时
   * 既不 emit error 也不落库 —— 两个终态都不发，SSE 一直挂着。
   */
  hasTerminalState(): boolean {
    return this.state === 'done' || this.state === 'aborted' || this.state === 'error';
  }
  readonly controller = new AbortController();
  buffer = '';
  settled!: Promise<void>;
  /** 开跑时刻：配额/取实例/MCP 就绪**之后**才打点，故日志里的「耗时」都不含准备阶段 */
  startedAt = 0;
  /** 本轮关联键（请求进入时由路由层生成）；空串 = 非请求触发的轮次 */
  turnId = '';
  /** 请求进入时刻（本轮 T0）；0 = 上游未测，`t_prepare_ms` 记 0 */
  requestStartedAt = 0;
  /**
   * 本轮 assistant 消息 id：**启动时生成**（而非收尾时）。
   *
   * 工具事件行要带它做归属（前端据此把工具卡片挂到对应气泡），
   * 而工具调用发生在收尾之前，所以 id 必须提前存在。
   */
  assistantMessageId = '';
  /**
   * 034：本轮 user 行（开跑时定稿，`id`/`ts` 此后不再变化）。
   *
   * 写入先行后 user 行由 `startRun` 落盘，收尾只写 assistant；
   * 收尾事件里的 `user_message_id` / `user_message_ts` 必须取自这一份。
   */
  userRecord: HistoryMessage = { role: 'user', content: '' };
  /** 034：user 行落盘结果；`false` 时由收尾补写，不阻断本轮 */
  userPersisted: Promise<boolean> = Promise.resolve(true);
  readonly toolCalls = new Map<
    string,
    { name: string; label?: string; startedAt: string; startedAtMs: number }
  >();
  modelId?: string;
  readonly calledTools = new Set<string>();
  /**
   * 007 修订（Tail Protocol）：回答流尾部块捕获状态机。
   *
   * content 增量在 `consume` 里先过它再下发——命中 `<next_actions>` 后的增量
   * 只进缓冲不下发（用户不可见），轮末由 `run-finalize` 解析成卡片随 `done` 直推。
   */
  readonly tailCapture = new TailCapture();
  nextActionsTail = '';
  readonly gate = new InteractionGate({
    onCreated: (payload) => {
      // 澄清挂起走独立事件；工具确认的负载与字段一字不变
      if (payload.clarification) {
        this.emit({ type: 'intent_clarification_request', data: payload.clarification });
        return;
      }
      this.emit({ type: 'interaction_request', data: payload });
    },
    onLog: (message) => this.logInteraction?.(message),
  });
  private readonly subs = new Set<(e: SsePayload) => void>();
  private logInteraction: ((message: string) => void) | undefined;

  constructor(
    readonly threadId: string,
    readonly userId: string,
    readonly agentName: string,
    onLog?: (message: string) => void,
  ) {
    this.logInteraction = onLog;
  }

  subscribe(cb: (e: SsePayload) => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  emit(e: SsePayload): void {
    for (const cb of [...this.subs]) {
      try {
        cb(e);
      } catch {
        // 单个订阅者异常不阻断其他订阅者
      }
    }
  }

  stop(): void {
    this.controller.abort();
    this.gate.drain();
  }
}
