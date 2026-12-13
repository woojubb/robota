/** Effort is the vendor endpoint's capability: off it, a direct call resolves effort as not applied. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiProvider } from '../provider';

import type { IModelEffortOutcome, TUniversalMessage } from '@robota-sdk/agent-core';

const chunk = {
  candidates: [
    { content: { role: 'model', parts: [{ text: 'hi' }] }, finishReason: 'STOP', index: 0 },
  ],
  usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
};
const messages: TUniversalMessage[] = [
  { id: 'u1', role: 'user', content: 'hello', state: 'complete', timestamp: new Date() },
];

let bodies: string[] = [];

beforeEach(() => {
  bodies = [];
  vi.stubEnv('GOOGLE_VERTEX_BASE_URL', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined);
  vi.stubGlobal('fetch', async (_url: string | URL, init?: RequestInit): Promise<Response> => {
    bodies.push(String(init?.body));
    return new Response(JSON.stringify(chunk), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function effortCall(): Promise<IModelEffortOutcome | undefined> {
  let outcome: IModelEffortOutcome | undefined;
  await new GeminiProvider({ apiKey: 'test-key' }).chat(messages, {
    model: 'gemini-3-flash-preview',
    effort: 'low',
    onModelEffortOutcome: (value) => {
      outcome = value;
    },
  });
  return outcome;
}

describe('Gemini effort by endpoint', () => {
  it('sends the thinking level on the vendor endpoint', async () => {
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', undefined);
    await effortCall();
    expect(bodies[0]).toContain('"thinkingLevel":"LOW"');
  });

  it('applies no effort to a direct call off the verified endpoint', async () => {
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://gateway.test');
    const outcome = await effortCall();
    expect(bodies[0]).not.toContain('thinkingLevel');
    expect(outcome?.resolution.disposition).toBe('not-applied');
  });
});
