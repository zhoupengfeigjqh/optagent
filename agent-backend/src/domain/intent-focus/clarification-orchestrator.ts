/**
 * 意图聚焦的澄清阶段编排（2026-12-01）。
 *
 * 四步：发起挂起 → 等待落定 → 选择并入 → 计时暂停。
 *
 * 挂起闸门以参数注入：本模块不依赖 `run-manager` 与 HTTP 层——
 * 挂起怎么做、怎么落定由调用方决定，编排只管"什么时候问、问了怎么办"。
 */
import {
  CLARIFICATION_TIMEOUT_SECONDS,
  CLARIFICATION_TITLE,
  type ClarificationOption,
} from '../clarification.js';
import type { ClarificationOutcome, ClarificationRequestInput } from '../interaction-gate.js';
import {
  buildClarificationOptions,
  clarificationNeeded,
  selectOfferedCandidates,
  type ClarificationCandidateInput,
  type ClarificationCandidateRecord,
} from './clarification.js';
import type { FocusLayers } from './types.js';

export interface ClarificationStageDeps {
  /** 挂起闸门（注入）；缺省 = 澄清不可用，不发起挂起 */
  gate?: {
    requestClarification(input: ClarificationRequestInput): Promise<ClarificationOutcome>;
  };
  now?: () => number;
  timeoutSeconds?: number;
}

export interface ClarificationStageResult {
  /** 是否发起了澄清（未触发 / 无候选为 false） */
  triggered: boolean;
  /** 结局；异常降级时为 null */
  outcome: ClarificationOutcome | null;
  /** 下发给前端的候选（wire 形状） */
  candidates: ClarificationOption[];
  /** 同一批候选的留档形状（数据层全量字段） */
  recordCandidates: ClarificationCandidateRecord[];
  /** 用户选中的候选 id */
  selectedIds: string[];
  /** 挂起耗时（毫秒） */
  waitMs: number;
  /** 用户停留时长（毫秒）；聚焦预算按它暂停 */
  pausedMs: number;
}

export interface ClarificationStageInput {
  /** 当前三层结果（澄清判据的输入） */
  layers: FocusLayers;
  /** 已判分条目（行为 + 函数） */
  candidates: readonly ClarificationCandidateInput[];
}

/**
 * 澄清阶段。
 *
 * 任何异常都降级为「不澄清、按只有领域层继续」——澄清是增强，不是本轮的前提。
 */
export async function runClarificationStage(
  input: ClarificationStageInput,
  deps: ClarificationStageDeps,
): Promise<ClarificationStageResult> {
  const now = deps.now ?? Date.now;
  const idle: ClarificationStageResult = {
    triggered: false,
    outcome: null,
    candidates: [],
    recordCandidates: [],
    selectedIds: [],
    waitMs: 0,
    pausedMs: 0,
  };
  if (!clarificationNeeded(input.layers)) return idle;
  if (!deps.gate) return idle;

  const candidates = buildClarificationOptions(input.candidates);
  if (candidates.length === 0) return idle;
  const recordCandidates = selectOfferedCandidates(input.candidates, candidates);

  const startedAt = now();
  try {
    const outcome = await deps.gate.requestClarification({
      options: candidates,
      minSelect: 1,
      allowSkip: true,
      title: CLARIFICATION_TITLE,
      timeoutSeconds: deps.timeoutSeconds ?? CLARIFICATION_TIMEOUT_SECONDS,
    });
    const pausedMs = Math.max(0, now() - startedAt);
    return {
      triggered: true,
      outcome,
      candidates,
      recordCandidates,
      selectedIds: outcome.kind === 'submit' ? outcome.selected : [],
      waitMs: pausedMs,
      pausedMs,
    };
  } catch {
    const pausedMs = Math.max(0, now() - startedAt);
    return {
      triggered: true,
      outcome: null,
      candidates,
      recordCandidates,
      selectedIds: [],
      waitMs: pausedMs,
      pausedMs,
    };
  }
}