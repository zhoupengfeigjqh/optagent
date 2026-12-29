import { runLlmMode } from './llm-focus/runner-llm.js';
import { runNonLlmMode } from './non-llm-runner.js';
import { FocusRecordWriter, type RecordTarget } from './run-record.js';
import { FocusOutcomeWriter } from './run-outcomes.js';
import { EMPTY_RESULT } from './run-shared.js';
import type {
  IntentFocusInput,
  IntentFocusPort,
  IntentFocusResult,
  IntentFocusRunnerDeps,
} from './runner.types.js';
import { decideDisposition, prepareState } from './state.js';

export type {
  IntentFocusClient,
  IntentFocusInput,
  IntentFocusPort,
  IntentFocusResult,
  IntentFocusRunnerDeps,
  IntentFocusRunnerLogger,
} from './runner.types.js';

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
    const target: RecordTarget = {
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

    // 042：非 LLM 链路已对齐 LLM 模式（技能 → 概念 → 确定性提取 → 仅概念分支 → 共用尾部）
    return runNonLlmMode(
      { deps: this.deps, outcomes: this.outcomes, now: this.now },
      input,
      prepared.state,
      prepared.truncated,
      startedAt,
      target,
      config,
      client,
    );
  }
}
