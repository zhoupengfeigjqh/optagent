import { normalizeOpType } from '../ontology-doc.js';
import type {
  ConceptQueryDecision,
  OntologyBehavior,
  OntologyDefinition,
} from './types.js';

const QUERY_OP_TYPE = 'query';

/**
 * 取数行为补全的最小输入。
 *
 * 判定命中的函数（`FunctionDecision`）与澄清选中的函数共用这一份逻辑——
 * 函数只要"关联了哪些对象"就够，不需要判分与序号。
 */
export interface ConceptQuerySource {
  ontologyId: string;
  ontologyName: string | null;
  relatedConcepts: readonly string[];
}

export function resolveConceptQueries(
  sources: readonly ConceptQuerySource[],
  ontologies: readonly OntologyDefinition[],
  directBehaviors: readonly { ontologyId: string; name: string }[] = [],
): ConceptQueryDecision[] {
  if (sources.length === 0) return [];

  const direct = new Set(directBehaviors.map((b) => behaviorKey(b.ontologyId, b.name)));
  const seen = new Set<string>();
  const result: ConceptQueryDecision[] = [];

  for (const source of sources) {
    if (source.relatedConcepts.length === 0) continue;
    const behaviors = queryBehaviorsOf(ontologies, source.ontologyId);

    for (const concept of source.relatedConcepts) {
      for (const behavior of behaviors) {
        if (behavior.concept !== concept) continue;
        const key = behaviorKey(source.ontologyId, behavior.name);
        if (seen.has(key) || direct.has(key)) continue;
        seen.add(key);
        result.push({
          name: behavior.name,
          title: behavior.title,
          ontologyId: source.ontologyId,
          ontologyName: source.ontologyName,
          concept,
          index: behavior.index,
        });
      }
    }
  }

  return result;
}

function queryBehaviorsOf(
  ontologies: readonly OntologyDefinition[],
  ontologyId: string,
): (OntologyBehavior & { index: number })[] {
  const seen = new Set<string>();
  const result: (OntologyBehavior & { index: number })[] = [];
  for (const ontology of ontologies) {
    if (ontology.ontologyId !== ontologyId) continue;
    for (const [index, behavior] of ontology.behaviors.entries()) {
      if (!isQuery(behavior)) continue;
      if (seen.has(behavior.name)) continue;
      seen.add(behavior.name);
      result.push({ ...behavior, index });
    }
  }
  return result;
}

function isQuery(behavior: OntologyBehavior): boolean {
  return normalizeOpType(behavior.opType) === QUERY_OP_TYPE;
}

function behaviorKey(ontologyId: string, name: string): string {
  return `${ontologyId}\u0000${name}`;
}
