/**
 * 发散阶段（2026-12-01，从 runner.ts 抽出）。
 *
 * 发散起点 = **直接命中行为**所属对象；用户澄清选中的条目等同直接命中（FR-022），
 * 函数关联概念派生出的取数行为亦为起点（FR-034），因此三者都参与发散。
 * 上下游发散结果不进三层（FR-033），只作为独立图路径段呈现。
 */
import { clampDepth, expandNeighborhood } from './expansion.js';
import { buildFocusPaths } from './paths.js';
import type { FocusPath } from './paths.js';
import type {
  CapabilityDecision,
  ExpansionResult,
  FocusCapabilitySource,
  FocusLayers,
  OntologyDefinition,
} from './types.js';

const EMPTY_EXPANSION: ExpansionResult = {
  upstream: { concepts: [], behaviors: [], directEdges: [] },
  downstream: { concepts: [], behaviors: [], directEdges: [] },
  warnings: [],
  truncated: false,
};

/** 发散起点行为（判定命中 / 澄清选中 / 取数行为共用同一形状） */
export interface DirectBehavior {
  ontologyId: string;
  name: string;
  title: string;
  concept: string | null;
  /** 取数行为无判分 */
  score: number | null;
}

export interface ExpansionStageResult {
  expansion: ExpansionResult;
  focusPaths: FocusPath[];
}

export function runExpansionStage(input: {
  behaviors: readonly DirectBehavior[];
  ontologies: readonly OntologyDefinition[];
  depth: number;
}): ExpansionStageResult {
  const depth = clampDepth(input.depth);
  const expansion =
    depth > 0
      ? expandNeighborhood({
          behaviors: input.behaviors.map((behavior) => ({
            ontologyId: behavior.ontologyId,
            name: behavior.name,
            concept: behavior.concept,
          })),
          ontologies: input.ontologies,
          depth,
        })
      : EMPTY_EXPANSION;

  const focusPaths =
    depth > 0
      ? buildFocusPaths({
          behaviors: input.behaviors.map((behavior) => ({
            ontologyId: behavior.ontologyId,
            name: behavior.name,
            title: behavior.title,
            concept: behavior.concept,
            score: behavior.score,
          })),
          ontologies: input.ontologies,
          expansion,
        })
      : [];

  return { expansion, focusPaths };
}

/**
 * 发散起点全集：判定命中行为 + 取数行为 + 澄清选中行为。
 *
 * 取数行为由函数关联概念派生（FR-034），澄清选中项等同直接命中（FR-022）。
 */
export function expansionStartBehaviors(
  behaviors: readonly CapabilityDecision[],
  layers: FocusLayers,
): DirectBehavior[] {
  return [
    ...behaviors.map((decision) => ({
      ontologyId: decision.ontologyId,
      name: decision.name,
      title: decision.title,
      concept: decision.concept,
      score: decision.score,
    })),
    ...behaviorStarts(layers, 'concept_query'),
    ...behaviorStarts(layers, 'clarified'),
  ];
}

function behaviorStarts(
  layers: FocusLayers,
  source: Exclude<FocusCapabilitySource, 'auto'>,
): DirectBehavior[] {
  return layers.capabilities
    .filter(
      (capability) =>
        capability.source === source &&
        capability.kind === 'behavior' &&
        // 无关联对象即无发散起点（不发散、也不留空概念告警）
        capability.objectNames.length > 0,
    )
    .map((capability) => ({
      ontologyId: capability.ontologyId,
      name: capability.name,
      title: capability.title,
      concept: capability.objectNames[0] ?? null,
      score: capability.score,
    }));
}