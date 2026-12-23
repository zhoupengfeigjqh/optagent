/**
 * 039 意图聚焦 LLM 模式：step3 确定性能力提取（不调用 LLM）。
 *
 * 输入是 step2 选中的聚焦概念 + 已选技能关联的本体；
 * 输出直接命中行为、直接命中函数与由函数关联概念派生的取数行为（`score` 恒为 `null`）。
 */
import { resolveConceptQueries } from '../concept-queries.js';
import type {
  CapabilityDecision,
  ConceptQueryDecision,
  FunctionDecision,
  OntologyDefinition,
} from '../types.js';
import type { FocusedConceptRef } from './types.js';

export interface LlmCapabilityExtraction {
  behaviors: CapabilityDecision[];
  functions: FunctionDecision[];
  conceptQueries: ConceptQueryDecision[];
}

export function extractLlmCapabilities(
  concepts: readonly FocusedConceptRef[],
  ontologies: readonly OntologyDefinition[],
): LlmCapabilityExtraction {
  const focusedByOntology = new Map<string, Set<string>>();
  for (const ref of concepts) {
    let set = focusedByOntology.get(ref.ontologyId);
    if (!set) {
      set = new Set<string>();
      focusedByOntology.set(ref.ontologyId, set);
    }
    set.add(ref.name);
  }

  const behaviors: CapabilityDecision[] = [];
  const functions: FunctionDecision[] = [];
  const seenBehaviors = new Set<string>();
  const seenFunctions = new Set<string>();
  let behaviorIndex = 0;
  let functionIndex = 0;

  for (const ontology of ontologies) {
    const focused = focusedByOntology.get(ontology.ontologyId);
    if (!focused || focused.size === 0) continue;

    for (const behavior of ontology.behaviors) {
      if (behavior.concept === null || !focused.has(behavior.concept)) continue;
      const key = `${ontology.ontologyId}\u0000${behavior.name}`;
      if (seenBehaviors.has(key)) continue;
      seenBehaviors.add(key);
      behaviors.push({
        name: behavior.name,
        title: behavior.title,
        ontologyId: ontology.ontologyId,
        ontologyName: ontology.ontologyName,
        concept: behavior.concept,
        score: null,
        index: behaviorIndex++,
      });
    }

    for (const fn of ontology.functions) {
      const hit = fn.relatedConcepts.some(
        (concept) => focused.has(concept),
      );
      if (!hit) continue;
      const key = `${ontology.ontologyId}\u0000${fn.name}`;
      if (seenFunctions.has(key)) continue;
      seenFunctions.add(key);
      functions.push({
        name: fn.name,
        title: fn.title,
        ontologyId: ontology.ontologyId,
        ontologyName: ontology.ontologyName,
        score: null,
        relatedConcepts: [...fn.relatedConcepts],
        index: functionIndex++,
      });
    }
  }

  if (behaviors.length === 0 && functions.length === 0) {
    return { behaviors: [], functions: [], conceptQueries: [] };
  }

  // 取数行为：对直接命中函数的**全部关联概念**按既有 resolveConceptQueries 规则派生
  // （与澄清合并同口径；已直接命中的行为由 resolveConceptQueries 内部去重）
  const sources = functions
    .map((fn) => ({
      ontologyId: fn.ontologyId,
      ontologyName: fn.ontologyName,
      relatedConcepts: fn.relatedConcepts,
    }))
    .filter((source) => source.relatedConcepts.length > 0);

  const conceptQueries = resolveConceptQueries(sources, ontologies, behaviors);

  return { behaviors, functions, conceptQueries };
}
