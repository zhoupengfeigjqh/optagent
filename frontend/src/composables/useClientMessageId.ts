/**
 * 033：同一次用户意图的幂等键。
 *
 * 只在「首发送 / 失败重试」这一条链上保持不变；用户重新生成或重新输入必须换新值，
 * 否则服务端会把新问题当成旧问题的重放。
 */
export interface ClientMessageIdGenerator {
  next(): string
}

export function createClientMessageId(): ClientMessageIdGenerator {
  return { next: generate }
}

/** 组件内取用（必须在 `setup()` 内调用）。 */
export function useClientMessageId(): ClientMessageIdGenerator {
  return createClientMessageId()
}

function generate(): string {
  const randomUUID = globalThis.crypto?.randomUUID
  if (typeof randomUUID === 'function') {
    // 32 位十六进制，落在服务端的 `^[A-Za-z0-9_-]{8,64}$` 之内
    return `c_${randomUUID.call(globalThis.crypto).replaceAll('-', '')}`
  }
  return `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}
