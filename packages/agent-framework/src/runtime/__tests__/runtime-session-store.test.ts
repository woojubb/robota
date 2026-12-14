import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { existsSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createAgentRuntime,
  createRestrictedWorkspaceProjectAccess,
  createStatelessRuntime,
} from '../../index.js';
import {
  createTrustedProjectAccessFixture,
  createTrustedProjectSessionStoreFixture,
} from '../../testing/trusted-project-state-fixture.js';

import type { InteractiveSession } from '../../index.js';
import {
  listedRecords,
  loadedRecordOrMissing,
} from '../../interactive/__tests__/session-load-helpers.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  ISessionListEntry,
  TSessionLoadOutcome,
} from '@robota-sdk/agent-interface/session';

const testHost = createTestFrameworkHost();

function createMemoryStore(): IInteractiveSessionStore {
  const records = new Map<string, IInteractiveSessionRecord>();
  return withHoldReadClaim({
    save(record: IInteractiveSessionRecord): void {
      records.set(record.id, record);
    },
    load(id: string): TSessionLoadOutcome {
      const record = records.get(id);
      return record === undefined ? { status: 'missing' } : { status: 'valid', record };
    },
    list(): readonly ISessionListEntry[] {
      return [...records.values()].map((record) => ({
        id: record.id,
        outcome: { status: 'valid' as const, record },
      }));
    },
    delete(id: string): void {
      records.delete(id);
    },
  });
}

async function completeTurn(session: InteractiveSession, prompt: string): Promise<string> {
  const handle = await session.submit(prompt);
  return (await handle.completed).response;
}

describe('agent runtime session-store inheritance', () => {
  const sessions: InteractiveSession[] = [];
  const scratchDirs: string[] = [];

  function scratchDir(): string {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'runtime-session-store-')));
    scratchDirs.push(cwd);
    return cwd;
  }

  function track(session: InteractiveSession): InteractiveSession {
    sessions.push(session);
    return session;
  }

  afterEach(async () => {
    for (const session of sessions.splice(0).reverse()) await session.shutdown();
    for (const cwd of scratchDirs.splice(0)) rmSync(cwd, { recursive: true, force: true });
  });

  it('reports and propagates the initial Restricted project-access decision', () => {
    const cwd = scratchDir();
    const projectAccess = createRestrictedWorkspaceProjectAccess('untrusted', cwd);
    const scripted = createScriptedProvider([]);
    const runtime = createAgentRuntime({
      host: testHost,
      cwd,
      provider: scripted.provider,
      projectAccess,
    });

    expect(runtime.projectAccess).toBe(projectAccess);
    expect(runtime.createSession({ model: 'test-model', bare: true }).getProjectAccess()).toBe(
      projectAccess,
    );
  });

  it('does not attach ambient user settings to an SDK runtime', () => {
    const cwd = scratchDir();
    const scripted = createScriptedProvider([]);
    const runtime = createAgentRuntime({ host: testHost, cwd, provider: scripted.provider });

    expect(runtime.commandHostAdapters.settings).toBeUndefined();

    const settings = { read: () => ({}), write: () => {} };
    const explicit = createAgentRuntime({
      host: testHost,
      cwd,
      provider: scripted.provider,
      commandHostAdapters: { settings },
    });
    expect(explicit.commandHostAdapters.settings).toBe(settings);
  });

  it('refuses trusted project access minted for a different runtime root', async () => {
    const trustedRoot = scratchDir();
    const runtimeRoot = scratchDir();
    const projectAccess = await createTrustedProjectAccessFixture(trustedRoot);
    const scripted = createScriptedProvider([]);

    expect(() =>
      createAgentRuntime({
        host: testHost,
        cwd: runtimeRoot,
        provider: scripted.provider,
        projectAccess,
      }),
    ).toThrow('Trusted project access does not cover the requested working directory.');
  });

  it('accepts an in-root runtime descendant whose name begins with two dots', async () => {
    const trustedRoot = scratchDir();
    const runtimeRoot = join(trustedRoot, '..cache');
    mkdirSync(runtimeRoot);
    const projectAccess = await createTrustedProjectAccessFixture(trustedRoot);
    const scripted = createScriptedProvider([]);

    expect(
      createAgentRuntime({
        host: testHost,
        cwd: runtimeRoot,
        provider: scripted.provider,
        projectAccess,
      }).projectAccess,
    ).toBe(projectAccess);
  });

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'inherits the runtime default store and resumes through it',
    async () => {
      const cwd = scratchDir();
      const projectStore = await createTrustedProjectSessionStoreFixture(cwd);
      const firstProvider = createScriptedProvider([{ text: 'stored context' }]);
      const firstRuntime = createAgentRuntime({
        host: testHost,
        cwd,
        provider: firstProvider.provider,
        sessionStore: projectStore,
      });
      const first = track(firstRuntime.createSession({ model: 'test-model', bare: true }));

      await expect(completeTurn(first, 'remember store')).resolves.toBe('stored context');
      const sessionId = first.getSession().getSessionId();
      await first.shutdown();

      expect(existsSync(join(cwd, '.agent', 'sessions', `${sessionId}.json`))).toBe(true);

      const secondProvider = createScriptedProvider([{ text: 'restored context' }]);
      const secondRuntime = createAgentRuntime({
        host: testHost,
        cwd,
        provider: secondProvider.provider,
        sessionStore: projectStore,
      });
      const second = track(
        secondRuntime.createSession({
          model: 'test-model',
          bare: true,
          resumeSessionId: sessionId,
        }),
      );

      await expect(completeTurn(second, 'recall store')).resolves.toBe('restored context');
      const requestContents = (secondProvider.requests[0] ?? []).map((message) => message.content);
      expect(requestContents).toContain('remember store');
      expect(requestContents).toContain('stored context');
      expect(second.getSession().getSessionId()).toBe(sessionId);
    },
  );

  it('uses an explicit per-session store instead of the runtime default', async () => {
    const cwd = scratchDir();
    const scripted = createScriptedProvider([{ text: 'custom store' }]);
    const runtimeStore = createMemoryStore();
    const runtime = createAgentRuntime({
      host: testHost,
      cwd,
      provider: scripted.provider,
      sessionStore: runtimeStore,
    });
    const customStore = createMemoryStore();
    const session = track(
      runtime.createSession({ model: 'test-model', bare: true, sessionStore: customStore }),
    );

    await completeTurn(session, 'use custom store');
    const sessionId = session.getSession().getSessionId();
    await session.shutdown();

    expect(loadedRecordOrMissing(customStore, sessionId)).toBeDefined();
    expect(loadedRecordOrMissing(runtimeStore, sessionId)).toBeUndefined();
  });

  it('allows explicit undefined to disable a runtime default store', async () => {
    const cwd = scratchDir();
    const scripted = createScriptedProvider([{ text: 'not persisted' }]);
    const runtimeStore = createMemoryStore();
    const runtime = createAgentRuntime({
      host: testHost,
      cwd,
      provider: scripted.provider,
      sessionStore: runtimeStore,
    });
    const session = track(
      runtime.createSession({ model: 'test-model', bare: true, sessionStore: undefined }),
    );

    await completeTurn(session, 'disable persistence');
    await session.shutdown();

    expect(listedRecords(runtimeStore)).toEqual([]);
    expect(existsSync(join(cwd, '.agent', 'sessions'))).toBe(false);
  });

  it('keeps omitted persistence disabled for stateless sessions', async () => {
    const cwd = scratchDir();
    const scripted = createScriptedProvider([{ text: 'stateless' }]);
    const runtime = createStatelessRuntime({ host: testHost, cwd, provider: scripted.provider });
    const session = track(runtime.createSession({ model: 'test-model' }));

    await completeTurn(session, 'stay stateless');
    await session.shutdown();

    expect(runtime.sessionStore).toBeUndefined();
    expect(existsSync(join(cwd, '.agent', 'sessions'))).toBe(false);
  });

  it('allows a stateless runtime session to opt into a custom store', async () => {
    const cwd = scratchDir();
    const scripted = createScriptedProvider([{ text: 'opted in' }]);
    const runtime = createStatelessRuntime({ host: testHost, cwd, provider: scripted.provider });
    const customStore = createMemoryStore();
    const session = track(
      runtime.createSession({ model: 'test-model', sessionStore: customStore }),
    );

    await completeTurn(session, 'enable persistence');
    const sessionId = session.getSession().getSessionId();
    await session.shutdown();

    expect(loadedRecordOrMissing(customStore, sessionId)).toBeDefined();
  });
});
