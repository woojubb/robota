import {
  NetworkError,
  createProviderFromConfig,
  type IAIProvider,
  type IChatOptions,
} from '@robota-sdk/agent-core';
import { createOpenAIProviderDefinition } from '@robota-sdk/agent-provider/openai';
import { createVercelAIGatewayProviderDefinition } from '@robota-sdk/agent-provider/vercel-ai-gateway';

import type { IServerConfig } from './config.js';

/** What a deployment may name: any OpenAI-compatible endpoint, or the gateway that states its charges. */
const DEFINITIONS = [createOpenAIProviderDefinition(), createVercelAIGatewayProviderDefinition()];

export interface IPatience {
  /** How long a model may say nothing: before its answer begins, and between two parts of it. */
  silenceMs: number;
  /** How long one answer may take in all, so that a trickle does not hold a run either. */
  answerMs: number;
}
const PATIENCE: IPatience = { silenceMs: 45_000, answerMs: 180_000 };

/**
 * Builds the provider each run is answered by. Without a key there is none, and the capabilities that
 * need one are unavailable. One is built at once, so a wrong name or option stops the server at start
 * instead of failing every run.
 */
export function providerFactory(
  config: Pick<IServerConfig, 'provider' | 'defaultModel'>,
  patience = PATIENCE,
): ((model: string) => IAIProvider) | undefined {
  const { type, ...settings } = config.provider;
  if (!settings.apiKey) return undefined;
  const create = (model: string): IAIProvider =>
    attended(createProviderFromConfig({ name: type, model, ...settings }, DEFINITIONS), patience);
  create(config.defaultModel);
  return create;
}

const ended = (signal: AbortSignal): Promise<undefined> =>
  new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(undefined), { once: true }),
  );

/**
 * The provider with every answer streamed and listened to, because only a stream tells a long answer
 * that is coming in from a model that says nothing. A model silent from the start is asked once more; one
 * that falls silent in its answer is not, since what it wrote is already spent. Either then fails as the
 * network does, and so does one whose answer never ends. This stands in for the client library's own time limit, which ends at the first header.
 */
function attended(provider: IAIProvider, { silenceMs, answerMs }: IPatience): IAIProvider {
  const chat = provider.chat.bind(provider);
  provider.chat = async (messages, options: IChatOptions = {}) => {
    for (let again = true; ; again = false) {
      const given = new AbortController();
      let begun = false;
      let timer = setTimeout(() => given.abort(), silenceMs);
      const whole = setTimeout(() => given.abort(), answerMs);
      const signal = options.signal
        ? AbortSignal.any([options.signal, given.signal])
        : given.signal;
      try {
        const reply = chat(messages, {
          ...options,
          signal,
          onTextDelta: options.onTextDelta ?? (() => undefined),
          // Every part of an answer passes here, also one of a tool call, and nothing that is not a part.
          onProviderNativeRawPayload: (event) => {
            if (event.payloadKind !== 'request') {
              begun = true;
              clearTimeout(timer);
              timer = setTimeout(() => given.abort(), silenceMs);
            }
            options.onProviderNativeRawPayload?.(event);
          },
        });
        // Not waited for once given up on: the client library sleeps through an abort between its tries.
        const answered = await Promise.race([reply, ended(given.signal)]);
        if (answered && !given.signal.aborted) return answered;
      } catch (error) {
        if (!given.signal.aborted) throw error;
      } finally {
        clearTimeout(timer);
        clearTimeout(whole);
      }
      options.signal?.throwIfAborted();
      if (begun || !again) throw new NetworkError('The model did not answer in time');
    }
  };
  return provider;
}
