/**
 * Tests for the live model/effort re-application seam on Session.
 *
 * SessionBase.applyModelOptions propagates model/effort/temperature/maxOutputTokens to the agent
 * via agent.setModel and updates this.model so getModelId() stays accurate. The preset
 * maxOutputTokens field maps to the agent's maxTokens channel.
 */

import { describe, it, expect, vi } from 'vitest';
import { Session } from '../session.js';

const setModelSpy = vi.fn();

vi.mock('@robota-sdk/agent-core', async () => {
  const actual = await vi.importActual('@robota-sdk/agent-core');
  return {
    ...actual,
    ConversationAgent: vi.fn().mockImplementation(function () {
      return {
        run: vi.fn().mockResolvedValue('mock response'),
        getHistory: vi.fn().mockReturnValue([]),
        clearHistory: vi.fn(),
        injectMessage: vi.fn(),
        getFullHistory: vi.fn().mockReturnValue([]),
        addHistoryEntry: vi.fn(),
        ensureReady: vi.fn().mockResolvedValue(undefined),
        setModel: setModelSpy,
      };
    }),
  };
});

const MOCK_PROVIDER = {
  name: 'mock-provider',
  version: '1.0.0',
  chat: vi.fn().mockResolvedValue({
    role: 'assistant',
    content: 'mock',
    timestamp: new Date(),
  }),
  supportsTools: () => true,
  validateConfig: () => true,
};

const MOCK_TERMINAL = {
  write: vi.fn(),
  writeLine: vi.fn(),
  writeMarkdown: vi.fn(),
  writeError: vi.fn(),
  prompt: vi.fn(),
  select: vi.fn(),
  spinner: () => ({ stop: vi.fn(), update: vi.fn() }),
};

function buildSession(provider: object = MOCK_PROVIDER): Session {
  return new Session({
    hookTypeExecutors: [],
    cwd: process.cwd(),
    tools: [],
    provider: provider as never,
    systemMessage: 'test',
    terminal: MOCK_TERMINAL as never,
    model: 'base-model',
  });
}

describe('SessionBase.applyModelOptions', () => {
  it('applyModelOptions({ effort }) calls agent.setModel with the effort', async () => {
    setModelSpy.mockClear();
    const session = buildSession();

    await session.applyModelOptions({ effort: 'medium' });

    expect(setModelSpy).toHaveBeenCalledTimes(1);
    expect(setModelSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'mock-provider',
        model: 'base-model',
        effort: 'medium',
      }),
    );
  });

  it('preserves auto as a provider-default selection instead of converting it to high', async () => {
    setModelSpy.mockClear();
    const session = buildSession();

    await session.applyModelOptions({ effort: 'auto' });

    expect(setModelSpy).toHaveBeenCalledWith(expect.objectContaining({ effort: 'auto' }));
  });

  it('applyModelOptions({ model }) updates getModelId()', async () => {
    setModelSpy.mockClear();
    const session = buildSession();

    await session.applyModelOptions({ model: 'new-model' });

    expect(session.getModelId()).toBe('new-model');
    expect(setModelSpy).toHaveBeenCalledWith(expect.objectContaining({ model: 'new-model' }));
  });

  it('maps maxOutputTokens to the agent maxTokens channel', async () => {
    setModelSpy.mockClear();
    const session = buildSession();

    await session.applyModelOptions({ maxOutputTokens: 2048, temperature: 0.5 });

    expect(setModelSpy).toHaveBeenCalledWith(
      expect.objectContaining({ maxTokens: 2048, temperature: 0.5 }),
    );
  });
});

describe('SessionBase.getModelEffortCapability', () => {
  const MEDIUM_DEFAULT = {
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    nativeControlId: 'test-control',
  };
  const providerWithTable = {
    ...MOCK_PROVIDER,
    effortTable: () => ({
      verifiedAt: '2026-01-01',
      sourceUrl: 'https://example.test/effort',
      models: { 'base-model': MEDIUM_DEFAULT },
    }),
  };

  it('answers what the serving provider declares for the active model', () => {
    expect(buildSession(providerWithTable).getModelEffortCapability()).toEqual(MEDIUM_DEFAULT);
  });

  it('follows a model switch and reports nothing for a model the table does not list', async () => {
    const session = buildSession(providerWithTable);

    await session.applyModelOptions({ model: 'unlisted-model' });

    expect(session.getModelEffortCapability()).toBeUndefined();
  });

  it('reports nothing when the provider has no effort table', () => {
    expect(buildSession().getModelEffortCapability()).toBeUndefined();
  });
});
