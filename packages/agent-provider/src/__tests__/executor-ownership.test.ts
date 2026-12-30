import { LocalExecutor } from '@robota-sdk/agent-core';
import { expect, it, vi } from 'vitest';

import { AnthropicProvider } from '../anthropic/provider';
import { DeepSeekProvider } from '../deepseek/provider';
import { GeminiProvider } from '../gemini/provider';
import { OpenAIProvider } from '../openai/provider';

it('leaves an executor shared by several providers under its creator’s control', async () => {
  const executor = new LocalExecutor();
  const dispose = vi.spyOn(executor, 'dispose');
  const providers = [
    new OpenAIProvider({ executor }),
    new DeepSeekProvider({ executor }),
    new AnthropicProvider({ executor }),
    new GeminiProvider({ apiKey: 'unused', executor }),
  ];
  for (const provider of providers) await provider.dispose();
  expect(dispose).not.toHaveBeenCalled();
  await executor.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});
