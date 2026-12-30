import type { IAIProvider, IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';
import { createStandaloneHost, type IExecutionContext } from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { describe, expect, it, vi } from 'vitest';

import { runAgentSegment, type TModelCall } from '../agent-loop.js';
import { createAgentRunCapability } from '../agent-run.js';
import { estimateTokens, MAX_BROWSER_JPEG_CHARS, startAgentRun } from '../contract/index.js';
import { agentRun } from '../index.js';
import { capture } from './__fixtures__/browser-capture.js';

const options = { models: ['a'], defaultModel: 'a', web: 'operator-projects' as const };
const capability = createAgentRunCapability(options);
const project = { projectId: 'test', connections: [] };
const input = 'Read the selected window.';
const request = { input, visualInput: capture, maxModelCalls: 1 };
const signal = new AbortController().signal;

function context(extra: Partial<IExecutionContext> = {}): IExecutionContext {
  return {
    run: { projectId: project.projectId, runId: 'read-window' },
    connection: async () => undefined,
    saveConnectionSecrets: async () => false,
    claimConnectionRenewal: async () => true,
    flagConnection: async () => undefined,
    spending: async () => undefined,
    report: async () => true,
    ...extra,
  };
}

describe('one visual input', () => {
  it('keeps visual input and browser controls outside project web consent', () => {
    const host = createAgentRunCapability({
      ...options,
      projectWeb: { searches: 1, pages: 2 },
      browserConfigured: true,
    });
    const member = {
      ...project,
      ownerId: 'member',
      connections: [
        {
          name: 'research',
          kind: 'agent-profile',
          config: { projectWebConsent: true, webSearch: true, readPage: true, webBrowser: true },
        },
      ],
    };
    expect(() => host.normalize(request, member)).toThrow(/visualInput/);
    for (const compareClick of [false, true]) {
      const web = { browser: true, browserVision: true, compareClick };
      expect(() => host.normalize({ input, web }, member)).toThrow(
        expect.objectContaining({ code: 'forbidden' }),
      );
      expect(host.normalize({ input, web }, project)).toMatchObject({ web });
    }
  });

  it('requires operator access, a bounded capture and one isolated question', () => {
    expect(capability.normalize(request, project)).toMatchObject(request);
    expect(() => capability.normalize(request, { ...project, ownerId: 'member' })).toThrow(
      /visualInput/,
    );
    const disabled = createAgentRunCapability({ models: ['a'], defaultModel: 'a' });
    expect(() => disabled.normalize(request, project)).toThrow(/visualInput/);
    for (const visualInput of [
      null,
      [capture],
      { ...capture, extra: true },
      { ...capture, width: 2 },
      { ...capture, jpeg: capture.jpeg.slice(0, -4) },
      { ...capture, jpeg: capture.jpeg.padEnd(MAX_BROWSER_JPEG_CHARS + 1, 'A') },
    ])
      expect(() => capability.normalize({ ...request, visualInput }, project)).toThrow(
        /visualInput/,
      );
    for (const extra of [
      { input: '   ' },
      { maxModelCalls: undefined },
      { maxModelCalls: 2 },
      { history: [{ role: 'user', content: 'older' }] },
      { web: {} },
      { builtins: {} },
      { agentProfile: 'saved' },
      { tools: [{ name: 'go', description: 'Go', parameters: { type: 'object' } }] },
      { mcpServers: [{ name: 'shop', url: 'https://shop.example.com' }] },
      { connections: ['shop'] },
    ])
      expect(() => capability.normalize({ ...request, ...extra }, project)).toThrow(/visualInput/);
  });

  it('passes a single text and image pair through the HTTP host without tools or capture steps', async () => {
    const chat = vi.fn(
      async (
        _messages: TUniversalMessage[],
        _options?: IChatOptions,
      ): Promise<TUniversalMessage> => ({
        id: 'model',
        role: 'assistant',
        content: 'Visible.',
        state: 'complete',
        timestamp: new Date(0),
      }),
    );
    const provider: IAIProvider = {
      name: 'test',
      version: 'test',
      chat,
      supportsTools: () => true,
      validateConfig: () => true,
      generateResponse: async () => ({ content: '' }),
    };
    const host = createStandaloneHost({
      capabilities: [agentRun({ ...options, provider: { createProvider: () => provider } })],
      operatorTokens: ['operator-token-for-tests'],
    });
    const { id } = await host.directory.createProject('operated');
    const { secret } = await host.directory.issueKey(id, 'k');
    const client = new PlatformClient({
      baseUrl: 'http://host.test',
      token: secret,
      fetch: async (url, init) => host.fetch(new Request(url, init)),
    });
    const run = await startAgentRun(client, 'read-window', request);
    expect(run).toMatchObject({
      status: 'succeeded',
      result: { output: 'Visible.', modelCalls: 1 },
      steps: [{ type: 'message', text: 'Visible.' }],
    });
    expect(JSON.stringify(run)).not.toContain(capture.jpeg);
    expect(chat).toHaveBeenCalledOnce();
    const [messages, chatOptions] = chat.mock.calls[0];
    expect(messages).toMatchObject([
      { role: 'system' },
      {
        role: 'user',
        content: input,
        parts: [
          { type: 'text', text: input },
          { type: 'image_inline', mimeType: 'image/jpeg', data: capture.jpeg },
        ],
      },
    ]);
    expect(chatOptions?.tools).toBeUndefined();
    expect((await startAgentRun(client, 'read-window', request)).status).toBe('succeeded');
    expect(chat).toHaveBeenCalledOnce();
    await expect(
      startAgentRun(
        client,
        'reuse-window',
        { input: 'Continue.' },
        { previousRunId: 'read-window' },
      ),
    ).rejects.toThrow(/previousRunId/);
    expect(chat).toHaveBeenCalledOnce();
  });

  it('refuses a continuation or an answer before sending the frame', async () => {
    const call = vi.fn<TModelCall>();
    const normalized = await capability.normalize(request, project);
    for (const extra of [
      { state: { messages: [], modelCalls: 0 } },
      { answer: { toolResults: [] } },
    ]) {
      await expect(runAgentSegment(normalized, context(extra), call, signal)).rejects.toMatchObject(
        {
          code: 'failed',
          usage: { units: 0 },
        },
      );
    }
    expect(call).not.toHaveBeenCalled();
  });

  it('reserves image units before invoking the model and estimates missing or failed replies', async () => {
    const normalized = await capability.normalize(request, project);
    const prompt =
      estimateTokens(JSON.stringify(['', [{ role: 'user', content: input }], []])) +
      estimateTokens(capture.jpeg);
    const call = vi
      .fn<TModelCall>()
      .mockResolvedValueOnce({
        content: 'Done.',
        toolCalls: [],
        usage: { units: 0, detail: {}, status: 'unknown' },
      })
      .mockRejectedValueOnce(new Error('lost'));
    await expect(
      runAgentSegment(normalized, context({ allowance: prompt }), call, signal),
    ).rejects.toMatchObject({
      reason: 'agent.run/unit-limit',
      usage: { units: 0 },
    });
    expect(call).not.toHaveBeenCalled();
    const spending = vi.fn<IExecutionContext['spending']>(async () => {});
    const outcome = await runAgentSegment(normalized, context({ spending }), call, signal);
    expect(spending).toHaveBeenCalledWith(expect.objectContaining({ units: prompt }));
    expect(outcome.usage.units).toBe(prompt + estimateTokens(JSON.stringify(['Done.', []])));
    expect(outcome).not.toHaveProperty('state');
    await expect(runAgentSegment(normalized, context(), call, signal)).rejects.toMatchObject({
      code: 'failed',
      usage: { units: prompt, detail: { unstatedCharges: 1 } },
    });
  });
});
