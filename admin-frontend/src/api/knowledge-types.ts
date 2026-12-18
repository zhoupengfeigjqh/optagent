/** 知识库 POC 前端类型（与 admin-backend `domain/knowledge/types.ts` 对齐） */

export type KbChunkMode = 'token' | 'paragraph' | 'custom'

export interface ChunkRule {
  mode: KbChunkMode
  max_tokens: number
  overlap: number
  separator: string
  min_tokens: number
}

export const DEFAULT_CHUNK_RULE: ChunkRule = {
  mode: 'token',
  max_tokens: 300,
  overlap: 50,
  separator: '\\n\\n',
  min_tokens: 10,
}

export type KbFileStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'parse_required'
  | 'failed'

export interface KnowledgeBase {
  name: string
  description: string
  created_at: string
  updated_at: string
  chunk_rule: ChunkRule
}

export interface KnowledgeListItem extends KnowledgeBase {
  file_count: number
  ready_file_count: number
  chunk_count: number
  active_task_count: number
}

export interface KnowledgeDetail extends KnowledgeBase {
  file_count: number
  chunk_count: number
  tasks: KbTask[]
}

export interface KbFile {
  id: string
  name: string
  ext: string
  kind: string
  size: number
  uploaded_at: string
  updated_at: string
  stored_path: string
  status: KbFileStatus
  chunk_count: number
  note: string
  rule_override: ChunkRule | null
  processed_at: string | null
}

export interface KbChunk {
  index: number
  text: string
  tokens: number
  keywords: string[]
  summary: string
  questions: string[]
}

export interface KbFileDetail {
  file: KbFile
  effective_rule: ChunkRule
  rule_source: 'kb' | 'file'
  chunks: KbChunk[]
  embedding: string | null
  labeled_by: string | null
  generated_at: string | null
}

export type KbTaskStatus = 'queued' | 'running' | 'done' | 'failed'

export interface KbTask {
  id: string
  file_id: string
  file_name: string
  status: KbTaskStatus
  created_at: string
  started_at: string | null
  finished_at: string | null
  error: string
  chunk_count: number
}

export type KbSearchMode = 'keyword' | 'vector' | 'hybrid'

export interface KbSearchHit {
  file_id: string
  file_name: string
  chunk_index: number
  text: string
  summary: string
  keywords: string[]
  questions: string[]
  score: number
  keyword_score?: number
  vector_score?: number
  vector_path?: 'summary' | 'chunk' | 'none'
}

export interface KbSearchResult {
  mode: KbSearchMode
  query: string
  engine: 'local' | 'external'
  degraded: boolean
  total_chunks: number
  elapsed_ms: number
  hits: KbSearchHit[]
  note: string
}

export interface KbServiceStatus {
  vector_service_configured: boolean
  parse_service_configured: boolean
  llm_configured: boolean
  vector_service_url: string
  upload_root: string
}

export interface KbFileListResponse {
  items: KbFile[]
  total: number
}

export interface KbTaskListResponse {
  items: KbTask[]
  total: number
}
