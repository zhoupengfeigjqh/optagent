/**
 * 知识库 POC 数据类型（2026-12-15）。
 *
 * 数据分层与需求文档 `FR-D1 / FR-D2 / FR-M1~M4` 对齐：
 * - 原始文件：落盘到 `<uploadRoot>/<知识库名称>/upload/<文件名>`（默认 `<platform-data>/knowledge`）
 * - 知识库 / 文件 / 切片 / 任务元数据：平台设计态 `.platform-data/knowledge/...`
 * - 切片：文本 + 标签（关键词/摘要/预定义问题）+ 向量（文本向量、摘要向量）
 */

/** 切片方式：定量 / 段落 / 自定义分隔符 */
export type KbChunkMode = 'token' | 'paragraph' | 'custom';

export interface ChunkRule {
  mode: KbChunkMode;
  /** 定量切片：单片 token 上限（中文 1 字≈1 token，英文 1 词≈1 token） */
  max_tokens: number;
  /** 定量切片：相邻切片重叠 token 数 */
  overlap: number;
  /** 自定义切片：分隔符（支持在界面输入 `\n` 字面量表示换行） */
  separator: string;
  /** 小于该 token 数的切片直接丢弃（避免产生无意义碎片） */
  min_tokens: number;
}

export const CHUNK_RULE_LIMITS = {
  minTokens: 1,
  maxTokens: 4000,
  maxOverlap: 2000,
  maxSeparatorLength: 32,
} as const;

export const DEFAULT_CHUNK_RULE: ChunkRule = Object.freeze({
  mode: 'token',
  max_tokens: 300,
  overlap: 50,
  separator: '\\n\\n',
  min_tokens: 10,
});

export type KbFileStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'parse_required'
  | 'failed';

/** 文件格式归类：text/html/docx/xlsx/pptx 本地解析；pdf/图片/旧版 Office 走外部解析服务 */
export type KbFileKind =
  | 'text'
  | 'html'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'pdf'
  | 'image'
  | 'office_legacy';

export interface KnowledgeBaseRecord {
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  /** 库级默认切片规则（单文件可通过 `rule_override` 覆盖） */
  chunk_rule: ChunkRule;
}

export interface KbFileRecord {
  id: string;
  /** 原始文件名（下载/展示用） */
  name: string;
  /** 小写扩展名，不含点 */
  ext: string;
  kind: KbFileKind;
  size: number;
  uploaded_at: string;
  updated_at: string;
  /** 相对上传根目录的路径：`<知识库名称>/upload/<文件名>` */
  stored_path: string;
  status: KbFileStatus;
  chunk_count: number;
  /** 解析/切片说明：失败原因、待解析原因或正常描述 */
  note: string;
  /** 单文件覆盖的切片规则；`null` = 跟随库默认 */
  rule_override: ChunkRule | null;
  processed_at: string | null;
}

export interface KbChunk {
  /** 切片序号（从 0 起） */
  index: number;
  text: string;
  tokens: number;
  keywords: string[];
  summary: string;
  questions: string[];
  /** 切片文本向量 */
  vector: number[];
  /** 切片摘要向量 */
  summary_vector: number[];
}

export interface KbChunkFile {
  file_id: string;
  file_name: string;
  chunks: KbChunk[];
  /** 向量来源：local（内置哈希向量）/ external（外部向量服务） */
  embedding: 'local' | 'external';
  /** 标签来源：local（本地规则）/ llm（LLM 生成） */
  labeled_by: 'local' | 'llm';
  generated_at: string;
}

export type KbTaskStatus = 'queued' | 'running' | 'done' | 'failed';

export interface KbTaskRecord {
  id: string;
  file_id: string;
  file_name: string;
  status: KbTaskStatus;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** 失败/待解析原因 */
  error: string;
  chunk_count: number;
}

export type KbSearchMode = 'keyword' | 'vector' | 'hybrid';

export interface KbSearchHit {
  file_id: string;
  file_name: string;
  chunk_index: number;
  text: string;
  summary: string;
  keywords: string[];
  questions: string[];
  /** 融合/最终得分（hybrid 为 RRF 分；单路为原始分归一后的值） */
  score: number;
  /** 各路原始得分（未命中该路则缺省） */
  keyword_score?: number;
  vector_score?: number;
  /** 向量路径：summary（命中摘要）/ chunk（命中切片正文）/ none */
  vector_path?: 'summary' | 'chunk' | 'none';
}

export interface KbSearchResult {
  mode: KbSearchMode;
  query: string;
  engine: 'local' | 'external';
  /** 外部服务不可用而降级到本地引擎时为 true */
  degraded: boolean;
  total_chunks: number;
  elapsed_ms: number;
  hits: KbSearchHit[];
  note: string;
}

export interface KnowledgeListItem extends KnowledgeBaseRecord {
  file_count: number;
  ready_file_count: number;
  chunk_count: number;
  active_task_count: number;
}
