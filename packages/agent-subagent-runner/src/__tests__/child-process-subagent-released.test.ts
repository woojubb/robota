/**
 * `released` on a child-process job's handle: the child is gone and everything the parent held for it
 * is let go. The child is a stand-in emitter, so the order of its `exit` and `disconnect` is the
 * test's to choose; the parent store is a real sealing one, so the lease is the real lease.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestArtifactSealer } from '@robota-sdk/agent-core/testing';
import { createUserSessionStore } from '@robota-sdk/agent-framework/node';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChildProcessSubagentRunner } from '../index.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';
import type { IInProcessSubagentRunnerDeps } from '@robota-sdk/agent-framework';

const FORK_ID = 'session_fork_released';
const EVERYTHING = { lease: true, sandboxWatches: 1, sealingWatches: 1 };
const NOTHING = { lease: false, sandboxWatches: 0, sealingWatches: 0 };
const PROVIDER_DEFINITIONS: readonly IProviderDefinition[] = [
  { type: 'openai', destinationEnvironment: [], createProvider: () => ({}) as never },
];

class StandInChild extends EventEmitter {
  connected = true;
  /** Above every system's highest pid, so a signal sent to it by mistake reaches nothing. */
  pid: number | undefined = 2 ** 30;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly wasSentStart: Promise<void>;
  private onStart: () => void = () => undefined;

  constructor() {
    super();
    this.wasSentStart = new Promise((resolve) => {
      this.onStart = resolve;
    });
  }

  send(message: { readonly type: string }, callback?: (error: Error | null) => void): boolean {
    if (message.type === 'start') this.onStart();
    callback?.(null);
    return true;
  }

  exit(): void {
    this.exitCode = 0;
    this.emit('exit', 0, null);
  }

  disconnect(): void {
    this.connected = false;
    this.emit('disconnect');
  }
}

const next = vi.hoisted(() => ({ child: undefined as unknown }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => next.child,
}));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A fork job of a sealing parent, whose child is `child`, and what the parent holds for it. */
function startForkJob(
  child: StandInChild,
  permissionHandler?: IInProcessSubagentRunnerDeps['permissionHandler'],
) {
  next.child = child;
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'subagent-released-')));
  roots.push(cwd);
  const sealer = createTestArtifactSealer();
  const store = createUserSessionStore(join(cwd, 'sessions'), { sealing: { sealer } });
  store.save(
    {
      id: FORK_ID,
      cwd,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      messages: [],
    },
    { handoff: true, provenance: 'owner' },
  );
  const sandboxWatches = new Set<object>();
  const sealingWatches = new Set<object>();
  const watchIn = (watches: Set<object>) => () => {
    const watch = {};
    watches.add(watch);
    return () => {
      watches.delete(watch);
    };
  };
  const deps = {
    model: 'test-model',
    host: createTestFrameworkHost(),
    config: {
      defaultTrustLevel: 'moderate',
      currentProvider: 'openai',
      provider: { name: 'openai', model: 'test-model', apiKey: 'test-key' },
      permissions: { allow: [], deny: [] },
      env: {},
    },
    context: { agentsMd: '', projectNotesMd: '' },
    tools: [],
    customAgentRegistry: () => ({ name: 'tester', description: 'Tests', systemPrompt: 'Test.' }),
    resumeSessionStore: store,
    ...(permissionHandler !== undefined ? { permissionHandler } : {}),
  } as unknown as IInProcessSubagentRunnerDeps;
  const handle = new ChildProcessSubagentRunner(deps, {
    workerEntry: { execPath: process.execPath, args: [] },
    worktreeAdapter: {
      prepare: () => {
        throw new Error('not used');
      },
      isClean: () => true,
      remove: () => {},
    },
    providerDefinitions: PROVIDER_DEFINITIONS,
    logSealing: { sealer },
    watchParentSandboxSettings: watchIn(sandboxWatches),
    watchSealingKey: watchIn(sealingWatches),
  }).start({
    taskId: 'agent_1',
    request: {
      permissionPolicy: 'inherit-allowlist',
      agentType: 'tester',
      label: 'Tester',
      parentSessionId: 'session_1',
      mode: 'background',
      depth: 1,
      cwd,
      prompt: 'do work',
      resumeSessionId: FORK_ID,
    },
  });
  const held = () => ({
    lease: store.hasWriter(FORK_ID),
    sandboxWatches: sandboxWatches.size,
    sealingWatches: sealingWatches.size,
  });
  return { handle, held };
}

/** Every promise already able to settle has settled, and its reactions have run. */
const settlePromises = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('a child-process job says when nothing of it is left', () => {
  it.each([
    ['its exit is reported first', ['exit', 'disconnect']],
    ['its channel closes first', ['disconnect', 'exit']],
  ] as const)('settles after both ends of the child when %s', async (_name, [first, last]) => {
    const child = new StandInChild();
    const { handle, held } = startForkJob(child);
    child.emit('message', { type: 'ready' });
    await child.wasSentStart;
    let heldAtRelease: ReturnType<typeof held> | undefined;
    const released = handle.released?.then(() => {
      heldAtRelease = held();
    });

    child.emit('message', { type: 'result', output: 'done' });
    await handle.result;
    child[first]();
    await settlePromises();

    expect(heldAtRelease).toBeUndefined();
    expect(held()).toEqual(EVERYTHING);

    child[last]();
    await released;

    expect(heldAtRelease).toEqual(NOTHING);
  });

  it('settles for a child that never started, which reports neither end', async () => {
    const child = new StandInChild();
    child.pid = undefined;
    const { handle, held } = startForkJob(child);
    expect(held()).toEqual({ ...EVERYTHING, sealingWatches: 0 });

    child.emit('error', new Error('spawn ENOENT'));

    await expect(handle.result).rejects.toThrow('spawn ENOENT');
    await expect(handle.released).resolves.toBeUndefined();
    expect(held()).toEqual(NOTHING);
  });

  it('keeps what it holds through an error of a child that still runs', async () => {
    const child = new StandInChild();
    const { handle, held } = startForkJob(child);
    child.emit('message', { type: 'ready' });
    await child.wasSentStart;

    child.emit('error', new Error('kill EPERM'));
    await expect(handle.result).rejects.toThrow('kill EPERM');
    expect(held()).toEqual(EVERYTHING);

    child.exit();
    child.disconnect();
    await handle.released;

    expect(held()).toEqual(NOTHING);
  });

  it('settles after the result, also when the child is gone first', async () => {
    let answer: (allowed: boolean) => void = () => undefined;
    const child = new StandInChild();
    const { handle } = startForkJob(
      child,
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const order: string[] = [];
    void handle.result.then(() => order.push('result'));
    const released = handle.released?.then(() => order.push('released'));

    // The result waits for the parked question to be counted; the child does not.
    child.emit('message', { type: 'permission_request', requestId: 'ask-1', toolName: 'Bash' });
    child.emit('message', { type: 'result', output: 'done' });
    child.exit();
    child.disconnect();
    await settlePromises();
    expect(order).toEqual([]);

    answer(false);
    await released;

    expect(order).toEqual(['result', 'released']);
  });
});
