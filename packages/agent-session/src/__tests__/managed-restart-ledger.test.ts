import { describe, expect, it } from 'vitest';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IToolSchema,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';

import type { IManagedRestartCheckpoint } from '../managed-restart-checkpoint.js';
import {
  createManagedRestartCheckpoint,
  managedPositionDigest,
  verifyManagedRestart,
} from '../managed-restart-checkpoint.js';
import { retireRestartPosition, sealRestartPosition } from '../managed-restart-ledger.js';
import { framesAreOwnedBySession, SESSION_OWNER_VERSION } from '../session-owner.js';
import { inMemorySessionJournal } from './in-memory-session-journal.js';

const SESSION_ID = 'ledger-session';
const EXECUTION = 'exec-1';
const MODEL = 'fixture-model';

const position: IManagedRestartPosition = {
  claims: { after: 'completed', messageId: 'reply-1' },
  state: {
    kind: 'fixture',
    version: 3,
    value: { cursor: 'abc', nested: { list: [1, 'two', null, true] }, empty: {} },
  },
};

const binding: IManagedConnectionBinding = {
  version: 1,
  sessionId: SESSION_ID,
  connectionId: 'connection-1',
  revision: 1,
  actionFrontier: [],
  frameIds: [],
};

function conversation(): ISessionConversationSnapshot {
  const at = new Date('2026-01-01T00:00:00.000Z');
  const messages: TUniversalMessage[] = [
    {
      id: 'prompt-1',
      role: 'user',
      content: 'go',
      state: 'complete',
      timestamp: at,
      metadata: { executionId: EXECUTION },
    },
    {
      id: 'reply-1',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: at,
      metadata: { executionId: EXECUTION, providerId: 'ledger-provider', modelId: MODEL },
    },
  ];
  return { id: SESSION_ID, cwd: '/tmp', messages };
}

function provider(overrides: { version?: string } = {}) {
  return createScriptedManagedProvider([], {
    name: 'ledger-provider',
    version: overrides.version ?? 'v1',
    continuation: 'restartable',
    position: () => position,
  }).provider;
}

const noTools: readonly IToolSchema[] = [];

async function checkpoint(): Promise<IManagedRestartCheckpoint> {
  const made = await createManagedRestartCheckpoint({
    snapshot: conversation(),
    provider: provider(),
    model: MODEL,
    binding,
    tools: noTools,
    readJournal: async () => [],
    settledActions: [],
    frameIds: [],
  });
  if (!made) throw new Error('Expected a checkpoint');
  return made;
}

function port(journal = inMemorySessionJournal()) {
  return { journal, assertWriter: () => undefined };
}

describe('the restart ledger over a journal that keeps nothing on disk', () => {
  it('seals the evidence first and only then names the execution', async () => {
    const held = port();
    const made = await checkpoint();
    let sealedBeforeAdvance = false;
    await sealRestartPosition(held, EXECUTION, made, () => {
      sealedBeforeAdvance =
        held.journal.restartPosition.current() === undefined && held.journal.log.length === 1;
    });
    expect(sealedBeforeAdvance).toBe(true);
    expect(held.journal.log).toEqual([`seal:${EXECUTION}`, `advance:${EXECUTION}`]);
    expect(held.journal.restartPosition.current()).toBe(EXECUTION);
    expect(await held.journal.sealOf(EXECUTION)).toMatchObject({
      reason: 'completed',
      evidence: { outcome: 'completed', position },
    });
  });

  it('seals again idempotently and keeps the position', async () => {
    const held = port();
    const made = await checkpoint();
    await sealRestartPosition(held, EXECUTION, made);
    await expect(sealRestartPosition(held, EXECUTION, made)).resolves.toBeUndefined();
    expect(held.journal.restartPosition.current()).toBe(EXECUTION);
  });

  it('refuses a second position while one is current and leaves the first as it was', async () => {
    const held = port();
    const made = await checkpoint();
    await sealRestartPosition(held, EXECUTION, made);
    await expect(
      sealRestartPosition(held, 'exec-2', { ...made, executionId: 'exec-2' }),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_CONFLICT' });
    expect(held.journal.restartPosition.current()).toBe(EXECUTION);
  });

  it('retires the position only when it names the expected execution', async () => {
    const held = port();
    await sealRestartPosition(held, EXECUTION, await checkpoint());
    expect(() => retireRestartPosition(held, 'exec-other')).toThrow(/no longer current/u);
    expect(held.journal.restartPosition.current()).toBe(EXECUTION);
    retireRestartPosition(held, EXECUTION);
    expect(held.journal.restartPosition.current()).toBeUndefined();
    // With nothing current an unconditional retirement is a no-op and a conditional one is refused.
    expect(() => retireRestartPosition(held)).not.toThrow();
    expect(() => retireRestartPosition(held, EXECUTION)).toThrow(/no longer current/u);
  });

  it('retires whatever is current when no execution is expected', async () => {
    const held = port();
    await sealRestartPosition(held, EXECUTION, await checkpoint());
    retireRestartPosition(held);
    expect(held.journal.restartPosition.current()).toBeUndefined();
  });

  it('asks the writer claim before it moves the position and not when nothing moves', async () => {
    const journal = inMemorySessionJournal();
    const asked: string[] = [];
    const held = { journal, assertWriter: () => void asked.push('writer') };
    retireRestartPosition(held);
    expect(asked).toEqual([]);
    await sealRestartPosition(held, EXECUTION, await checkpoint());
    expect(asked).toEqual(['writer']);
    const lost = {
      journal,
      assertWriter: () => {
        throw new Error('writer claim lost');
      },
    };
    expect(() => retireRestartPosition(lost)).toThrow(/writer claim lost/u);
    expect(journal.restartPosition.current()).toBe(EXECUTION);
  });
});

describe('verifying a sealed restart position over the same journal', () => {
  async function sealed(mutate?: (evidence: Record<string, unknown>) => unknown) {
    const held = port(inMemorySessionJournal());
    const made = await checkpoint();
    const evidence = JSON.parse(JSON.stringify(made)) as Record<string, unknown>;
    const stored = mutate ? (mutate(evidence) as Record<string, unknown>) : evidence;
    await held.journal.seal(EXECUTION, { reason: 'completed', evidence: stored as never });
    expect(held.journal.restartPosition.advanceIfNone(EXECUTION, () => undefined)).toBe(true);
    return held;
  }
  const verify = (
    held: ReturnType<typeof port>,
    overrides: { version?: string; model?: string; tools?: IToolSchema[] } = {},
  ) =>
    verifyManagedRestart({
      port: held,
      snapshot: conversation(),
      provider: provider(overrides.version === undefined ? {} : { version: overrides.version }),
      model: overrides.model ?? MODEL,
      tools: overrides.tools ?? noTools,
    });

  it('hands the provider its opaque state back exactly as it gave it', async () => {
    const result = await verify(await sealed());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.checkpoint.position).toEqual(position);
    expect(result.checkpoint.positionDigest).toBe(managedPositionDigest(position));
  });

  it('reads a state that changed on disk as unreadable, before the provider could see it', async () => {
    const held = await sealed((evidence) => ({
      ...evidence,
      position: { ...position, state: { ...position.state, value: { cursor: 'changed' } } },
    }));
    expect(await verify(held)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it.each([
    ['the provider version', { version: 'v2' }, 'provider-version'],
    ['the model', { model: 'another-model' }, 'model'],
    [
      'the tools',
      { tools: [{ name: 'x', description: 'x', parameters: { type: 'object', properties: {} } }] },
      'tools',
    ],
  ] as const)('names %s when it changed', async (_what, change, reason) => {
    expect(await verify(await sealed(), change as never)).toEqual({ ok: false, reason });
  });

  it('refuses claims that do not describe the saved reply', async () => {
    const held = await sealed((evidence) => {
      const changed = { ...position, claims: { after: 'completed', messageId: 'another-reply' } };
      return {
        ...evidence,
        position: changed,
        positionDigest: managedPositionDigest(changed as never),
      };
    });
    expect(await verify(held)).toEqual({ ok: false, reason: 'claims' });
  });

  it('names no position when none is current', async () => {
    const held = await sealed();
    retireRestartPosition(held);
    expect(await verify(held)).toEqual({ ok: false, reason: 'no-position' });
  });
});

describe("the Session's owner stamp", () => {
  it('is judged by the Session, so a different stamp version is refused with no core change', () => {
    const owner = (version: number) => ({
      kind: 'agent-session',
      version,
      state: { sessionId: SESSION_ID, cwd: '/tmp', peerTurn: false, executionId: EXECUTION },
    });
    const expected = { sessionId: SESSION_ID, cwd: '/tmp', executionId: EXECUTION };
    expect(framesAreOwnedBySession({ owners: [owner(SESSION_OWNER_VERSION)] }, expected)).toBe(
      true,
    );
    expect(framesAreOwnedBySession({ owners: [owner(SESSION_OWNER_VERSION + 1)] }, expected)).toBe(
      false,
    );
    expect(framesAreOwnedBySession({ owners: [undefined] }, expected)).toBe(false);
    expect(framesAreOwnedBySession({ owners: [] }, expected)).toBe(true);
  });
});
