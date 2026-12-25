import fs from 'node:fs';
import path from 'node:path';

/** 017 产物文件名（与平台侧 `TERM_MAPPING_FILE` 同名，改名必须两侧同改） */
export const TERM_MAPPING_FILE = 'term_mapping.json';

export interface TermTableLoadResult {
  table: Record<string, string>;
  /** 降级原因（缺文件不算降级；坏 JSON / 结构非法才算） */
  warnings: string[];
  files: number;
}

interface CacheEntry {
  statKey: string;
  result: TermTableLoadResult;
}

/** 按绝对路径缓存；上限防止数字人数量很大时无限增长（Map 插入序做 LRU） */
const MAX_CACHE_ENTRIES = 200;
const cache = new Map<string, CacheEntry>();

/** 清空术语表缓存（单测隔离用） */
export function clearTermTableCache(): void {
  cache.clear();
}

/**
 * 读取数字人的合并术语表。
 *
 * 部署期平台已把该数字人全部关联本体的术语映射合并为单张表
 * （`ontology/term_mapping.json`，同名 key 的值在部署期用 `；` 合并），
 * 运行侧只读该文件、不再扫描/合并单本体字典，也不回写。
 *
 * 按文件 stat（dev/ino/mtimeNs/size）缓存：每次只做一次 statSync，未变化时
 * 直接返回缓存结果，避免每次发送预检都 readFileSync + JSON.parse。
 * 坏文件只跳过并记 warning——术语表是增强件，读不出来不能影响对话。
 */
export function loadTermTable(agentPath: string): TermTableLoadResult {
  const file = path.join(agentPath, 'ontology', TERM_MAPPING_FILE);

  let statKey: string;
  try {
    const stat = fs.statSync(file, { bigint: true });
    statKey = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.size}`;
  } catch {
    cache.delete(file);
    return emptyResult();
  }

  const cached = cache.get(file);
  if (cached !== undefined && cached.statKey === statKey) {
    // 命中后移到队尾（最近使用）
    cache.delete(file);
    cache.set(file, cached);
    return cached.result;
  }

  const result = readFileTable(file);
  if (result === null) {
    // stat 与读取之间文件被删除或不可读：按无字典降级，不缓存
    cache.delete(file);
    return emptyResult();
  }

  cache.delete(file);
  cache.set(file, { statKey, result });
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return result;
}

function emptyResult(): TermTableLoadResult {
  return { table: {}, warnings: [], files: 0 };
}

/** 读合并字典文件；读取失败 → `null`；内容非法 → 空表 + warning */
function readFileTable(file: string): TermTableLoadResult | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // 文件不存在 / 不可读：该数字人没有术语字典，属正常形态
  }
  const warnings: string[] = [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      warnings.push(`${file} 不是对象，已跳过`);
      return { table: {}, warnings, files: 0 };
    }
    const table: Record<string, string> = {};
    for (const [term, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && term !== '' && value !== '') table[term] = value;
    }
    return { table, warnings, files: 1 };
  } catch (err) {
    warnings.push(`${file} 不是合法 JSON：${(err as Error).message}`);
    return { table: {}, warnings, files: 0 };
  }
}
