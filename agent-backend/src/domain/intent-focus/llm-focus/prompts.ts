/**
 * 039 意图聚焦 LLM 模式：step1（选本体技能）与 step2（选聚焦概念）的提示词与输入载荷。
 *
 * 只做确定性组装：截断（120 码点）、去重、排序由本体索引顺序决定；不含分数与阈值。
 */
import {
  FOCUS_DESCRIPTION_MAX_CHARS,
  FOCUS_MAX_SELECTED_CONCEPTS,
  FOCUS_MAX_SELECTED_SKILLS,
} from '../focus-limits.js';
import type { OntologyDefinition, SkillCandidate } from '../types.js';

/** 概念 title / description 以及技能 description 的截断上限（Unicode 码点） */
export const LLM_FOCUS_DESCRIPTION_MAX_CHARS = FOCUS_DESCRIPTION_MAX_CHARS;

/** step1 最多选中的技能数 */
export const LLM_FOCUS_MAX_SELECTED_SKILLS = FOCUS_MAX_SELECTED_SKILLS;

/** step2 最多选中的概念数 */
export const LLM_FOCUS_MAX_SELECTED_CONCEPTS = FOCUS_MAX_SELECTED_CONCEPTS;

export const SKILL_SYSTEM_PROMPT = `你是意图聚焦助手，只负责判断本轮输入需要哪些本体技能。

输入是一个 JSON 对象：
{"query": "本轮用户输入", "skills": [{"name": "技能名", "description": "技能说明", "ontology_id": "本体标识", "ontology_name": "本体名", "scenario_name": "场景名或 null"}]}

规则：
1. 只根据 query 的语义，判断哪些技能的「能力范围」覆盖本轮要处理的事；只按 description 与 ontology_name 判断，不臆测技能里未写明的能力。
2. 只输出严格 JSON：{"skills": ["技能名"]}，技能名必须从输入列表中原样挑（大小写与字符完全一致）。
3. 最多选 3 个；确实都不相关就输出 {"skills": []}。
4. 若存在明显更相关的技能，不要为了凑数加入弱相关技能。
5. 不输出推理过程、解释、Markdown 代码块或 JSON 之外的任何字符。`;

export const CONCEPT_SYSTEM_PROMPT = `你是意图聚焦助手，只负责判断本轮输入聚焦哪些业务对象（概念）。

输入是一个 JSON 对象：
{"query": "本轮用户输入", "ontologies": [{"ontology_id": "本体标识", "ontology_name": "本体名", "concepts": [{"name": "概念名", "title": "概念中文名", "description": "概念描述"}]}]}

规则：
1. 只根据 query 的语义，在该本体已列出的概念中挑选本轮直接相关的概念；只按 title 与 description 判断。
2. 只输出严格 JSON：{"concepts": [{"ontology_id": "本体标识", "name": "概念名"}]}，必须从输入列表中原样挑（字符完全一致）。
3. 最多选 10 个；确实都不相关就输出 {"concepts": []}。
4. 不输出推理过程、解释、Markdown 代码块或 JSON 之外的任何字符。`;

export interface SkillPromptCandidate {
  name: string;
  description: string;
  ontology_id: string;
  ontology_name: string;
  scenario_name: string | null;
}

export interface ConceptPromptCandidate {
  ontology_id: string;
  ontology_name: string | null;
  name: string;
  title: string;
  description: string;
}

export interface ConceptCandidateGroup {
  ontology_id: string;
  ontology_name: string | null;
  concepts: ConceptPromptCandidate[];
}

export interface SkillPromptPayload {
  query: string;
  skills: SkillPromptCandidate[];
}

export interface ConceptPromptPayload {
  query: string;
  ontologies: Array<{
    ontology_id: string;
    ontology_name: string | null;
    concepts: Array<{ name: string; title: string; description: string }>;
  }>;
}

export interface FocusPromptRequest {
  systemPrompt: string;
  messages: Array<{ role: 'user'; content: string }>;
}

/** 按 Unicode 码点截断（不切坏代理对） */
export function truncateCodePoints(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
}

/** 从可聚焦技能候选中取出本体技能（非本体技能完全排除），保持原顺序 */
export function selectOntologySkillCandidates(
  candidates: readonly SkillCandidate[],
): SkillCandidate[] {
  return candidates.filter(
    (candidate) =>
      candidate.isOntologySkill &&
      candidate.header.metadata.ontologyId !== null &&
      candidate.header.metadata.ontologyName !== null &&
      candidate.matchedOntologies.length > 0,
  );
}

export function buildSkillPromptCandidates(
  candidates: readonly SkillCandidate[],
): SkillPromptCandidate[] {
  const result: SkillPromptCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of selectOntologySkillCandidates(candidates)) {
    const name = candidate.header.name;
    if (seen.has(name)) continue;
    seen.add(name);
    result.push({
      name,
      description: truncateCodePoints(
        candidate.header.description,
        LLM_FOCUS_DESCRIPTION_MAX_CHARS,
      ),
      ontology_id: candidate.header.metadata.ontologyId!,
      ontology_name: candidate.header.metadata.ontologyName!,
      scenario_name: candidate.header.metadata.scenarioName,
    });
  }
  return result;
}

export function buildSkillPromptPayload(
  query: string,
  candidates: readonly SkillCandidate[],
): SkillPromptPayload {
  return { query, skills: buildSkillPromptCandidates(candidates) };
}

/**
 * step2 候选概念分组：按 `ontology_id` 合并去重（同 ID 多本体文件全部纳入），
 * 组顺序 = 本体索引顺序，组内概念保持本体 `concepts[]` 原顺序；
 * `title` / `description` 各按 120 码点截断，`description` 缺失为空串。
 */
export function buildConceptCandidateGroups(
  ontologies: readonly OntologyDefinition[],
): ConceptCandidateGroup[] {
  const groups: ConceptCandidateGroup[] = [];
  const byId = new Map<string, ConceptCandidateGroup>();
  const seen = new Set<string>();
  for (const ontology of ontologies) {
    let group = byId.get(ontology.ontologyId);
    if (!group) {
      group = { ontology_id: ontology.ontologyId, ontology_name: ontology.ontologyName, concepts: [] };
      byId.set(ontology.ontologyId, group);
      groups.push(group);
    }
    for (const concept of ontology.concepts) {
      const key = `${ontology.ontologyId}\u0000${concept.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      group.concepts.push({
        ontology_id: ontology.ontologyId,
        ontology_name: ontology.ontologyName,
        name: concept.name,
        title: truncateCodePoints(concept.title, LLM_FOCUS_DESCRIPTION_MAX_CHARS),
        description: truncateCodePoints(concept.description, LLM_FOCUS_DESCRIPTION_MAX_CHARS),
      });
    }
  }
  return groups;
}

export function buildConceptPromptPayload(
  query: string,
  groups: readonly ConceptCandidateGroup[],
): ConceptPromptPayload {
  return {
    query,
    ontologies: groups.map((group) => ({
      ontology_id: group.ontology_id,
      ontology_name: group.ontology_name,
      concepts: group.concepts.map((concept) => ({
        name: concept.name,
        title: concept.title,
        description: concept.description,
      })),
    })),
  };
}

export function buildSkillFocusRequest(
  query: string,
  candidates: readonly SkillCandidate[],
): FocusPromptRequest {
  return {
    systemPrompt: SKILL_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: JSON.stringify(buildSkillPromptPayload(query, candidates)) }],
  };
}

export function buildConceptFocusRequest(
  query: string,
  groups: readonly ConceptCandidateGroup[],
): FocusPromptRequest {
  return {
    systemPrompt: CONCEPT_SYSTEM_PROMPT,
    messages: [
      { role: 'user', content: JSON.stringify(buildConceptPromptPayload(query, groups)) },
    ],
  };
}
