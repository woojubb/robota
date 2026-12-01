import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';
import { summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';

describe('InteractiveSession OpenRouter charges', () => {
  it('records a streamed turn and its non-streamed title once each at their billed amounts', async () => {
    const model = 'vendor/routed-model';
    const cwd = mkdtempSync(join(tmpdir(), 'robota-openrouter-charge-'));
    const requests = vi.fn();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body)) as { stream?: boolean };
      requests(url, body.stream ?? false);
      const common = { id: 'gen_1', model, created: 0 };
      const usage = { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 };
      const text = {
        ...common,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }],
        usage: null,
      };
      const terminal = { ...text, choices: [], usage: { ...usage, cost: 0.125 } };
      const response = body.stream
        ? new Response(
            [text, terminal, terminal]
              .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          )
        : Response.json({
            ...common,
            object: 'chat.completion',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'fixture-session' }, finish_reason: 'stop' },
            ],
            usage: { ...usage, cost: 0.25 },
          });
      Object.defineProperty(response, 'url', { value: url });
      return response;
    };
    const provider = new OpenAIProvider({
      client: new OpenAI({
        apiKey: 'synthetic',
        baseURL: 'https://openrouter.ai/api/v1',
        fetch,
        maxRetries: 0,
      }),
      defaultModel: model,
      apiSurface: 'chat-completions',
    });
    const enqueue = vi.fn();
    const session = new InteractiveSession({
      host: createTestFrameworkHost(),
      cwd,
      provider,
      model,
      bare: true,
      defaultTools: [],
      autoName: true,
      livePromptTrace: { enqueue },
    });

    try {
      const turn = await session.submit('A private first prompt');
      await turn.completed;
      await vi.waitFor(() => expect(session.getName()).toBe('fixture-session'));

      expect(requests.mock.calls).toEqual([
        ['https://openrouter.ai/api/v1/chat/completions', true],
        ['https://openrouter.ai/api/v1/chat/completions', false],
      ]);

      expect(session.getSessionUsage()).toEqual([
        expect.objectContaining({ completionTokens: 3, costUsd: 0.125 }),
        expect.objectContaining({
          completionTokens: 3,
          costUsd: 0.25,
          source: { scope: 'tool', id: 'session-title', label: 'Session title' },
        }),
      ]);
      const history = session.getFullHistory();
      const report = summarizeUsageBySource({ id: 'fixture-session', history });
      expect(report.costUsd).toBe(0.375);
      const calls = history.filter((entry) => entry.type === 'provider-call-trace');
      expect(calls).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({ billedCostUsd: 0.125, estimatedCostUsd: null }),
        }),
      ]);
      expect(JSON.stringify(calls)).not.toMatch(/A private first prompt|Hello|fixture-session/);
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          children: [expect.objectContaining({
            kind: 'provider',
            trace: expect.objectContaining({ billedCostUsd: 0.125 }),
          })],
        }),
      );
    } finally {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
