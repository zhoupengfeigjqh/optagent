import fs from 'node:fs';
import path from 'node:path';
import type { ClarificationCandidateRecord } from './clarification.js';
import type { IntentFocusDisposition } from './state.js';
import type { BehaviorDirection, ConceptDirection, FocusOrigin } from './types.js';
import {
  DEFAULT_INTENT_FOCUS_MODE,
  normalizeIntentFocusMode,
  type IntentFocusMode,
} from '../focus-mode.js';
import { threadDir } from '../dirs.js';

/** 单线程记录上限：字节 */
export const MAX_RECORD_BYTES = 256 * 1024;
/** 单线程记录上限：行数 */
export const MAX_RECORD_LINES = 200;
export const KEEP_RECORD_LINES = 100;

export interface SkillFocusRecord {
  name: string;
  description: string;
  is_ontology: boolean;
  ontology_id: string | null;
  score: number | null;
  selected: boolean;
  reason: string | null;
}

export interface CapabilityFocusRecord {
  name: string;
  title: string;
  ontology_id: string;
  ontology_name: string | null;
  score: number | null;
  origin: FocusOrigin;
  direction: BehaviorDirection;
  hop: number;
  via_concept: string | null;
  from_concept: string | null;
}

/**
 * 函数留档（2026-11-20）：只写**入选**函数（与行为同口径）。
 *
 * 未入选的函数不落档——记录解释的是"这轮为什么是这些内容"，不是候选明细。
 */
export interface FunctionFocusRecord {
  name: string;
  title: string;
  ontology_id: string;
  ontology_name: string | null;
  /** 判分；039 LLM 模式恒为 `null` */
  score: number | null;
  related_concepts: string[];
}

export interface ConceptFocusRecord {
  name: string;
  title: string;
  ontology_id: string;
  ontology_name: string | null;
  /** 概念恒为判定来源：澄清只作用于行为，不作用于概念 */
  origin: 'judged';
  direction: ConceptDirection;
  hop: number;
  via_concept: string | null;
  via_edges: Array<{ from: string; relation: string }>;
}

export interface RewriteFocusRecord {
  need_rewrite: boolean | null;
  /** 命中的改写关键词（配置项原文）；未命中 / 未判定为 `null` */
  rewrite_keyword: string | null;
  rewrite_query: string;
  rewrite_truncated: boolean;
  /** 改写耗时（毫秒）；未执行为 `null` */
  rewrite_ms: number | null;
  rewrite_history_turns: number;
  rewrite_reason: string | null;
}

/**
 * 改写字段的缺省值（**唯一来源**）。
 *
 * 两处共用：`record.ts` 铸造新记录时逐项兜底；`store.append` 面对调用方
 * 自带的 Partial draft（测试 / 分析工具）时补齐成完整记录——写入端保证
 * "落盘的每一行都有这七个键"，读取端（仅分析与测试）才不必判空。
 */
export const REWRITE_RECORD_DEFAULTS: Readonly<RewriteFocusRecord> = Object.freeze({
  need_rewrite: null,
  rewrite_keyword: null,
  rewrite_query: '',
  rewrite_truncated: false,
  rewrite_ms: null,
  rewrite_history_turns: 0,
  rewrite_reason: null,
});

/** 当前落盘版本；缺省（无该键）= v1 旧 source 形状 */
export const RECORD_SCHEMA_VERSION = 2;

export interface IntentFocusRecord extends RewriteFocusRecord {
  /** 写入端恒为当前版本；读取端把旧行归一化后同样补成当前版本 */
  schema_version: number;
  at: string;
  thread_id: string;
  agent_name: string;
  message_id: string | null;
  seq: number;
  input: string;
  input_truncated: boolean;
  disposition: IntentFocusDisposition;
  reason: string | null;
  /**
   * 039：意图聚焦模式（顶层字段，新写入行恒有）。
   *
   * 旧行缺键 → 读取按 `'non_llm'`（`recordIntentFocusMode` 归一），不回写。
   */
  intent_focus_mode?: IntentFocusMode;
  model: string | null;
  round_ms: number | null;
  candidates: number;
  batches: number;
  truncated: boolean;
  depth: number;
  skills: SkillFocusRecord[];
  /** 019：提示通道的概念（直接命中 + 上游），不设上限 */
  concepts: ConceptFocusRecord[];
  behaviors: CapabilityFocusRecord[];
  tool_tip_behaviors: CapabilityFocusRecord[];
  functions: FunctionFocusRecord[];
  prompt: string;
  prompt_truncated: boolean;
  warnings: string[];
  error: string | null;
  /** 031：三层聚焦快照（可选；缺省即不写该键，旧行天然兼容） */
  layers?: FocusLayersRecord;
  /** 031：澄清留痕（可选；缺省即不写该键，旧行天然兼容） */
  clarification?: ClarificationFocusRecord;
}

/** 031：三层快照的留档形状（只写不读） */
export interface FocusLayersRecord {
  domains: FocusDomainRecord[];
  objects: FocusObjectRecord[];
  capabilities: FocusCapabilityRecord[];
}

export interface FocusDomainRecord {
  skill_name: string;
  is_ontology: boolean;
  ontology_id: string | null;
  ontology_name: string | null;
  score: number | null;
  order: number;
}

export interface FocusObjectRecord {
  name: string;
  title: string;
  ontology_id: string;
  domain_key: string;
}

export interface FocusCapabilityRecord {
  name: string;
  title: string;
  kind: 'behavior' | 'function';
  op_type: 'command' | 'query' | null;
  ontology_id: string;
  domain_key: string;
  score: number | null;
  object_names: string[];
  origin: FocusOrigin;
}

/** 031：澄清留痕的六个字段 */
export interface ClarificationFocusRecord {
  triggered: boolean;
  outcome: 'selected' | 'skipped' | 'expired' | 'aborted';
  candidate_count: number;
  candidates: ClarificationCandidateRecord[];
  selected: string[];
  wait_ms: number;
}

export type IntentFocusRecordDraft = Omit<
  IntentFocusRecord,
  'at' | 'seq' | 'schema_version' | keyof RewriteFocusRecord
> & { at?: string } & Partial<RewriteFocusRecord>;

/** 039：读取侧记录模式（缺键 / 非法值归一为 `'non_llm'`；不回写） */
export function recordIntentFocusMode(
  record: Pick<IntentFocusRecord, 'intent_focus_mode'>,
): IntentFocusMode {
  return normalizeIntentFocusMode(record.intent_focus_mode);
}

export interface IntentFocusStoreLogger {
  warn(msg: string): void;
}

/**
 * v1 → v2 归一化：旧行只有 `source`，新形状要 `origin` + `direction`。
 *
 * 只作用于读取返回值，不回写磁盘——旧行保留原样，便于断代与回滚。
 */
export function normalizeRecord(
  value: unknown,
  logger?: IntentFocusStoreLogger,
): IntentFocusRecord {
  const record = value as IntentFocusRecord & { schema_version?: number };
  if (record.schema_version === RECORD_SCHEMA_VERSION) return record;

  const context = `seq=${String(record.seq ?? '?')}`;
  record.behaviors = (record.behaviors ?? []).map((entry) =>
    normalizeCapabilityEntry(entry, logger, `${context}/behaviors`),
  );
  record.tool_tip_behaviors = (record.tool_tip_behaviors ?? []).map((entry) =>
    normalizeCapabilityEntry(entry, logger, `${context}/tool_tip_behaviors`),
  );
  record.concepts = (record.concepts ?? []).map((entry) =>
    normalizeConceptEntry(entry, logger, `${context}/concepts`),
  );
  if (record.layers) {
    record.layers.capabilities = record.layers.capabilities.map((entry) =>
      normalizeLayerEntry(entry, logger, `${context}/layers`),
    );
  }
  record.schema_version = RECORD_SCHEMA_VERSION;
  return record;
}

function normalizeCapabilityEntry(
  entry: CapabilityFocusRecord,
  logger: IntentFocusStoreLogger | undefined,
  context: string,
): CapabilityFocusRecord {
  if (entry.origin) return entry;
  const mapped = mapLegacySource((entry as { source?: unknown }).source, logger, context);
  const next = { ...entry, ...mapped } as CapabilityFocusRecord & { source?: unknown };
  delete next.source;
  return next;
}

function normalizeConceptEntry(
  entry: ConceptFocusRecord,
  logger: IntentFocusStoreLogger | undefined,
  context: string,
): ConceptFocusRecord {
  if (entry.origin) return entry;
  const mapped = mapLegacySource((entry as { source?: unknown }).source, logger, context);
  const next = {
    ...entry,
    origin: 'judged' as const,
    direction: mapped.direction === 'downstream' ? 'self' : mapped.direction,
  } as ConceptFocusRecord & { source?: unknown };
  delete next.source;
  return next;
}

function normalizeLayerEntry(
  entry: FocusCapabilityRecord,
  logger: IntentFocusStoreLogger | undefined,
  context: string,
): FocusCapabilityRecord {
  if (entry.origin) return entry;
  const mapped = mapLegacySource((entry as { source?: unknown }).source, logger, context);
  const next = { ...entry, origin: mapped.origin } as FocusCapabilityRecord & {
    source?: unknown;
  };
  delete next.source;
  return next;
}

/** 旧来源值 → 新双字段；未知值告警后回退 `judged` + `self`，整行保留 */
function mapLegacySource(
  source: unknown,
  logger: IntentFocusStoreLogger | undefined,
  context: string,
): { origin: FocusOrigin; direction: BehaviorDirection } {
  switch (source) {
    case 'direct':
    case 'auto':
      return { origin: 'judged', direction: 'self' };
    case 'concept_query':
      return { origin: 'rule', direction: 'self' };
    case 'clarified':
      return { origin: 'user', direction: 'self' };
    case 'upstream':
      return { origin: 'judged', direction: 'upstream' };
    case 'downstream':
      return { origin: 'judged', direction: 'downstream' };
    default:
      // 宁可留一条可疑记录让人发现，也不要整行消失
      logger?.warn(
        `[intent-focus] 未知来源值「${String(source)}」（${context}），按 judged/self 处理`,
      );
      return { origin: 'judged', direction: 'self' };
  }
}

export class IntentFocusStore {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly nextSeq = new Map<string, number>();

  constructor(
    private readonly root: string,
    private readonly logger?: IntentFocusStoreLogger,
  ) {}

  filePathOf(userId: string, agentName: string, threadId: string): string {
    return path.join(threadDir(this.root, userId, agentName, threadId), 'intent-focus.jsonl');
  }

  append(
    userId: string,
    agentName: string,
    threadId: string,
    draft: IntentFocusRecordDraft,
  ): Promise<void> {
    const key = `${userId}/${agentName}/${threadId}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(() => this.doAppend(userId, agentName, threadId, key, draft));
    this.chains.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }

  readAll(userId: string, agentName: string, threadId: string): IntentFocusRecord[] {
    const file = this.filePathOf(userId, agentName, threadId);
    if (!fs.existsSync(file)) return [];
    const text = fs.readFileSync(file, 'utf8');
    const records: IntentFocusRecord[] = [];
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        records.push(normalizeRecord(JSON.parse(line), this.logger));
      } catch {
        // 坏行跳过：留档文件损坏不得影响任何读取方
      }
    }
    return records;
  }

  private async doAppend(
    userId: string,
    agentName: string,
    threadId: string,
    key: string,
    draft: IntentFocusRecordDraft,
  ): Promise<void> {
    try {
      const file = this.filePathOf(userId, agentName, threadId);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const seq = this.bumpSeq(key, file);
      const record: IntentFocusRecord = {
        ...REWRITE_RECORD_DEFAULTS,
        ...draft,
        intent_focus_mode: draft.intent_focus_mode ?? DEFAULT_INTENT_FOCUS_MODE,
        schema_version: RECORD_SCHEMA_VERSION,
        at: draft.at ?? new Date().toISOString(),
        seq,
      };
      await fs.promises.appendFile(file, `${JSON.stringify(record)}\n`, 'utf8');
      this.compactIfNeeded(file);
    } catch (err) {
      this.logger?.warn(`[intent-focus] 记录写入失败（不影响本轮对话）：${(err as Error).message}`);
    }
  }

  private bumpSeq(key: string, file: string): number {
    const current = this.nextSeq.get(key) ?? this.countLines(file) + 1;
    this.nextSeq.set(key, current + 1);
    return current;
  }

  private countLines(file: string): number {
    if (!fs.existsSync(file)) return 0;
    const text = fs.readFileSync(file, 'utf8');
    let count = 0;
    for (const line of text.split('\n')) if (line.trim().length > 0) count++;
    return count;
  }

  /** 超过上限则重写保留最近 N 条；失败只告警并保留原文件 */
  private compactIfNeeded(file: string): void {
    try {
      const size = fs.statSync(file).size;
      const lines = this.nonEmptyLines(file);
      if (size <= MAX_RECORD_BYTES && lines.length <= MAX_RECORD_LINES) return;
      const keep = lines.slice(-KEEP_RECORD_LINES);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${keep.join('\n')}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      this.logger?.warn(`[intent-focus] 记录整理失败（保留原文件）：${(err as Error).message}`);
    }
  }

  private nonEmptyLines(file: string): string[] {
    const text = fs.readFileSync(file, 'utf8');
    return text.split('\n').filter((line) => line.trim().length > 0);
  }
}
