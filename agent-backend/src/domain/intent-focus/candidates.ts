import { MAX_QUESTIONS_PER_BATCH } from './state.js';
import type {
  ConceptCandidate,
  OntologyIndex,
  QuestionMap,
  SkillCandidate,
  SkillDecision,
  SkillHeaderLike,
} from './types.js';

const MAX_DISPLAY_CHARS = 40;

const NOUL_CRITERIA = { true: '需要', false: '不需要' } as const;
const RELEVANCE_CRITERIA = { true: '相关', false: '不相关' } as const;

function noulQuestion(
  instructions: string,
  criteria: { true: string; false: string } = NOUL_CRITERIA,
): QuestionMap[string] {
  return { type: 'noul', instructions, criteria: { ...criteria } };
}

export interface SkillCandidateResult {
  candidates: SkillCandidate[];
  excluded: SkillDecision[];
  truncated: boolean;
}

/**
 * 构造可聚焦技能候选。
 *
 * - 非本体技能：一律可聚焦（只读头部，FR-019）；
 * - 本体技能：`ontology_id` 必须命中至少一个已物化本体才可聚焦；
 * - 命中多个同 ID 本体时全部保留（FR-013），后续能力按本体去重合并。
 */
export function buildSkillCandidates(
  headers: readonly SkillHeaderLike[],
  index: OntologyIndex,
  maxSkills: number,
): SkillCandidateResult {
  const focusable: SkillCandidate[] = [];
  const excluded: SkillDecision[] = [];

  for (const header of headers) {
    const ontologyId = header.metadata.ontologyId;
    const isOntologySkill = ontologyId !== null && header.metadata.ontologyName !== null;
    if (!isOntologySkill) {
      focusable.push({
        qid: '',
        header,
        matchedOntologies: [],
        isOntologySkill: false,
        index: focusable.length,
      });
      continue;
    }

    const matchedOntologies = index.byId.get(ontologyId!) ?? [];
    if (matchedOntologies.length === 0) {
      excluded.push({
        header,
        isOntology: true,
        ontologyId: null,
        score: null,
        selected: false,
        reason: 'no_matching_ontology',
      });
      continue;
    }
    focusable.push({
      qid: '',
      header,
      matchedOntologies,
      isOntologySkill: true,
      index: focusable.length,
    });
  }

  const truncated = focusable.length > maxSkills;
  const sliced = truncated ? focusable.slice(0, maxSkills) : focusable;
  return {
    candidates: sliced.map((candidate, i) => ({ ...candidate, qid: `s${i + 1}`, index: i })),
    excluded,
    truncated,
  };
}

export function buildSkillQuestions(candidates: readonly SkillCandidate[]): QuestionMap {
  const questions: QuestionMap = {};
  for (const candidate of candidates) {
    questions[candidate.qid] = noulQuestion(`需要技能「${trim(candidate.header.description)}」`);
  }
  return questions;
}

/** 已入选本体技能引用的本体 ID；集合去重，顺序仍由 `index.all` 决定。 */
export function selectedOntologyIds(
  selectedSkills: readonly SkillCandidate[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const skill of selectedSkills) {
    if (!skill.isOntologySkill) continue;
    for (const ontology of skill.matchedOntologies) ids.add(ontology.ontologyId);
  }
  return ids;
}

export function batchQuestions(
  candidates: readonly { qid: string }[],
  questions: QuestionMap,
  batchSize: number = MAX_QUESTIONS_PER_BATCH,
): QuestionMap[] {
  const size = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : MAX_QUESTIONS_PER_BATCH;
  const batches: QuestionMap[] = [];
  for (let start = 0; start < candidates.length; start += size) {
    const slice = candidates.slice(start, start + size);
    const batch: QuestionMap = {};
    for (const candidate of slice) {
      const question = questions[candidate.qid];
      if (question) batch[candidate.qid] = question;
    }
    batches.push(batch);
  }
  return batches;
}

export interface ConceptCandidateResult {
  candidates: ConceptCandidate[];
  truncated: boolean;
}

/**
 * 非 LLM（Laya）模式 step2：构造聚焦概念候选。
 *
 * 取自入选本体技能关联本体的 `concepts[]`，按 `(ontologyId, name)` 去重，
 * 顺序由本体索引与本体原序决定；候选上限沿用 `max_capabilities`（96）。
 */
export function buildConceptCandidates(
  selectedSkills: readonly SkillCandidate[],
  index: OntologyIndex,
  maxConcepts: number,
): ConceptCandidateResult {
  const selectedIds = selectedOntologyIds(selectedSkills);
  const ordered = index.all.filter((ontology) => selectedIds.has(ontology.ontologyId));
  const collected: ConceptCandidate[] = [];
  const seen = new Set<string>();
  let order = 0;

  for (const ontology of ordered) {
    for (const concept of ontology.concepts) {
      const key = `${ontology.ontologyId}\u0000${concept.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push({
        qid: '',
        ontologyId: ontology.ontologyId,
        ontologyName: ontology.ontologyName,
        name: concept.name,
        title: concept.title,
        description: concept.description,
        index: order++,
      });
    }
  }

  const truncated = collected.length > maxConcepts;
  const sliced = truncated ? collected.slice(0, maxConcepts) : collected;
  return {
    candidates: sliced.map((candidate, i) => ({ ...candidate, qid: `k${i + 1}` })),
    truncated,
  };
}

/** 概念命题：输入是否与概念相关，题面为「输入与概念『标题：描述』相关」，统一按 40 字截断 */
export function buildConceptQuestions(candidates: readonly ConceptCandidate[]): QuestionMap {
  const questions: QuestionMap = {};
  for (const candidate of candidates) {
    questions[candidate.qid] = noulQuestion(
      `输入与概念「${conceptLabel(candidate)}」相关`,
      RELEVANCE_CRITERIA,
    );
  }
  return questions;
}

function conceptLabel(candidate: ConceptCandidate): string {
  const title = candidate.title.trim() === '' ? candidate.name.trim() : candidate.title.trim();
  const description = candidate.description.trim();
  return trim(description === '' ? title : `${title}：${description}`);
}

function trim(text: string): string {
  const points = Array.from(text);
  return points.length <= MAX_DISPLAY_CHARS ? text : points.slice(0, MAX_DISPLAY_CHARS).join('');
}
