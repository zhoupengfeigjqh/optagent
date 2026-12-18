/** 知识库 POC 接口封装（路径与 admin-backend `routes/knowledge.ts` 一一对应） */
import { http } from './http'
import type { Paged } from './types'
import type {
  ChunkRule,
  KbFile,
  KbFileDetail,
  KbFileListResponse,
  KbSearchMode,
  KbSearchResult,
  KbServiceStatus,
  KbTask,
  KbTaskListResponse,
  KnowledgeBase,
  KnowledgeDetail,
  KnowledgeListItem,
} from './knowledge-types'

function kbPath(name: string): string {
  return `/api/admin/knowledge/${encodeURIComponent(name)}`
}

function filePath(name: string, fileId: string): string {
  return `${kbPath(name)}/files/${encodeURIComponent(fileId)}`
}

export const knowledgeApi = {
  list(page = 1): Promise<Paged<KnowledgeListItem>> {
    return http.get<Paged<KnowledgeListItem>>('/api/admin/knowledge', { page })
  },

  serviceStatus(): Promise<KbServiceStatus> {
    return http.get<KbServiceStatus>('/api/admin/knowledge/service-status')
  },

  create(body: { name: string; description?: string; chunk_rule?: ChunkRule }): Promise<KnowledgeBase> {
    return http.post<KnowledgeBase>('/api/admin/knowledge', body)
  },

  get(name: string): Promise<KnowledgeDetail> {
    return http.get<KnowledgeDetail>(kbPath(name))
  },

  update(name: string, body: { description?: string; chunk_rule?: ChunkRule }): Promise<KnowledgeBase> {
    return http.put<KnowledgeBase>(kbPath(name), body)
  },

  remove(name: string): Promise<void> {
    return http.del<void>(kbPath(name))
  },

  listFiles(name: string): Promise<KbFileListResponse> {
    return http.get<KbFileListResponse>(`${kbPath(name)}/files`)
  },

  /** 上传单个文件（multipart，字段名 `file`） */
  uploadFile(name: string, file: File): Promise<KbFile> {
    const form = new FormData()
    form.append('file', file, file.name)
    return http.request<KbFile>(`${kbPath(name)}/files`, { method: 'POST', body: form })
  },

  getFile(name: string, fileId: string): Promise<KbFileDetail> {
    return http.get<KbFileDetail>(filePath(name, fileId))
  },

  updateFileRule(name: string, fileId: string, rule: ChunkRule | null): Promise<KbFile> {
    return http.put<KbFile>(filePath(name, fileId), { rule_override: rule })
  },

  sliceFile(name: string, fileId: string): Promise<KbTask> {
    return http.post<KbTask>(`${filePath(name, fileId)}/slice`)
  },

  deleteFile(name: string, fileId: string): Promise<void> {
    return http.del<void>(filePath(name, fileId))
  },

  listTasks(name: string): Promise<KbTaskListResponse> {
    return http.get<KbTaskListResponse>(`${kbPath(name)}/tasks`)
  },

  search(
    name: string,
    body: { query: string; mode: KbSearchMode; top_k?: number },
  ): Promise<KbSearchResult> {
    return http.post<KbSearchResult>(`${kbPath(name)}/search`, body)
  },
}
