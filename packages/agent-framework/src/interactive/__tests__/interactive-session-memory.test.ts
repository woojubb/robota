import { existsSync, mkdirSync, rmSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import { ProjectMemoryStore } from '../../memory/project-memory-store.js';
import {
  createTrustedProjectSessionStoreFixture,
  createTrustedProjectStateFixture,
} from '../../testing/trusted-project-state-fixture.js';
import { InteractiveSession } from '../interactive-session.js';

import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';
import { loadedRecordOrMissing } from './session-load-helpers.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

const testHost = createTestFrameworkHost();

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'agent-interactive-memory-')));
const ORIGINAL_HOME = process.env.HOME;

function makeProject(): string {
  const dir = join(TMP_BASE, Math.random().toString(36).slice(2));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function createProvider(response = 'ok'): IAIProvider {
  return {
    name: 'mock',
    version: 'test',
    chat: vi.fn().mockResolvedValue({
      role: 'assistant',
      content: response,
      timestamp: new Date('2026-05-02T00:00:00.000Z'),
    }),
    generateResponse: vi.fn(),
  } as unknown as IAIProvider;
}

function latestUserMessage(provider: IAIProvider): TUniversalMessage | undefined {
  const chat = provider.chat as ReturnType<typeof vi.fn>;
  const [messages] = chat.mock.calls.at(-1) ?? [];
  if (!Array.isArray(messages)) return undefined;
  return [...messages].reverse().find((message) => message.role === 'user');
}

beforeEach(() => {
  const home = join(TMP_BASE, 'home');
  mkdirSync(home, { recursive: true });
  process.env.HOME = home;
});

afterEach(() => {
  process.env.HOME = ORIGINAL_HOME;
  if (existsSync(TMP_BASE)) rmSync(TMP_BASE, { recursive: true, force: true });
});

describe('InteractiveSession memory command integration', () => {
  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'Given a memory cue When a turn completes Then no hidden pending memory is created',
    async () => {
      const cwd = makeProject();
      const provider = createProvider('noted');
      const sessionStore = await createTrustedProjectSessionStoreFixture(cwd);
      const session = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd,
        provider,
        bare: true,
        sessionStore,
      });

      await session.submit('remember that this project uses pnpm for package scripts');

      expect(existsSync(join(cwd, '.agent', 'memory', 'pending.json'))).toBe(false);
      const saved = loadedRecordOrMissing(sessionStore, session.getSession().getSessionId());
      expect(saved?.memoryEvents).toEqual([]);
    },
  );

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'Given relevant project memory When submitting a prompt Then topic memory is not injected automatically',
    async () => {
      const cwd = makeProject();
      const provider = createProvider('use pnpm');
      new ProjectMemoryStore(
        await createTrustedProjectStateFixture(cwd, 'memory'),
        () => new Date('2026-05-02T00:00:00.000Z'),
      ).append({
        type: 'project',
        topic: 'build',
        text: 'Use pnpm for package scripts.',
      });
      const session = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd,
        provider,
        bare: true,
      });

      await session.submit('How should I run package scripts?');

      expect(latestUserMessage(provider)?.content).toBe('How should I run package scripts?');
      expect(latestUserMessage(provider)?.content).not.toContain('<project-memory>');
      expect(latestUserMessage(provider)?.content).not.toContain('Use pnpm for package scripts.');
      expect(session.getUsedMemoryReferences()).toEqual([]);
    },
  );

  it('Given no injected memory module When /memory is requested Then SDK core does not own it', async () => {
    const cwd = makeProject();
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider: createProvider('ok'),
      bare: true,
    });

    const result = await session.executeModelCommand('memory', 'list');

    expect(result).toBeNull();
    expect(existsSync(join(cwd, '.agent', 'memory', 'MEMORY.md'))).toBe(false);
  });
});
