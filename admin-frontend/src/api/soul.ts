export interface SoulStarterTool {
  kind: 'builtin' | 'mcp'
  name: string
  service?: string
}

export interface SoulStarter {
  prompt: string
  tools: SoulStarterTool[]
}

/** 039：意图聚焦模式（与运行端 `SoulMeta` / 记录顶层字段同名同义） */
export type IntentFocusMode = 'non_llm' | 'llm'

export const INTENT_FOCUS_MODE_DEFAULT: IntentFocusMode = 'non_llm'

export interface IntentFocusModeOption {
  value: IntentFocusMode
  label: string
}

export const INTENT_FOCUS_MODE_OPTIONS: readonly IntentFocusModeOption[] = [
  { value: 'non_llm', label: '非 LLM 聚焦' },
  { value: 'llm', label: 'LLM 聚焦' },
]

/** 读取期兜底（039）：响应缺该字段 / 非法值时回退 `non_llm` */
export function normalizeIntentFocusMode(raw: unknown): IntentFocusMode {
  return raw === 'llm' ? 'llm' : INTENT_FOCUS_MODE_DEFAULT
}

export interface SoulDesign {
  intro: string
  welcome: string
  starters: SoulStarter[]
  mission: string
  capability_tags: string[]
  forbidden: string[]
  prompt_extra: string
  next_action_hints: boolean
  next_action_hints_count: number
  intent_focus: boolean
  intent_focus_depth: number
  intent_focus_mode: IntentFocusMode
  input_rewrite: boolean
  term_normalize: boolean
  task_planning: boolean
}
