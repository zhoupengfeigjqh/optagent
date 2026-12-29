/**
 * LLM / 非 LLM 两条聚焦链路共用的上游准备、改写入口与空结果。
 *
 * 两条链路的差异只在语义判定阶段（Laya 逐候选判分 vs LLM 选择）；
 * 读头部、建候选、跑改写这三段前置流程完全一致，统一收口在此。
 */
import type { IntentFocusConfig } from '../../config.js';
import { agentDir } from '../dirs.js';
import { loadSkillHeaders, type SkillHeader, type SkillHeaderLoadResult } from '../skill-header.js';
import { buildSkillCandidates, type SkillCandidateResult } from './candidates.js';
import { clampDepth } from './expansion.js';
import { loadOntologyIndex } from './ontology-loader.js';
import { runRewriteStage, toRewriteRecordFields, type RewriteOutcome } from './rewrite.js';
import type { IntentFocusInput, IntentFocusResult, IntentFocusRunnerDeps } from './runner.types.js';
import type { RewriteFocusRecord } from './store.js';
import type { OntologyIndex, SkillCandidate } from './types.js';

/** 统一空态：开关关闭 / 跳过 / 未配置 / 降级 / 无可用能力 */
export const EMPTY_RESULT: IntentFocusResult = {
  prompt: '',
  toolTips: [],
  planEligible: false,
};

export interface FocusSetup {
  headers: SkillHeaderLoadResult;
  index: OntologyIndex;
  warnings: string[];
  skillResult: SkillCandidateResult;
  /** 可聚焦且已绑定本体的技能候选（LLM / 非 LLM 同口径） */
  candidates: SkillCandidate[];
}

export function focusDirAndDepth(
  deps: IntentFocusRunnerDeps,
  input: IntentFocusInput,
): { dir: string; depth: number } {
  return {
    dir: agentDir(deps.root, input.userId, input.agentName),
    depth: clampDepth(deps.getDepth?.(input.userId, input.agentName) ?? 0),
  };
}

export function prepareFocusSetup(dir: string, maxSkills: number): FocusSetup {
  const headers = loadSkillHeaders(dir);
  const index = loadOntologyIndex(dir);
  const warnings = [...headers.warnings, ...index.warnings];
  // 042：两条链路都只聚焦本体技能（非本体技能完全排除）
  const ontologyHeaders = headers.skills.filter(
    (header): header is SkillHeader =>
      header.metadata.ontologyId !== null && header.metadata.ontologyName !== null,
  );
  const skillResult = buildSkillCandidates(ontologyHeaders, index, maxSkills);
  const candidates = skillResult.candidates.filter(
    (candidate) => candidate.isOntologySkill && candidate.matchedOntologies.length > 0,
  );
  return { headers, index, warnings, skillResult, candidates };
}

export interface FocusRewriteResult {
  rewrite: RewriteOutcome;
  rewriteFields: Partial<RewriteFocusRecord>;
  focusState: string;
}

export async function runFocusRewrite(args: {
  deps: IntentFocusRunnerDeps;
  input: IntentFocusInput;
  config: IntentFocusConfig;
  deadline: number;
  now: () => number;
}): Promise<FocusRewriteResult> {
  const { deps, input, config, deadline, now } = args;
  const rewrite = await runRewriteStage(
    {
      config,
      enabled: deps.isRewriteEnabled?.(input.userId, input.agentName) === true,
      ...(deps.rewriteLlm ? { rewriteLlm: deps.rewriteLlm } : {}),
      ...(deps.readHistory ? { readHistory: deps.readHistory } : {}),
      ...(deps.logger ? { logger: deps.logger } : {}),
      now,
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
  return {
    rewrite,
    rewriteFields: toRewriteRecordFields(rewrite),
    focusState: rewrite.state,
  };
}
