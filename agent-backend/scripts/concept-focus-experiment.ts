/**
 * 快速实验：用真实本体概念测试 Laya 概念聚焦（noul）打分效果。
 *
 * 对比两种题面口径：
 * - 旧：需要概念「标题：描述」（criteria 需要/不需要）
 * - 新：输入与概念「标题：描述」相关（criteria 相关/不相关）
 *
 * 运行：
 *   npx tsx --env-file=../.env --env-file=.env.local scripts/concept-focus-experiment.ts
 */
import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { loadConfig } from '../src/config.js';
import {
  buildConceptCandidates,
  buildConceptQuestions,
} from '../src/domain/intent-focus/candidates.js';
import { selectConcepts } from '../src/domain/intent-focus/selection.js';
import type {
  ConceptCandidate,
  OntologyConcept,
  OntologyDefinition,
  OntologyIndex,
  QuestionMap,
  SkillCandidate,
} from '../src/domain/intent-focus/types.js';
import { LayaClient } from '../src/infra/laya-client.js';

const MAX_DISPLAY_CHARS = 40;

interface CaseFile {
  label: string;
  ontologyFile: string;
  inputs: string[];
}

const ROOT = path.resolve(process.cwd(), '..');
const CASES: CaseFile[] = [
  {
    label: '生产调度 / 原材料采购和库存',
    ontologyFile: path.join(
      ROOT,
      'admin-backend/.platform-data/onto_market/生产调度/原材料采购和库存/ontology.yaml',
    ),
    inputs: [
      '高强度钢板的供应商是谁',
      '查询原材料库存低于安全库存的记录',
      '列出所有供应商及其供货能力',
      '客户订单目前发货到哪一步了',
      '帮我订一份外卖',
    ],
  },
  {
    label: '立库 / 设备维护',
    ontologyFile: path.join(
      ROOT,
      'admin-backend/.platform-data/onto_market/立库/设备维护/ontology.yaml',
    ),
    inputs: [
      '堆垛机振动超限可能是什么故障原因',
      '哪些传感器的振动参数超过了正常上限',
      '查询上个月的采购订单汇总',
      '给我讲个笑话',
    ],
  },
];

function readOntology(file: string): OntologyDefinition {
  const raw = YAML.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  const metadata = (raw.metadata ?? {}) as Record<string, unknown>;
  const concepts = ((raw.concepts ?? []) as Record<string, unknown>[]).map(
    (item): OntologyConcept => ({
      name: String(item.name ?? ''),
      title: String(item.title ?? item.name ?? ''),
      description: String(item.description ?? ''),
    }),
  );
  return {
    filePath: file,
    ontologyId: String(metadata.ontology_id ?? ''),
    ontologyName: metadata.ontology_name ? String(metadata.ontology_name) : null,
    scenarioId: null,
    scenarioName: metadata.scenario_name ? String(metadata.scenario_name) : null,
    behaviors: [],
    functions: [],
    concepts,
    relations: [],
  };
}

function buildIndex(ontology: OntologyDefinition): OntologyIndex {
  return {
    all: [ontology],
    byId: new Map([[ontology.ontologyId, [ontology]]]),
    warnings: [],
  };
}

function fakeSkill(ontology: OntologyDefinition): SkillCandidate {
  return {
    qid: 's1',
    header: {
      name: ontology.ontologyName ?? ontology.ontologyId,
      description: '',
      dirName: '',
      metadata: {
        ontologyId: ontology.ontologyId,
        ontologyName: ontology.ontologyName,
        scenarioId: null,
        scenarioName: null,
      },
    },
    matchedOntologies: [ontology],
    isOntologySkill: true,
    index: 0,
  };
}

function labelOf(candidate: ConceptCandidate): string {
  const title = candidate.title.trim() === '' ? candidate.name.trim() : candidate.title.trim();
  const description = candidate.description.trim();
  const text = description === '' ? title : `${title}：${description}`;
  const points = Array.from(text);
  return points.length <= MAX_DISPLAY_CHARS ? text : points.slice(0, MAX_DISPLAY_CHARS).join('');
}

function oldQuestions(candidates: readonly ConceptCandidate[]): QuestionMap {
  const questions: QuestionMap = {};
  for (const candidate of candidates) {
    questions[candidate.qid] = {
      type: 'noul',
      instructions: `需要概念「${labelOf(candidate)}」`,
      criteria: { true: '需要', false: '不需要' },
    };
  }
  return questions;
}

function fmt(score: number | undefined): string {
  return score === undefined || !Number.isFinite(score) ? '   -- ' : score.toFixed(3);
}

async function main(): Promise<void> {
  const config = loadConfig({
    env: process.env,
    configPath: path.resolve(process.cwd(), 'config.yaml'),
  }).intentFocus;
  if (!config) throw new Error('config.yaml 未配置 intent_focus 块');

  const client = new LayaClient({
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    timeoutMs: config.timeoutMs,
  });

  console.log(`Laya: ${config.baseUrl} model=${config.model}`);
  console.log(`概念阈值=${config.ontologyConceptThreshold}，最多入选=${10}，batches=32/批\n`);

  for (const testCase of CASES) {
    const ontology = readOntology(testCase.ontologyFile);
    const index = buildIndex(ontology);
    const { candidates, truncated } = buildConceptCandidates(
      [fakeSkill(ontology)],
      index,
      config.maxCapabilities,
    );
    console.log(`\n################ ${testCase.label} ################`);
    console.log(
      `本体=${ontology.ontologyName} 概念候选=${candidates.length}${truncated ? '（截断）' : ''}`,
    );
    for (const candidate of candidates) {
      console.log(`  ${candidate.qid.padEnd(4)} ${labelOf(candidate)}`);
    }

    for (const input of testCase.inputs) {
      const newQ = buildConceptQuestions(candidates);
      const oldQ = oldQuestions(candidates);
      const t0 = Date.now();
      const [newRes, oldRes] = await Promise.all([
        client.decide(input, newQ, config.timeoutMs),
        client.decide(input, oldQ, config.timeoutMs),
      ]);
      const ms = Date.now() - t0;

      console.log(`\n>>> 输入：${input}  （耗时 ${ms}ms）`);
      if (!newRes.ok) console.log(`    新题面调用失败：${newRes.reason} ${newRes.message}`);
      if (!oldRes.ok) console.log(`    旧题面调用失败：${oldRes.reason} ${oldRes.message}`);

      const newScores = newRes.ok ? newRes.scores : {};
      const oldScores = oldRes.ok ? oldRes.scores : {};
      const rows = candidates
        .map((candidate) => ({
          candidate,
          newScore: newScores[candidate.qid],
          oldScore: oldScores[candidate.qid],
        }))
        .sort((a, b) => (b.newScore ?? -1) - (a.newScore ?? -1));

      for (const row of rows) {
        const hitNew = (row.newScore ?? 0) > config.ontologyConceptThreshold ? '✓' : ' ';
        const hitOld = (row.oldScore ?? 0) > config.ontologyConceptThreshold ? '✓' : ' ';
        console.log(
          `    [${hitOld}]旧=${fmt(row.oldScore)}  [${hitNew}]新=${fmt(row.newScore)}  ${row.candidate.qid} ${labelOf(row.candidate)}`,
        );
      }

      const newSelected = selectConcepts(
        candidates,
        newScores,
        config.ontologyConceptThreshold,
        10,
      );
      const oldSelected = selectConcepts(
        candidates,
        oldScores,
        config.ontologyConceptThreshold,
        10,
      );
      console.log(`    旧题面入选(${oldSelected.length})：${oldSelected.map((c) => c.name).join('、') || '（无）'}`);
      console.log(`    新题面入选(${newSelected.length})：${newSelected.map((c) => c.name).join('、') || '（无）'}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
