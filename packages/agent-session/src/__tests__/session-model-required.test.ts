import { describe, expect, it, vi } from 'vitest';

import { Session } from '../session.js';

import type { ISessionOptions } from '../session-types.js';

/**
 * The session is provider-neutral, so it has no model of its own to fall back on: a name chosen for
 * one vendor would be sent to another. The type requires `model`, and a caller that is not
 * type-checked is refused at construction instead of holding a model nobody named.
 */
const MOCK_TERMINAL = {
  write: vi.fn(),
  writeLine: vi.fn(),
  writeMarkdown: vi.fn(),
  writeError: vi.fn(),
  prompt: vi.fn().mockResolvedValue(''),
  select: vi.fn().mockResolvedValue(0),
  spinner: vi.fn().mockReturnValue({ stop: vi.fn(), update: vi.fn() }),
};

const PROVIDER = {
  name: 'test-provider',
  version: '1.0.0',
  chat: vi.fn(),
  supportsTools: () => true,
  validateConfig: () => true,
};

function construct(model: unknown): () => Session {
  return () =>
    new Session({
      hookTypeExecutors: [],
      tools: [] as never,
      provider: PROVIDER as never,
      systemMessage: 'test',
      terminal: MOCK_TERMINAL,
      cwd: '/tmp/work',
      model,
    } as never);
}

describe('a session must be told which model it runs', () => {
  it('declares model required in its options type', () => {
    // @ts-expect-error `model` is required: omitting it is a type error.
    const missing: ISessionOptions = {
      hookTypeExecutors: [],
      tools: [],
      provider: PROVIDER as never,
      systemMessage: 'test',
      terminal: MOCK_TERMINAL,
      cwd: '/tmp/work',
    };
    expect(missing.model).toBeUndefined();
  });

  it('refuses to construct with no model, naming the option', () => {
    expect(construct(undefined)).toThrow(/requires a model/i);
  });

  it('refuses an empty string and a non-string', () => {
    expect(construct('')).toThrow(/requires a model/i);
    expect(construct(42)).toThrow(/requires a model/i);
  });

  it('keeps the model it was given as written', () => {
    expect(construct('any-vendor/any-model')().getModelId()).toBe('any-vendor/any-model');
  });
});
