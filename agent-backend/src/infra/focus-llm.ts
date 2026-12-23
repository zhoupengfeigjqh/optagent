import type { ModelSelection } from '../types.js';
import type { FocusLlm, FocusLlmRequest } from '../domain/intent-focus/llm-focus/types.js';
import type { LlmProvider } from './llm/llm-provider.js';

/** 聚焦 LLM 调用失败原因（供降级归类；不向用户展示） */
export type FocusLlmFailure = 'llm_failed' | 'timeout' | 'aborted';

/** 聚焦 LLM 调用失败（调用方按 `reason` 归类，**一律降级**，不上抛到对话主链路） */
export class FocusLlmError extends Error {
  constructor(
    readonly reason: FocusLlmFailure,
    message: string,
  ) {
    super(message);
    this.name = 'FocusLlmError';
  }
}

export interface FocusLlmDeps {
  llm: () => LlmProvider;
  /**
   * 请求级模型覆盖的 provider 构造。
   *
   * 缺省时**不允许**传 `model`：静默回落到默认模型会让「本轮选的是 A 模型，
   * 聚焦却用 B 模型」变成不可见的行为差异（契约 §7「不降级到其它模型」）。
   */
  providerFor?: (entry: ModelSelection) => LlmProvider;
}

/**
 * 039：把 `LlmProvider.streamChat` 适配成 `FocusLlm.complete`。
 *
 * 与 `createRewriteLlm` 同构：只聚合 `content_delta`、固定 `tools: []` /
 * `thinking: false`、支持超时与外部中止、区分 `timeout` / `aborted`。
 */
export function createFocusLlm(deps: FocusLlmDeps): FocusLlm {
  return {
    async complete(req: FocusLlmRequest): Promise<string> {
      const provider = selectProvider(deps, req);

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, Math.max(1, req.timeoutMs));
      const onAbort = () => controller.abort();
      const external = req.signal;
      if (external) {
        if (external.aborted) controller.abort();
        else external.addEventListener('abort', onAbort, { once: true });
      }

      let text = '';
      try {
        for await (const event of provider.streamChat({
          systemPrompt: req.systemPrompt,
          messages: req.messages,
          tools: [],
          thinking: false,
          signal: controller.signal,
        })) {
          if (event.type === 'content_delta') {
            text += event.delta;
            continue;
          }
          if (event.type === 'done') {
            req.onUsage?.(event.usage);
            continue;
          }
          if (event.type === 'error') {
            // 流内错误事件不是异常，必须显式折成失败（否则会当成"空输出"）
            throw new FocusLlmError('llm_failed', event.message || event.code);
          }
        }
      } catch (err) {
        if (err instanceof FocusLlmError) throw err;
        if (timedOut) throw new FocusLlmError('timeout', '聚焦模型调用超时');
        if (external?.aborted) throw new FocusLlmError('aborted', '本轮已中止');
        throw new FocusLlmError('llm_failed', err instanceof Error ? err.message : String(err));
      } finally {
        clearTimeout(timer);
        external?.removeEventListener('abort', onAbort);
      }
      // 这里补一次判定，否则超时 / 用户停止会被当成"空输出"，归因直接错档。
      if (timedOut) throw new FocusLlmError('timeout', '聚焦模型调用超时');
      if (external?.aborted) throw new FocusLlmError('aborted', '本轮已中止');
      return text;
    },
  };
}

function selectProvider(deps: FocusLlmDeps, req: FocusLlmRequest): LlmProvider {
  if (!req.model) return deps.llm();
  if (!deps.providerFor) {
    throw new FocusLlmError(
      'llm_failed',
      `未装配 providerFor，无法按指定模型聚焦（model=${req.model.model}）`,
    );
  }
  return deps.providerFor(req.model);
}
