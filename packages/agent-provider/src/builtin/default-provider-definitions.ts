import { createAnthropicProviderDefinition } from '../anthropic/index';
import { createGeminiProviderDefinition } from '../gemini/index';
import { createOpenAIProviderDefinition } from '../openai/index';
import { createDeepSeekProviderDefinition } from '../deepseek/index';
import { createGemmaProviderDefinition } from '../gemma/index';
import { createGroqProviderDefinition } from '../groq/index';
import { createOpenRouterProviderDefinition } from '../openrouter/index';
import { createQwenProviderDefinition } from '../qwen/index';
import { createVercelAIGatewayProviderDefinition } from '../vercel-ai-gateway/index';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

export function createDefaultProviderDefinitions(): readonly IProviderDefinition[] {
  return [
    createAnthropicProviderDefinition(),
    createOpenAIProviderDefinition(),
    createGeminiProviderDefinition(),
    createGemmaProviderDefinition(),
    createQwenProviderDefinition(),
    createDeepSeekProviderDefinition(),
    createOpenRouterProviderDefinition(),
    createGroqProviderDefinition(),
    createVercelAIGatewayProviderDefinition(),
  ];
}
