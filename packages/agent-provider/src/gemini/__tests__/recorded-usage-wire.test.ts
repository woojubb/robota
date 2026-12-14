import { createUserMessage } from '@robota-sdk/agent-core';
import { afterEach, expect, it, vi } from 'vitest';

import { GeminiProvider } from '../provider.js';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('states cached input and thinking output in a recorded Gemini Developer API response', async () => {
  vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined);
  vi.stubEnv('GOOGLE_GEMINI_BASE_URL', undefined);

  // Token metadata from the SDK's Developer API system-test recording. Request and response text are replaced.
  // https://github.com/googleapis/js-genai/blob/851a5b4abd8c72de283a8a0f25a483e9584b7e9c/test/system/recordings/Client_Tests_generateContent_ML_Dev_should_generate_content_with_given_valid_json_schema_in_responseSchema.json
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      modelVersion: 'gemini-2.5-flash',
      candidates: [{ content: { role: 'model', parts: [{ text: 'Recorded answer' }] } }],
      usageMetadata: {
        promptTokenCount: 5,
        cachedContentTokenCount: 3,
        candidatesTokenCount: 238,
        thoughtsTokenCount: 41,
        totalTokenCount: 284,
        cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 3 }],
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 5 }],
      },
    }),
  );
  vi.stubGlobal('fetch', fetch);

  const provider = new GeminiProvider({ apiKey: 'test-key' });
  const statements: IProviderCallStatement[] = [];
  const message = await provider.chat([createUserMessage('Test prompt')], {
    model: 'gemini-2.5-flash',
    onSettlement: (statement) => statements.push(statement),
  });

  expect(fetch).toHaveBeenCalledWith(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(message.metadata?.['promptTokens']).toBeUndefined();
  expect(statements).toHaveLength(1);
  expect(statements[0]?.usage).toEqual({
    promptTokens: 5,
    completionTokens: 279,
    totalTokens: 284,
    cacheReadTokens: 3,
  });
});
