import OpenAI from 'openai';

import { GEMMA_REPLY_PROJECTION } from './reply-projection';
import { OpenAICompatibleProvider } from '../openai-compatible/index.js';

import type { IGemmaProviderOptions } from './types';
import type { IOpenAICompatibleProviderSpec } from '../openai-compatible/index.js';

/**
 * Gemma serves from an endpoint the user brings, so it names no endpoint of its own: it states no
 * cost and has no vendor-default answer.
 */
const GEMMA_SPEC: IOpenAICompatibleProviderSpec = {
  name: 'gemma',
  label: 'Gemma',
  capabilities: {
    functionCalling: { supported: true },
    nativeWebTools: {
      webSearch: {
        supported: false,
        enabled: false,
        source: 'openai-compatible-chat-completions',
        reason:
          'Gemma OpenAI-compatible endpoints support declared function tools, not provider-native web search.',
      },
      webFetch: {
        supported: false,
        enabled: false,
        source: 'openai-compatible-chat-completions',
        reason:
          'Gemma OpenAI-compatible endpoints support declared function tools, not provider-native web fetch.',
      },
    },
  },
  replyProjection: GEMMA_REPLY_PROJECTION,
};

export class GemmaProvider extends OpenAICompatibleProvider {
  constructor(options: IGemmaProviderOptions) {
    super(GEMMA_SPEC, options, (init) => new OpenAI(init));
  }

  /** Tool schemas reach the local server as declared; a schema the local server accepts is not refused here. */
  protected override validateTools(): void {}
}
