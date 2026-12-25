import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';
import type { IAIProvider } from '@robota-sdk/agent-core';

/** The initialization of the one session a test opens, settled by the test. */
const initialization = vi.hoisted(() => {
  const held = {} as {
    promise: Promise<void>;
    resolve: () => void;
    reject: (cause: Error) => void;
  };
  return Object.assign(held, {
    begin: () => {
      held.promise = new Promise<void>((resolve, reject) =>
        Object.assign(held, { resolve, reject }),
      );
    },
  });
});

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@robota-sdk/agent-framework')>();

  class FakeInteractiveSession {
    whenInitialized(): Promise<void> {
      return initialization.promise;
    }
    on(): void {}
    off(): void {}
    getFullHistory(): unknown[] {
      return [];
    }
    getContextState(): unknown {
      return { usedPercentage: 1, usedTokens: 7, maxTokens: 100 };
    }
    getExecutionWorkspaceSnapshot(): unknown {
      return { entries: [] };
    }
    getName(): string | undefined {
      return undefined;
    }
    getSession(): { getSessionId: () => string } {
      return { getSessionId: () => 'test-session' };
    }
    async shutdown(): Promise<void> {}
    releaseSessionClaim(): void {}
  }

  // Construction flows through buildRuntimeSession (wraps InteractiveSession in agent-framework).
  return {
    ...mod,
    InteractiveSession: FakeInteractiveSession,
    buildRuntimeSession: () => new FakeInteractiveSession(),
  };
});

import { TuiInteractionChannel } from '../TuiInteractionChannel.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

/** The session's working directory: private to this run, never a fixed name under /tmp. */
const PROJECT_DIR = mkdtempSync(join(tmpdir(), 'agent-test-tui-init-failure-'));
afterAll(() => rmSync(PROJECT_DIR, { recursive: true, force: true }));

async function startedChannel(): Promise<TuiInteractionChannel> {
  initialization.begin();
  const channel = new TuiInteractionChannel({
    host: testHost,
    cwd: PROJECT_DIR,
    provider: {} as IAIProvider,
  });
  await channel.start();
  return channel;
}

const initErrors = (channel: TuiInteractionChannel) =>
  channel.stateManager.history.filter((entry) => entry.type === 'session-init-error');

describe('TuiInteractionChannel follows the initialization of its session', () => {
  it('starts without waiting for it, and shows what the session holds once it is done', async () => {
    const channel = await startedChannel();
    expect(channel.stateManager.contextState.usedTokens).toBe(0);
    initialization.resolve();
    await channel.whenSessionReady();
    expect(channel.stateManager.contextState.usedTokens).toBe(7);
    expect(initErrors(channel)).toEqual([]);
    await channel.stop();
  });

  it('records a session-init-error entry with the reason when it fails', async () => {
    const channel = await startedChannel();
    initialization.reject(new Error('ENOENT: session store unreadable'));
    await expect(channel.whenSessionReady()).rejects.toThrow('ENOENT');
    expect(initErrors(channel)).toMatchObject([
      { data: { message: 'Session initialization failed: ENOENT: session store unreadable' } },
    ]);
    await channel.stop();
  });

  it.each([
    ['stopped', (channel: TuiInteractionChannel) => channel.stop()],
    ['shut down', (channel: TuiInteractionChannel) => channel.shutdown()],
  ])('says nothing about it once the channel is %s', async (_how, end) => {
    const channel = await startedChannel();
    await end(channel);
    initialization.reject(new Error('aborted'));
    await expect(channel.whenSessionReady()).rejects.toThrow('aborted');
    expect(initErrors(channel)).toEqual([]);
    await channel.stop();
  });

  it('shows nothing of a session that is initialized after the channel stopped', async () => {
    const channel = await startedChannel();
    await channel.stop();
    initialization.resolve();
    await channel.whenSessionReady();
    expect(channel.stateManager.contextState.usedTokens).toBe(0);
  });

  it('has no session to wait for before it is started', async () => {
    initialization.begin();
    const channel = new TuiInteractionChannel({
      host: testHost,
      cwd: PROJECT_DIR,
      provider: {} as IAIProvider,
    });
    await expect(channel.whenSessionReady()).rejects.toThrow('not been started');
    await channel.stop();
  });
});
