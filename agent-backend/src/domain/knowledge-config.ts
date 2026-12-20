import type { KnowledgeSearchConfig, KnowledgeSearchMode } from '../types.js';
import { AgentConfigError } from './agent-instance.js';

export const KNOWLEDGE_QUERY_MAX = 1000;
export const KNOWLEDGE_SEARCH_TIMEOUT_MS = 30_000;

const MAX_BASES = 20;
/** 召回数上限，与平台设计态的 1..30 滑块一致（与 bases 数量上限独立） */
const MAX_TOP_K = 30;
const KB_NAME_MAX = 64;
const THRESHOLD_MIN = 0;
const THRESHOLD_MAX = 1;
const SEARCH_MODES: readonly KnowledgeSearchMode[] = ['keyword', 'vector', 'hybrid'];

function parseThreshold(raw: unknown, field: string): number {
  if (
    typeof raw !== 'number' ||
    !Number.isFinite(raw) ||
    raw < THRESHOLD_MIN ||
    raw > THRESHOLD_MAX
  ) {
    throw new AgentConfigError(`KNOWLEDGE.json 配置无效：${field} 须为 ${THRESHOLD_MIN}..${THRESHOLD_MAX} 的数字`);
  }
  return raw;
}

/** 严格解析 `KNOWLEDGE.json` 对象；形状/字段非法一律抛 `AgentConfigError`（配置损坏口径） */
export function parseKnowledgeConfig(raw: unknown): KnowledgeSearchConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgentConfigError('KNOWLEDGE.json 配置无效：须为对象');
  }
  const obj = raw as Record<string, unknown>;

  const bases = obj.bases;
  if (!Array.isArray(bases) || bases.length > MAX_BASES) {
    throw new AgentConfigError(`KNOWLEDGE.json 配置无效：bases 须为 0..${MAX_BASES} 个知识库名`);
  }
  const seen = new Set<string>();
  for (const item of bases) {
    if (typeof item !== 'string' || item.trim() === '' || item.trim().length > KB_NAME_MAX) {
      throw new AgentConfigError('KNOWLEDGE.json 配置无效：bases 含空值/非字符串/超长项');
    }
    if (seen.has(item)) {
      throw new AgentConfigError('KNOWLEDGE.json 配置无效：bases 含重复项');
    }
    seen.add(item);
  }

  const mode = obj.mode;
  if (typeof mode !== 'string' || !(SEARCH_MODES as readonly string[]).includes(mode)) {
    throw new AgentConfigError(
      `KNOWLEDGE.json 配置无效：mode 须为 ${SEARCH_MODES.join(' | ')} 之一`,
    );
  }
  const topK = obj.top_k;
  if (typeof topK !== 'number' || !Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
    throw new AgentConfigError(`KNOWLEDGE.json 配置无效：top_k 须为 1..${MAX_TOP_K} 的整数`);
  }
  const summaryThreshold = parseThreshold(obj.summary_threshold, 'summary_threshold');
  const textThreshold = parseThreshold(obj.text_threshold, 'text_threshold');
  return {
    bases: bases as string[],
    mode: mode as KnowledgeSearchMode,
    top_k: topK,
    summary_threshold: summaryThreshold,
    text_threshold: textThreshold,
  };
}

/** 工具描述：知识库名称由运行期配置动态拼接 */
export function describeKnowledgeTool(config: KnowledgeSearchConfig): string {
  return (
    '在数字人已挂载的知识库中检索与问题相关的切片。仅当需要查询平台/业务资料时调用；' +
    '每次只能传入查询语句 query，系统中的知识库范围与检索参数由配置固定。' +
    `可用知识库：${config.bases.join('、')}。`
  );
}
