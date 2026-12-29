/**
 * 039 意图聚焦 LLM 模式：LLM 聚焦子模块的类型契约。
 *
 * 纯类型与纯函数（不碰网络 / 文件），与 Laya 判定链完全独立。
 */
import type { ModelSelection, UsageInfo } from '../../../types.js';
import type {
  CapabilityDecision,
  ConceptQueryDecision,
  FunctionDecision,
  OntologyDefinition,
  SkillCandidate,
  SkillDecision,
} from '../types.js';

/** 聚焦概念引用（本体 ID + 概念名）；step2 输出与发散/留档共用 */
export interface FocusedConceptRef {
  ontologyId: string;
  name: string;
}

/** step1 语义选中的本体技能（去重后，保持 LLM 返回顺序） */
export interface LlmSkillSelection {
  names: string[];
}

/** step2 语义选中的聚焦概念（去重后，保持 LLM 返回顺序） */
export interface LlmConceptSelection {
  refs: FocusedConceptRef[];
}

/** LLM 聚焦 LLM 调用适配器（与 RewriteLlm 同构；不产生降级，失败抛错） */
export interface FocusLlmRequest {
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** 请求级模型覆盖（本轮所选模型）；缺省用默认模型 */
  model?: ModelSelection;
  timeoutMs: number;
  signal?: AbortSignal;
  /** token 用量回调（上游返回 done.usage 时触发；缺省不统计） */
  onUsage?: (usage: UsageInfo) => void;
}

export interface FocusLlm {
  complete(req: FocusLlmRequest): Promise<string>;
}

/** LLM 模式空结果原因码（写入 `reason`；与 `state.ts` 的 EMPTY_REASON 同源） */
export type LlmEmptyReason =
  | 'llm_no_skill'
  | 'llm_no_concept_candidates'
  | 'llm_no_concept';

/** LLM 模式降级原因码（写入 `reason`；与 `state.ts` 的 LLM_DEGRADED_REASONS 同源） */
export type LlmDegradedReason =
  | 'llm_skill_failed'
  | 'llm_concept_failed'
  | 'llm_bad_json'
  | 'llm_aborted'
  | 'llm_budget_exhausted';

/** LLM 早退（空结果或降级）：不进入下游尾部，由 runner 写早退记录 */
export type LlmFocusEarlyExit =
  | { kind: 'empty'; reason: LlmEmptyReason; message?: string }
  | { kind: 'degraded'; reason: LlmDegradedReason; message?: string };

/** LLM 聚焦成功后的完整选择（交由 runner 共用尾部） */
export interface LlmFocusSelection {
  /** 全部候选本体技能的判定（选中项 `selected: true`、`score: null`） */
  skills: SkillDecision[];
  /** 选中的技能候选（供选本体 / 三层 / 留档复用） */
  selectedSkillCandidates: SkillCandidate[];
  /** 聚焦概念（step2 LLM 顺序） */
  concepts: FocusedConceptRef[];
  /** 直接命中行为（step3 确定性提取；`score: null`） */
  behaviors: CapabilityDecision[];
  /** 直接命中函数（step3 确定性提取；`score: null`） */
  functions: FunctionDecision[];
  /** 由函数关联概念派生的取数行为 */
  conceptQueries: ConceptQueryDecision[];
  /** 只聚焦到概念（行为/函数均为空）时为真，提示词只追加概念对象 */
  conceptOnly: boolean;
  /** 选中的本体（与 selectedSkillCandidates 同源去重） */
  selectedOntologies: OntologyDefinition[];
  warnings: string[];
}

/**
 * 单步 LLM 调用结果（run 内部用，便于早退时保留已完成步骤的数据与降级归类）。
 */
export interface LlmStepOutcome {
  ok: boolean;
  earlyExit?: LlmFocusEarlyExit;
  /** 已完成步骤的部分数据（用于早退记录） */
  skills: SkillDecision[];
  selectedSkillCandidates: SkillCandidate[];
  concepts: FocusedConceptRef[];
  behaviors: CapabilityDecision[];
  functions: FunctionDecision[];
  conceptQueries: ConceptQueryDecision[];
  selectedOntologies: OntologyDefinition[];
  selection?: LlmFocusSelection;
  warnings: string[];
}
