import type { Api, Message, Model, Provider, ProviderId, Usage } from '@earendil-works/pi-ai';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { LlmRetryOptions, ModelEntry } from '../../config.js';
import { classifyLlmFailure, statusOfError } from '../../domain/llm-error.js';
import type { LlmEvent } from '../../types.js';
import { createStreamFn } from '../agent-loop.js';
import type { LlmChatRequest, LlmProvider } from './llm-provider.js';

const MODEL_ALIASES: Readonly<Record<string, string>> = {
  'deepseek-flash': 'deepseek-v4-flash',
};

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** `Model` 的最小投影：历史消息只需要这三个字段 */
export interface ContextModelRef {
  api: Api;
  provider: ProviderId;
  id: string;
}

/**
 * 纯文本历史 → pi-ai `Message`。
 *
 * assistant 的 `content` **必须是内容块数组**：SDK 的 `transformMessages` 直接
 * `content.flatMap(...)`，传字符串会抛 `TypeError`。第二轮起的规划与输入改写都会带
 * assistant 历史，所以这里不能省。空正文的轮次（失败/中断）没有内容块可表达，直接丢弃。
 */
export function toContextMessages(
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  model: ContextModelRef,
): Message[] {
  const converted: Message[] = [];
  for (const message of messages) {
    const text = message.content ?? '';
    if (message.role === 'user') {
      converted.push({ role: 'user', content: text, timestamp: Date.now() });
      continue;
    }
    if (text.trim() === '') continue;
    converted.push({
      role: 'assistant',
      content: [{ type: 'text', text }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: EMPTY_USAGE,
      stopReason: 'stop',
      timestamp: Date.now(),
    });
  }
  return converted;
}

export class PiAiLlmProvider implements LlmProvider {
  private readonly provider: Provider<'openai-completions'>;
  private readonly model: Model<'openai-completions'>;
  private readonly apiKey: string;
  private readonly retry: LlmRetryOptions;

  constructor(entry: ModelEntry, retry: LlmRetryOptions) {
    this.provider = deepseekProvider();
    const models = this.provider.getModels();
    const catalogId = MODEL_ALIASES[entry.model] ?? entry.model;
    const found = models.find((m) => m.id === catalogId);
    if (!found) {
      throw new Error(
        `pi-ai 模型目录中不存在模型 ${entry.model}（provider: deepseek）；` +
          `可选：${models.map((m) => m.id).join(' / ')}；` +
          `已登记别名：${Object.keys(MODEL_ALIASES).join(' / ') || '无'}`,
      );
    }
    this.model = {
      ...found,
      id: entry.model,
      ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
    };
    this.apiKey = entry.apiKey;
    this.retry = retry;
  }

  loopOptions(): { model: Model<never>; streamFn: StreamFn } {
    return {
      model: this.model as Model<never>,
      streamFn: createStreamFn(this.provider, this.apiKey, this.retry),
    };
  }

  async *streamChat(req: LlmChatRequest): AsyncIterable<LlmEvent> {
    const context = {
      systemPrompt: req.systemPrompt,
      messages: toContextMessages(req.messages, this.model),
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters as never,
      })),
    };
    try {
      // 建流也在 try 内：鉴权/参数类错误会同步抛出，落到下面折成 error 事件
      const stream = this.provider.streamSimple(this.model, context as never, {
        ...(req.thinking ? { reasoning: 'low' as const } : {}),
        signal: req.signal,
        apiKey: this.apiKey,
        maxRetries: this.retry.maxRetries,
        maxRetryDelayMs: this.retry.maxRetryDelayMs,
      });
      for await (const event of stream) {
        switch (event.type) {
          case 'thinking_delta':
            yield { type: 'thinking_delta', delta: event.delta };
            break;
          case 'text_delta':
            yield { type: 'content_delta', delta: event.delta };
            break;
          case 'done':
            yield {
              type: 'done',
              usage: {
                inputTokens: event.message.usage.input,
                outputTokens: event.message.usage.output,
              },
            };
            break;
          case 'error':
            yield {
              type: 'error',
              ...classifyLlmFailure({
                ...(event.error.errorMessage ? { message: event.error.errorMessage } : {}),
                ...(event.reason === 'aborted' ? { aborted: true } : {}),
              }),
            };
            break;
          default:
            break;
        }
      }
    } catch (err) {
      const status = statusOfError(err);
      yield {
        type: 'error',
        ...classifyLlmFailure({
          message: err instanceof Error ? err.message : String(err),
          ...(status !== undefined ? { status } : {}),
        }),
      };
    }
  }
}
