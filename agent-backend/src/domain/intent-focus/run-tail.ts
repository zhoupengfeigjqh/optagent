/**
 * 039：意图聚焦「共用下游尾部」。
 *
 * 非 LLM（Laya）与 LLM 模式在各自判定完成后共用同一套下游：
 * 三层 → （澄清仅非 LLM）→ 发散 → 提示铸造 → 工具提示 / 规划资格。
 * 两种模式的差异只在上游如何产出 `CapabilitySelection` 与 `FocusLayers`。
 */
import {
  expansionStartBehaviors,
  runExpansionStage,
  type ExpansionStageResult,
} from './expansion-stage.js';
import { directConceptEntries, type OntologyIndexView } from './ontology-index.js';
import { composeFocusPrompt, maxPromptChars } from './prompt.js';
import type { ConceptEntry } from './record.js';
import { buildFocusLayers } from './layers.js';
import type {
  CapabilitySelection,
  FocusLayers,
  OntologyDefinition,
  SkillDecision,
} from './types.js';

export interface FocusTailInput {
  /** 澄清合并之后的三层（LLM 模式为 step1~3 之后的三层） */
  layers: FocusLayers;
  selection: CapabilitySelection;
  selectedOntologies: readonly OntologyDefinition[];
  ontologyView: OntologyIndexView;
  depth: number;
}

export interface FocusTailOutput {
  directConcepts: ConceptEntry[];
  expansion: ExpansionStageResult['expansion'];
  focusPaths: ExpansionStageResult['focusPaths'];
  prompt: string;
  promptTruncated: boolean;
  planEligible: boolean;
  warnings: string[];
}

export function runFocusTail(input: FocusTailInput): FocusTailOutput {
  const directConcepts = directConceptEntries(input.selection, input.ontologyView);
  const directBehaviors = expansionStartBehaviors(input.selection.behaviors, input.layers);
  const { expansion, focusPaths } = runExpansionStage({
    behaviors: directBehaviors,
    ontologies: input.selectedOntologies,
    depth: input.depth,
  });
  const composed = composeFocusPrompt(input.layers, {
    paths: focusPaths,
    maxChars: maxPromptChars(input.depth),
  });
  const hasOntologyDomain = input.layers.domains.some((domain) => domain.isOntology);
  const planEligible = hasOntologyDomain && input.layers.capabilities.length > 0;
  return {
    directConcepts,
    expansion,
    focusPaths,
    prompt: composed.prompt,
    promptTruncated: composed.truncated,
    planEligible,
    warnings: expansion.warnings,
  };
}

/** 构建三层（两种模式共用；入参由调用方裁决选中的技能与能力） */
export function buildLlmLayers(
  selection: CapabilitySelection,
  skills: readonly SkillDecision[],
  ontologies: readonly OntologyDefinition[],
  concepts: readonly { ontologyId: string; name: string }[],
): FocusLayers {
  const objectFilter = new Set(
    concepts.map((concept) => `${concept.ontologyId}\u0000${concept.name}`),
  );
  return buildFocusLayers({
    skills: skills.filter((decision) => decision.selected),
    behaviors: selection.behaviors,
    functions: selection.functions,
    conceptQueries: selection.conceptQueries,
    ontologies,
    conceptSeeds: concepts,
    objectFilter,
  });
}

/** 039：step2 聚焦概念 → 记录/提示用的直接命中概念条目（本体顺序与 title 由索引提供） */
export function focusedConceptEntries(
  concepts: readonly { ontologyId: string; name: string }[],
  view: OntologyIndexView,
): ConceptEntry[] {
  const seen = new Set<string>();
  const entries: ConceptEntry[] = [];
  for (const ref of concepts) {
    const key = `${ref.ontologyId}\u0000${ref.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      ontologyId: ref.ontologyId,
      ontologyName: view.ontologyName(ref.ontologyId),
      name: ref.name,
      title: view.conceptTitle(ref.ontologyId, ref.name) ?? ref.name,
      direction: 'self',
      hop: 0,
      viaConcept: null,
    });
  }
  return entries;
}
