/**
 * 聚焦编排的公共类型（runner 对外契约）。
 *
 * 单独成文件：`runner.ts` 只留编排逻辑，类型与实现同处会让文件迅速膨胀。
 * `runner.ts` 重导出这些类型，导入方零改动。
 */
import type { IntentFocusConfig } from '../../config.js';
import type { ModelSelection } from '../../types.js';
import type { DecideClient } from './batch-decider.js';
import type { ClarificationOutcome, ClarificationRequestInput } from '../interaction-gate.js';
import type { ReadHistory, RewriteLlm } from './rewrite.js';
import type { IntentFocusRecordDraft } from './store.js';
import type { FocusToolTip } from './types.js';

export interface IntentFocusResult {
  prompt: string;
  toolTips: FocusToolTip[];
  /**
   * 028（2026-11-29）：本轮是否具备规划资格（本体 skill + 本体行为或函数）。
   *
   * `false` = 无可依附的起点，消费方 MUST 跳过规划；缺席 = 允许（未接入该规则的调用方）。
   * 只认直接命中：上游/下游发散是参考背景，不是本轮可执行的行为。
   */
  planEligible?: boolean;
}

export interface IntentFocusInput {
  userId: string;
  agentName: string;
  threadId: string;
  messageId: string | null;
  userInput: string;
  skip: boolean;
  model?: ModelSelection;
  signal?: AbortSignal;
}

export interface IntentFocusPort {
  judge(input: IntentFocusInput): Promise<IntentFocusResult>;
}

export type IntentFocusClient = DecideClient;

export interface IntentFocusRunnerLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface IntentFocusRunnerDeps {
  root: string;
  /** 缺省 = 判定模型未配置（功能不可用，fail-closed） */
  config?: IntentFocusConfig;
  /** 缺省 = 未装配 → 视为不可用 */
  client?: IntentFocusClient;
  /**
   * 澄清挂起闸门（2026-12-01）：缺省 = 澄清不可用。
   *
   * 澄清是增强而非前提：闸门缺省或抛错时，本轮按「只有领域层」继续，不中断。
   */
  gate?: {
    requestClarification(input: ClarificationRequestInput): Promise<ClarificationOutcome>;
  };
  store?: {
    append(
      userId: string,
      agentName: string,
      threadId: string,
      draft: IntentFocusRecordDraft,
    ): Promise<void>;
  };
  isEnabled: (userId: string, agentName: string) => boolean;
  getDepth?: (userId: string, agentName: string) => number;
  /**
   * 027：输入改写开关（逐次现读）；缺省 = 改写不可用。
   *
   * 调用方（`server-attachments`）已保证"意图聚焦关闭则本开关不生效"，
   * 因此这里只读 `input_rewrite` 一个键即可。
   */
  isRewriteEnabled?: (userId: string, agentName: string) => boolean;
  readHistory?: ReadHistory;
  /** 027：一次性文本生成端口；缺省 = 改写不可用（本轮按原文聚焦） */
  rewriteLlm?: RewriteLlm;
  logger?: IntentFocusRunnerLogger;
  now?: () => number;
}
