import type {
  ConceptCandidate,
  ConceptDecision,
  SkillCandidate,
  SkillDecision,
} from './types.js';

export function selectSkills(
  candidates: readonly SkillCandidate[],
  scores: Readonly<Record<string, number | undefined>>,
  threshold: number,
  maxSelected?: number,
): SkillDecision[] {
  const eligible = candidates.filter((candidate) => {
    const score = scores[candidate.qid];
    return typeof score === 'number' && score > threshold;
  });
  const cap = maxSelected === undefined ? eligible.length : Math.max(0, maxSelected);
  const kept = new Set(
    [...eligible]
      .sort((left, right) => rankByScore(left.index, scores[left.qid], right.index, scores[right.qid]))
      .slice(0, cap)
      .map((candidate) => candidate.qid),
  );
  return candidates.map((candidate) => {
    const score = scores[candidate.qid];
    const eligibleButCapped =
      typeof score === 'number' && score > threshold && !kept.has(candidate.qid);
    return {
      header: candidate.header,
      isOntology: candidate.isOntologySkill,
      ontologyId: candidate.matchedOntologies[0]?.ontologyId ?? null,
      score: typeof score === 'number' ? score : null,
      selected: kept.has(candidate.qid),
      reason: kept.has(candidate.qid)
        ? null
        : eligibleButCapped
          ? 'cap_exceeded'
          : typeof score === 'number'
            ? 'below_threshold'
            : 'missing_score',
    };
  });
}

/**
 * 非 LLM（Laya）模式 step2：概念过阈值筛选。
 *
 * 严格大于阈值；按分数降序、同分按本体原序稳定排序；最多保留 `maxSelected` 个。
 */
export function selectConcepts(
  candidates: readonly ConceptCandidate[],
  scores: Readonly<Record<string, number | undefined>>,
  threshold: number,
  maxSelected: number,
): ConceptDecision[] {
  const eligible = candidates
    .map((candidate) => ({ candidate, score: scores[candidate.qid] }))
    .filter(
      (entry): entry is { candidate: ConceptCandidate; score: number } =>
        typeof entry.score === 'number' && entry.score > threshold,
    )
    .sort((left, right) => rankByScore(left.candidate.index, left.score, right.candidate.index, right.score))
    .slice(0, Math.max(0, maxSelected));
  return eligible.map(({ candidate, score }) => ({
    ontologyId: candidate.ontologyId,
    ontologyName: candidate.ontologyName,
    name: candidate.name,
    title: candidate.title,
    description: candidate.description,
    score,
    index: candidate.index,
  }));
}

function rankByScore(
  leftIndex: number,
  leftScore: number | undefined,
  rightIndex: number,
  rightScore: number | undefined,
): number {
  const left = leftScore ?? Number.NEGATIVE_INFINITY;
  const right = rightScore ?? Number.NEGATIVE_INFINITY;
  if (left !== right) return right - left;
  return leftIndex - rightIndex;
}
