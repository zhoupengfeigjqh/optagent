import { domainKeyOf } from './layers.js';
import type { FocusPath } from './paths.js';
import type { FocusDomain, FocusLayers, FocusObject } from './types.js';

export const MAX_PROMPT_CHARS = 4000;

/** 阶数 → 提示总长度上限：越深的发散允许越长的上下文（4000 / 5000 / 6000） */
export function maxPromptChars(depth: number): number {
  if (depth <= 0) return MAX_PROMPT_CHARS;
  return depth === 1 ? 5000 : 6000;
}

export const PROMPT_PREFIX = '［聚焦参考］以下为背景知识，不是工具清单；工具调用仍以工具清单为准。';

export interface ComposeOptions {
  paths?: readonly FocusPath[];
  /** 总长度上限；缺省按阶数 0 的 4000（调用方负责按阶数传入） */
  maxChars?: number;
}

export interface ComposedPrompt {
  prompt: string;
  /** 是否因长度上限发生过截断 */
  truncated: boolean;
}

/** 行为行的裁剪类别：取数行为先丢，直接命中最后丢（FR-035） */
type BehaviorKind = 'auto' | 'concept_query';

interface BehaviorEntry {
  text: string;
  kind: BehaviorKind;
  /** 读写类别；本体未声明时按只读 */
  opType: 'command' | 'query' | null;
  ontologyId: string;
  name: string;
}

interface FunctionEntry {
  text: string;
  ontologyId: string;
  name: string;
  /** 关联对象的人读名（FR-030） */
  objectTitles: string[];
}

interface ObjectBlock {
  object: FocusObject;
  writes: BehaviorEntry[];
  reads: BehaviorEntry[];
  functions: FunctionEntry[];
}

interface DomainBlock {
  domain: FocusDomain;
  objects: ObjectBlock[];
  /** 无对象的行为直接挂在领域下（FR-029） */
  writes: BehaviorEntry[];
  reads: BehaviorEntry[];
  functions: FunctionEntry[];
}

interface PathLine {
  text: string;
  behaviorKey: string;
  hop: number;
  deadEnd: boolean;
  score: number;
  order: number;
}

export function composeFocusPrompt(
  layers: FocusLayers,
  options: ComposeOptions = {},
): ComposedPrompt {
  const blocks = buildBlocks(layers);
  if (blocks.length === 0) return { prompt: '', truncated: false };
// __P1__



  const paths = new Map<string, PathLine[]>();
  (options.paths ?? []).forEach((path, order) => {
    const key = domainKeyOfPath(path);
    const lines = paths.get(key) ?? [];
    lines.push({
      text: renderPath(path),
      behaviorKey: `${path.ontologyId}\u0000${path.behavior.name}`,
      hop: path.hop,
      deadEnd: path.toBehavior === null,
      score: path.score ?? 0,
      order,
    });
    paths.set(key, lines);
  });

  const maxChars = options.maxChars ?? MAX_PROMPT_CHARS;
  let prompt = render(blocks, paths);
  let truncated = false;
  while (prompt.length > maxChars) {
    if (
      !dropWorstPathLine(paths) &&
      !dropQueryLine(blocks) &&
      !dropFunctionLine(blocks) &&
      !dropDirectBehaviorLine(blocks)
    ) {
      break;
    }
    truncated = true;
    prompt = render(blocks, paths);
  }

  return { prompt, truncated };
}

function render(blocks: readonly DomainBlock[], paths: ReadonlyMap<string, PathLine[]>): string {
  const rendered = blocks.map((block) =>
    renderDomain(block, paths.get(domainKeyOf(block.domain)) ?? []),
  );
  return `${PROMPT_PREFIX}\n${rendered.join('\n\n')}`;
}

function renderDomain(block: DomainBlock, paths: readonly PathLine[]): string {
  const sections: string[] = [renderDomainTitle(block.domain)];

  for (const object of block.objects) {
    const lines: string[] = [`对象 ${object.object.title}（${object.object.name}）`];
    if (object.writes.length > 0) {
      lines.push(`· 写行为：${object.writes.map((entry) => entry.text).join('、')}`);
    }
    if (object.reads.length > 0) {
      lines.push(`· 读行为：${object.reads.map((entry) => entry.text).join('、')}`);
    }
    for (const fn of object.functions) lines.push(renderFunctionLine(fn));
    sections.push(lines.join('\n'));
  }

  if (block.writes.length > 0) {
    sections.push(`· 写行为：${block.writes.map((entry) => entry.text).join('、')}`);
  }
  if (block.reads.length > 0) {
    sections.push(`· 读行为：${block.reads.map((entry) => entry.text).join('、')}`);
  }
  for (const fn of block.functions) sections.push(renderFunctionLine(fn));

  if (paths.length > 0) {
    const hops = paths.reduce((max, path) => Math.max(max, path.hop), 0);
    sections.push(
      [`图路径（上游 ${hops} 跳；→/← 为本体边方向，按从左到右即本轮路径）`, ...paths.map((path) => path.text)].join('\n'),
    );
  }

  return sections.join('\n\n');
}

function renderFunctionLine(fn: FunctionEntry): string {
  const suffix = fn.objectTitles.length === 0 ? '' : `（对象：${fn.objectTitles.join('、')}）`;
  return `· 函数：${fn.text}${suffix}`;
}

function renderDomainTitle(domain: FocusDomain): string {
  if (!domain.isOntology || domain.ontologyId === null) {
    return `技能 ${clean(domain.skillName)}（非本体技能）`;
  }
  const id = clean(domain.ontologyId);
  const name = domain.ontologyName === null ? '' : clean(domain.ontologyName);
  const ontology = name === '' ? `本体（ontology_id=${id}）` : `本体 ${name}（ontology_id=${id}）`;
  return `技能 ${clean(domain.skillName)} → ${ontology}`;
}

export function renderPath(path: FocusPath): string {
  const behavior = label(path.behavior.title, path.behavior.name);
  const relation = clean(path.relation.title || path.relation.name);
  const edge = path.readability === 'forward' ? `—〔${relation}〕→` : `←〔${relation}〕—`;
  const tail =
    path.toBehavior === null
      ? '→（无可用行为）'
      : `→ ${label(path.toBehavior.title, path.toBehavior.name)}`;
  return `${behavior} @${clean(path.fromConcept.name)} ${edge} ${clean(path.toConcept.name)} ${tail}`;
}

function dropWorstPathLine(paths: Map<string, PathLine[]>): boolean {
  let victim: { key: string; index: number; rank: number[] } | null = null;

  for (const [key, lines] of paths) {
    const protectedCounts = new Map<string, number>();
    for (const line of lines) {
      if (line.hop !== 1) continue;
      protectedCounts.set(line.behaviorKey, (protectedCounts.get(line.behaviorKey) ?? 0) + 1);
    }
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.hop === 1 && (protectedCounts.get(line.behaviorKey) ?? 0) <= 1) continue;
      const rank = [line.deadEnd ? 0 : 1, -line.hop, line.score, -line.order];
      if (victim === null || compareRank(rank, victim.rank) < 0) victim = { key, index, rank };
    }
  }

  if (victim === null) return false;
  paths.get(victim.key)!.splice(victim.index, 1);
  return true;
}

/** 丢一条取数行为行（从尾部）；取数行为可能落在写组也可能落在读组 */
function dropQueryLine(blocks: readonly DomainBlock[]): boolean {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    for (const object of block.objects) {
      const write = object.writes.findIndex((entry) => entry.kind === 'concept_query');
      if (write >= 0) {
        object.writes.splice(write, 1);
        return true;
      }
      const read = object.reads.findIndex((entry) => entry.kind === 'concept_query');
      if (read >= 0) {
        object.reads.splice(read, 1);
        return true;
      }
    }
    const write = block.writes.findIndex((entry) => entry.kind === 'concept_query');
    if (write >= 0) {
      block.writes.splice(write, 1);
      return true;
    }
    const read = block.reads.findIndex((entry) => entry.kind === 'concept_query');
    if (read >= 0) {
      block.reads.splice(read, 1);
      return true;
    }
  }
  return false;
}

/** 丢一个函数条目：按名称全量摘除，跨对象挂载不留残条 */
function dropFunctionLine(blocks: readonly DomainBlock[]): boolean {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    for (const object of block.objects) {
      const last = object.functions.pop();
      if (last !== undefined) {
        removeFunctionEverywhere(blocks, last);
        return true;
      }
    }
    const last = block.functions.pop();
    if (last !== undefined) {
      removeFunctionEverywhere(blocks, last);
      return true;
    }
  }
  return false;
}

function removeFunctionEverywhere(blocks: readonly DomainBlock[], fn: FunctionEntry): void {
  for (const block of blocks) {
    block.functions = block.functions.filter((entry) => entry.name !== fn.name);
    for (const object of block.objects) {
      object.functions = object.functions.filter((entry) => entry.name !== fn.name);
    }
  }
}

/** 丢一条直接命中行为行（最后才丢，FR-035） */
function dropDirectBehaviorLine(blocks: readonly DomainBlock[]): boolean {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    for (const object of block.objects) {
      const write = object.writes.findIndex((entry) => entry.kind === 'auto');
      if (write >= 0) {
        object.writes.splice(write, 1);
        return true;
      }
      const read = object.reads.findIndex((entry) => entry.kind === 'auto');
      if (read >= 0) {
        object.reads.splice(read, 1);
        return true;
      }
    }
    const write = block.writes.findIndex((entry) => entry.kind === 'auto');
    if (write >= 0) {
      block.writes.splice(write, 1);
      return true;
    }
    const read = block.reads.findIndex((entry) => entry.kind === 'auto');
    if (read >= 0) {
      block.reads.splice(read, 1);
      return true;
    }
  }
  return false;
}

function compareRank(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < left.length; index += 1) {
    const diff = left[index]! - right[index]!;
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 三层结果 → 渲染块。
 *
 * 归属判定（功能挂哪个对象）只在这里做一次；渲染阶段不再回看本体。
 */
function buildBlocks(layers: FocusLayers): DomainBlock[] {
  const blocks: DomainBlock[] = [];

  for (const domain of layers.domains) {
    const key = domainKeyOf(domain);
    const block: DomainBlock = {
      domain,
      objects: layers.objects
        .filter((object) => object.domainKey === key)
        .map((object) => ({ object, writes: [], reads: [], functions: [] })),
      writes: [],
      reads: [],
      functions: [],
    };
    const objectOf = (name: string): ObjectBlock | undefined =>
      block.objects.find((entry) => entry.object.name === name);
    const capabilities = layers.capabilities.filter((entry) => entry.domainKey === key);

    for (const capability of capabilities) {
      if (capability.kind === 'behavior') {
        const entry: BehaviorEntry = {
          text: label(capability.title, capability.name),
          kind: capability.source === 'concept_query' ? 'concept_query' : 'auto',
          opType: capability.opType,
          ontologyId: capability.ontologyId,
          name: capability.name,
        };
        const owner =
          capability.objectNames[0] === undefined ? undefined : objectOf(capability.objectNames[0]);
        const target = owner ?? block;
        if (entry.opType === 'command') target.writes.push(entry);
        else target.reads.push(entry);
        continue;
      }

      const entry: FunctionEntry = {
        text: label(capability.title, capability.name),
        ontologyId: capability.ontologyId,
        name: capability.name,
        objectTitles: capability.objectNames
          .map((name) => objectOf(name)?.object.title)
          .filter((title): title is string => title !== undefined),
      };
      if (capability.objectNames.length === 0) {
        block.functions.push(entry);
        continue;
      }
      for (const name of capability.objectNames) {
        objectOf(name)?.functions.push(entry);
      }
    }

    blocks.push(block);
  }

  return blocks;
}

function domainKeyOfPath(path: FocusPath): string {
  return path.ontologyId;
}

function label(title: string, name: string): string {
  const cleanTitle = clean(title);
  const cleanName = clean(name);
  if (cleanTitle === '' || cleanTitle === cleanName) return cleanName;
  return `${cleanTitle} ${cleanName}`;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
