/**
 * 意图聚焦侧的澄清候选构造（2026-12-01）。
 *
 * 候选来自**已判分**条目：判分过了但没过阈值的行为 / 函数，
 * 正是"模型原本可能想要、却没敢选"的那部分——所以它们才是澄清的对象。
 */
import type { ClarificationOption } from '../clarification.js';
import type { OntologyIndexView } from './ontology-index.js';
import type { CapabilityCandidate, FocusLayers } from './types.js';

export const CLARIFICATION_MAX_BEHAVIORS = 5;
export const CLARIFICATION_MAX_FUNCTIONS = 5;

/** 一条可澄清的候选项（已判分） */
export interface ClarificationCandidateInput {
  name: string;
  title: string;
  kind: 'behavior' | 'function';
  ontologyId: string;
  ontologyName: string | null;
  score: number | null;
  /** 所属对象（概念标识） */
  objectNames: readonly string[];
  /** 读写类别（仅行为） */
  opType: 'command' | 'query' | null;
}

/**
 * 澄清判据：本体领域 ≥ 1 且**行为集合与函数集合同时为空**（FR-014 的等价表述）。
 *
 * 非本体技能止步于领域层，没有可澄清的条目。
 */
export function clarificationNeeded(layers: FocusLayers): boolean {
  const hasOntologyDomain = layers.domains.some((domain) => domain.isOntology);
  if (!hasOntologyDomain) return false;
  return !layers.capabilities.some(
    (entry) => entry.kind === 'behavior' || entry.kind === 'function',
  );
}

/**
 * 候选构造：得分降序 + 同分保持判分原序；行为取全局前 5、函数取全局前 5，总数 ≤ 10。
 *
 * 得分缺失的条目不进候选——没有分数就没有"更可能"的排序依据。
 */
export function buildClarificationOptions(
  candidates: readonly ClarificationCandidateInput[],
): ClarificationOption[] {
  const scored = candidates
    .map((candidate, order) => ({ candidate, order }))
    .filter((entry) => entry.candidate.score !== null)
    .sort((left, right) => {
      const scoreA = left.candidate.score ?? 0;
      const scoreB = right.candidate.score ?? 0;
      if (scoreA !== scoreB) return scoreB - scoreA;
      return left.order - right.order;
    });

  const behaviors = scored
    .filter((entry) => entry.candidate.kind === 'behavior')
    .slice(0, CLARIFICATION_MAX_BEHAVIORS);
  const functions = scored
    .filter((entry) => entry.candidate.kind === 'function')
    .slice(0, CLARIFICATION_MAX_FUNCTIONS);

  return [...behaviors, ...functions].map(({ candidate }) => toOption(candidate));
}

/** 候选 id：`b:` / `f:` + `ontologyId::name`（一次澄清内唯一） */
export function clarificationCandidateId(candidate: ClarificationCandidateInput): string {
  return `${candidate.kind === 'behavior' ? 'b' : 'f'}:${candidate.ontologyId}::${candidate.name}`;
}

/**
 * 候选的留档形状（数据层全量字段）。
 *
 * 弹窗只渲染 `label`，但类别 / 名称 / 读写 / 本体 / 对象 / 得分 MUST 留在留档里
 * ——事后排障与「哪些没被选中」的复盘都靠它（FR-018 / data-model §3.2）。
 */
export interface ClarificationCandidateRecord {
  id: string;
  kind: 'behavior' | 'function';
  name: string;
  title: string;
  op_type: 'command' | 'query' | null;
  ontology_id: string;
  ontology_name: string | null;
  object_names: string[];
  score: number | null;
}

/** 本轮真正下发的候选（顺序与 options 一致）；未下发的候选不进留档 */
export function selectOfferedCandidates(
  candidates: readonly ClarificationCandidateInput[],
  options: readonly ClarificationOption[],
): ClarificationCandidateRecord[] {
  const byId = new Map(
    candidates.map((candidate) => [clarificationCandidateId(candidate), candidate] as const),
  );
  const records: ClarificationCandidateRecord[] = [];
  for (const option of options) {
    const candidate = byId.get(option.id);
    if (!candidate) continue;
    records.push({
      id: option.id,
      kind: candidate.kind,
      name: candidate.name,
      title: option.label,
      op_type: candidate.opType,
      ontology_id: candidate.ontologyId,
      ontology_name: candidate.ontologyName,
      object_names: [...candidate.objectNames],
      score: candidate.score,
    });
  }
  return records;
}

function toOption(candidate: ClarificationCandidateInput): ClarificationOption {
  const label = candidate.title.trim() === '' ? candidate.name : candidate.title;
  return {
    id: clarificationCandidateId(candidate),
    label,
    description: candidate.name,
    group: candidate.ontologyName,
    tags: [kindTag(candidate), ...candidate.objectNames.map((name) => `对象：${name}`)],
    score: candidate.score,
  };
}

function kindTag(candidate: ClarificationCandidateInput): string {
  if (candidate.kind === 'function') return '函数';
  return candidate.opType === 'command' ? '写行为' : '读行为';
}

/** 由已判分的能力候选装配澄清候选；分数缺失装成 `null`，由候选构造剔除 */
export function buildClarificationCandidates(
  candidates: readonly CapabilityCandidate[],
  scores: Readonly<Record<string, number>>,
  view: OntologyIndexView,
): ClarificationCandidateInput[] {
  return candidates.map((candidate) => ({
    name: candidate.name,
    title: candidate.title,
    kind: candidate.kind,
    ontologyId: candidate.ontologyId,
    ontologyName: candidate.ontologyName,
    score: scores[candidate.qid] ?? null,
    objectNames:
      candidate.kind === 'behavior'
        ? candidate.concept === null
          ? []
          : [candidate.concept]
        : candidate.relatedConcepts,
    opType:
      candidate.kind === 'function'
        ? null
        : view.behavior(candidate.ontologyId, candidate.name)?.opType === 'command'
          ? 'command'
          : 'query',
  }));
}