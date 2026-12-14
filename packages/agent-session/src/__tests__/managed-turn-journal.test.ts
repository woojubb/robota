import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ExecutionRecoveryError,
  FunctionTool,
  isManagedRunProvider,
  sha256Hex,
} from '@robota-sdk/agent-core';
import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedToolBatch,
} from '@robota-sdk/agent-core';

import {
  createScriptedManagedProvider,
  managedFinalReply,
  managedToolFrame,
} from '@robota-sdk/agent-core/testing';
import type {
  IScriptedManagedProviderOptions,
  TManagedRunStep,
} from '@robota-sdk/agent-core/testing';
import { abandonUnresolvedExecutions, runJournaledTurn } from '../managed-turn-journal.js';
import {
  decodeManagedRestartCheckpoint,
  managedConversationDigest,
  managedPositionDigest,
  verifyManagedRestart,
} from '../managed-restart-checkpoint.js';
import { NodeExecutionJournalStore, NodeSessionStore } from '../node.js';
import { Session } from '../session.js';
import { SessionBusyError } from '../turn-claim.js';
import type { ISessionOptions } from '../session-types.js';
import type { ISessionLogger } from '../session-logger.js';
import type { TRestartRefusal } from '../managed-continuation-ended.js';

const SESSION_ID = 'managed-session';
const sessions: Session[] = [];
let baseDir: string;

beforeEach(() => {
  baseDir = mkdtempSync(join(tmpdir(), 'managed-journal-'));
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
  rmSync(baseDir, { recursive: true, force: true });
});

/** What a restartable fixture proves after a turn that ended in `final-<content>`. */
const completedPosition = (
  messageId: string,
  boundary = 'native-boundary',
): IManagedRestartPosition => ({
  claims: { after: 'completed', messageId },
  state: { kind: 'fixture', version: 1, value: { boundary, nested: { list: [1, 'two', null] } } },
});
const afterFirstTurn = () => completedPosition('final-done');
/** The position after the n-th turn of a conversation whose turns answer `turn-<n>`. */
const afterTurn = (binding: IManagedConnectionBinding) =>
  completedPosition(`final-turn-${binding.revision}`);

/** Replace a sealed evidence's position and keep its digest honest, as a host that wrote it would. */
function withPosition(
  evidence: Record<string, unknown>,
  change: (position: Record<string, any>) => void,
): Record<string, unknown> {
  const position = structuredClone(evidence.position) as Record<string, any>;
  change(position);
  return { ...evidence, position, positionDigest: managedPositionDigest(position as never) };
}

const frame = (id: string, callId: string, value: number) =>
  managedToolFrame(id, [[callId, value]]);
const answer = (content: string) => managedFinalReply(`final-${content}`, content);

/** A process: a fresh Session and a fresh store instance over the same directory. */
function process_(
  run: TManagedRunStep,
  options: Partial<
    Pick<
      ISessionOptions,
      | 'permissions'
      | 'checkpointHistory'
      | 'sessionStore'
      | 'model'
      | 'tools'
      | 'hooks'
      | 'hookTypeExecutors'
      | 'sessionLogger'
    >
  > = {},
  managed: Partial<
    Pick<IScriptedManagedProviderOptions, 'continuation' | 'position' | 'version'>
  > = {},
) {
  const { provider, released, sealed } = createScriptedManagedProvider([run], {
    name: 'managed-fixture',
    version: 'fixture',
    ...managed,
  });
  vi.spyOn(provider, 'prepare');
  const effect = vi.fn(async (value: number) => `effect:${value}`);
  const session = new Session({
    cwd: '/tmp',
    sessionId: SESSION_ID,
    model: 'fixture-model',
    provider,
    systemMessage: 'Fixture',
    autoCompactThreshold: false,
    hookTypeExecutors: [],
    terminal: {
      write: vi.fn(),
      writeLine: vi.fn(),
      writeMarkdown: vi.fn(),
      writeError: vi.fn(),
      prompt: vi.fn(async () => ''),
      select: vi.fn(async () => 0),
      spinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
    },
    tools: [
      new FunctionTool(
        {
          name: 'act',
          description: 'Record a fixture action',
          parameters: { type: 'object', properties: { value: { type: 'number' } } },
        },
        async (parameters) => effect(Number(parameters.value)),
      ),
    ],
    permissions: { allow: ['act'], deny: [], ask: [] },
    ...options,
  });
  sessions.push(session);
  const journal = new NodeExecutionJournalStore(baseDir, { sealing: 'plain' }).forSession(
    SESSION_ID,
  );
  return { session, provider, effect, journal, released, sealed };
}

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition was never met');
}

describe('Session.runRecoverable native checkpoint authorization', () => {
  it.each(['restart fence', 'seal callback'] as const)(
    'keeps a turn ephemeral without a %s',
    async (missing) => {
      const captureRestartPosition = vi.fn(afterFirstTurn);
      const p = process_(
        async () => answer('done'),
        { checkpointHistory: () => undefined },
        {
          continuation: 'restartable',
          position: captureRestartPosition,
        },
      );
      const journalWithoutRestart = {
        append: p.journal.append.bind(p.journal),
        read: p.journal.read.bind(p.journal),
        unresolved: p.journal.unresolved.bind(p.journal),
        seal: p.journal.seal.bind(p.journal),
        sealOf: p.journal.sealOf.bind(p.journal),
      } as never;
      const seal = vi.fn(async () => undefined);
      await expect(
        p.session.runRecoverable('go', {
          executionJournal: p.journal,
          managedRestartHost: {
            journal: missing === 'restart fence' ? journalWithoutRestart : p.journal,
            assertWriter: () => undefined,
          },
          ...(missing === 'seal callback' ? {} : { sealManagedCheckpoint: seal }),
        }),
      ).resolves.toEqual({ status: 'completed', response: 'done' });
      expect(p.provider.prepare).toHaveBeenCalledOnce();
      expect(vi.mocked(p.provider.prepare).mock.calls[0]?.[0]).not.toHaveProperty(
        'checkpointNativeRestart',
      );
      expect(captureRestartPosition).not.toHaveBeenCalled();
      expect(seal).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      reason: 'the writer claim was lost',
      assertWriter: () => {
        throw new Error('Writer claim lost');
      },
      failure: /writer claim lost/iu,
    },
    {
      reason: 'the writer assertion is asynchronous',
      assertWriter: async () => undefined,
      failure: /must acknowledge synchronously/u,
    },
  ])('does not call the provider when $reason', async ({ assertWriter, failure }) => {
    const p = process_(
      async () => answer('done'),
      { checkpointHistory: () => undefined },
      {
        continuation: 'restartable',
        position: afterFirstTurn,
      },
    );
    await expect(
      p.session.runRecoverable('go', {
        executionJournal: p.journal,
        managedRestartHost: {
          journal: p.journal,
          assertWriter,
        },
        sealManagedCheckpoint: async () => undefined,
      }),
    ).rejects.toThrow(failure);
    expect(p.provider.prepare).not.toHaveBeenCalled();
  });
});

describe('a managed turn through the durable journal', () => {
  it('seals a completed execution so nothing is left unresolved', async () => {
    const p = process_(async (_input, host) => {
      await host.execute(frame('frame-1', 'call-1', 1));
      return answer('done');
    });
    expect(isManagedRunProvider(p.session.getExecutionProvider())).toBe(true);
    await expect(runJournaledTurn(p.session, p.journal, 'go')).resolves.toBe('done');
    expect(p.effect).toHaveBeenCalledOnce();
    expect(await p.journal.unresolved()).toEqual([]);
    // A restarted process sees the same: nothing to abandon.
    const reopened = new NodeExecutionJournalStore(baseDir, { sealing: 'plain' }).forSession(
      SESSION_ID,
    );
    expect(await reopened.unresolved()).toEqual([]);
  });

  it('seals a native position only after the conversation and effects are saved', async () => {
    const nativePosition = afterFirstTurn();
    const sessionStore = new NodeSessionStore(baseDir, { sealing: 'plain' });
    const captureRestartPosition = vi.fn(() => {
      expect(p.session.isRunning()).toBe(true);
      expect(sessionStore.load(SESSION_ID)).toMatchObject({
        status: 'valid',
        record: {
          messages: expect.arrayContaining([
            expect.objectContaining({ role: 'assistant', content: 'done' }),
          ]),
        },
      });
      return nativePosition;
    });
    const p = process_(
      async (_input, host) => {
        await host.execute(frame('frame-1', 'call-1', 1));
        await host.execute(frame('frame-2', 'call-2', 2));
        return answer('done');
      },
      { sessionStore },
      { continuation: 'restartable', position: captureRestartPosition },
    );

    const seal = p.journal.seal.bind(p.journal);
    vi.spyOn(p.journal, 'seal').mockImplementation(async (executionId, outcome) => {
      expect(p.session.isRunning()).toBe(true);
      // The provider hears of the seal only once the host's seal was acknowledged.
      expect(p.sealed).toEqual([]);
      const sealedExecution = await seal(executionId, outcome);
      expect(p.sealed).toEqual([]);
      return sealedExecution;
    });
    await expect(
      runJournaledTurn(p.session, p.journal, 'private prompt', {
        assertManagedRestartWriter: () => undefined,
      }),
    ).resolves.toBe('done');
    expect(p.sealed).toHaveLength(1);
    expect(p.sealed[0]).toMatchObject({ sessionId: SESSION_ID, revision: 1 });
    const reopenedSession = new NodeSessionStore(baseDir, { sealing: 'plain' }).load(SESSION_ID);
    if (reopenedSession.status !== 'valid') throw new Error('Expected saved conversation');
    const { id, cwd, messages, pendingExecution } = reopenedSession.record;
    const executionId = messages.at(-1)?.metadata?.executionId as string;
    const conversationDigest = managedConversationDigest({ id, cwd, messages, pendingExecution });
    expect(conversationDigest).toMatch(/^[0-9a-f]{64}$/u);
    const reopened = new NodeExecutionJournalStore(baseDir, { sealing: 'plain' }).forSession(
      SESSION_ID,
    );
    const saved = await reopened.sealOf(executionId);
    const settledActions = (await reopened.read(executionId)).flatMap((record) =>
      record.kind === 'tool-result' ? [record.actionId] : [],
    );
    expect(settledActions).toHaveLength(2);
    expect(p.effect).toHaveBeenCalledTimes(2);
    expect(captureRestartPosition).toHaveBeenCalledOnce();
    expect(p.journal.seal).toHaveBeenCalledOnce();
    expect(saved).toMatchObject({
      reason: 'completed',
      evidence: {
        outcome: 'completed',
        executionId,
        cwd: '/tmp',
        provider: 'managed-fixture',
        providerVersion: 'fixture',
        model: 'fixture-model',
        binding: {
          sessionId: SESSION_ID,
          revision: 1,
          actionFrontier: settledActions,
          frameIds: ['frame-1', 'frame-2'],
        },
        position: nativePosition,
        positionDigest: managedPositionDigest(nativePosition),
        conversationDigest,
        toolDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
        journalDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
      },
    });
    const sealPath = join(
      baseDir,
      'journals',
      SESSION_ID,
      `${Buffer.from(executionId).toString('hex')}.sealed`,
    );
    expect(readFileSync(sealPath, 'utf8')).not.toContain('private prompt');
    expect(await reopened.seal(executionId, { reason: 'completed' })).toEqual(saved);
    await expect(
      reopened.seal(executionId, {
        reason: 'completed',
        evidence: { ...saved!.evidence, positionDigest: 'a'.repeat(64) },
      }),
    ).rejects.toMatchObject({ code: 'sealed' });
    // The journal stores the evidence unread: it returns exactly what the host sealed.
    expect(
      decodeManagedRestartCheckpoint(saved!.evidence, { executionId, sessionId: SESSION_ID }),
    ).toMatchObject({ position: nativePosition });
    expect(saved!.evidence).toEqual(JSON.parse(readFileSync(sealPath, 'utf8')).evidence);
  });

  it('creates and loads a restart position over frames that record their own usage', async () => {
    const position = afterFirstTurn();
    const sessionStore = new NodeSessionStore(baseDir, { sealing: 'plain' });
    const writer = { assertManagedRestartWriter: () => undefined };
    const managed = { continuation: 'restartable' } as const;
    const usage = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };
    const first = process_(
      async (_input, host) => {
        for (const [index, id] of ['frame-1', 'frame-2'].entries()) {
          await host.emit({ kind: 'usage', frameId: id, usage });
          await host.execute(frame(id, `call-${index + 1}`, index + 1));
        }
        await host.emit({
          kind: 'usage',
          frameId: 'final-done',
          usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
        });
        return answer('done');
      },
      { sessionStore },
      { ...managed, position: () => position },
    );
    await expect(runJournaledTurn(first.session, first.journal, 'go', writer)).resolves.toBe(
      'done',
    );
    const saved = sessionStore.load(SESSION_ID);
    if (saved.status !== 'valid') throw new Error('Expected saved conversation');
    const replies = saved.record.messages.filter((message) => message.role === 'assistant');
    expect(replies.map((message) => message.metadata)).toEqual([
      expect.objectContaining({ inputTokens: 8, outputTokens: 2, usageProvenance: 'complete' }),
      expect.objectContaining({ inputTokens: 8, outputTokens: 2, usageProvenance: 'complete' }),
      expect.objectContaining({ inputTokens: 5, outputTokens: 1, usageProvenance: 'complete' }),
    ]);
    const executionId = replies.at(-1)?.metadata?.executionId;
    if (typeof executionId !== 'string') throw new Error('Expected journal identity');
    expect(await first.journal.sealOf(executionId)).toMatchObject({
      reason: 'completed',
      evidence: { position, binding: { frameIds: ['frame-1', 'frame-2'] } },
    });

    const following = process_(
      async () => answer('follow-up'),
      { sessionStore },
      { ...managed, position: () => undefined },
    );
    following.session.restoreConversation(saved.record);
    await expect(
      runJournaledTurn(following.session, following.journal, 'again', writer),
    ).resolves.toBe('follow-up');
    expect(vi.mocked(following.provider.prepare).mock.calls[0]?.[0].restart).toEqual(position);
  });

  it.each([
    'verified',
    'mismatched host reply',
    'mismatched captured prompt',
    'mismatched persisted reply',
    'settled tool call',
  ] as const)('restores an interrupted turn only with exact evidence (%s)', async (mode) => {
    const prompt = 'private prompt';
    const partial = { id: 'partial-id', content: '  partial reply\n' };
    const position: IManagedRestartPosition = {
      claims: {
        after: 'interrupted',
        messageId: mode === 'mismatched host reply' ? 'different-id' : partial.id,
        promptDigest: sha256Hex(
          mode === 'mismatched captured prompt' ? 'different prompt' : prompt,
        ),
        replyDigest: sha256Hex(partial.content),
      },
      state: { kind: 'fixture', version: 1, value: { boundary: 'native-interrupt' } },
    };
    const sessionStore = new NodeSessionStore(baseDir, { sealing: 'plain' });
    const writer = { assertManagedRestartWriter: () => undefined };
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const first = process_(
      async (_input, host) => {
        if (mode === 'settled tool call') await host.execute(frame('frame-1', 'call-1', 1));
        const stopped = new Promise<void>((resolve) =>
          host.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        markStarted();
        await stopped;
        return { kind: 'interrupted', partial };
      },
      { sessionStore },
      {
        continuation: 'restartable',
        position: () => position,
      },
    );
    const running = runJournaledTurn(first.session, first.journal, prompt, writer);
    const cancelled = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    first.session.abort();
    await cancelled;
    const saved = sessionStore.load(SESSION_ID);
    if (saved.status !== 'valid') throw new Error('Expected saved conversation');
    const reply = saved.record.messages.at(-1);
    expect(reply).toMatchObject({ ...partial, role: 'assistant', state: 'interrupted' });
    const executionId = reply?.metadata?.executionId;
    if (typeof executionId !== 'string') throw new Error('Expected journal identity');
    const seal = await first.journal.sealOf(executionId);
    if (mode === 'verified' || mode === 'mismatched persisted reply') {
      const checkpoint = seal?.evidence;
      if (!checkpoint) throw new Error('Expected interrupted checkpoint');
      expect(seal).toMatchObject({
        reason: 'failed',
        records: 0,
        evidence: {
          outcome: 'interrupted',
          binding: { revision: 1, actionFrontier: [], frameIds: [] },
          position,
        },
      });
      const identity = { executionId, sessionId: SESSION_ID };
      expect(decodeManagedRestartCheckpoint(checkpoint, identity)).toBeDefined();
      const { outcome: _outcome, ...completion } = checkpoint;
      expect(decodeManagedRestartCheckpoint(completion, identity)).toBeUndefined();
      expect(
        decodeManagedRestartCheckpoint(
          withPosition(checkpoint, (saved) => (saved.claims.extra = true)),
          identity,
        ),
      ).toBeUndefined();
      if (mode === 'mismatched persisted reply') {
        const sealPath = join(
          baseDir,
          'journals',
          SESSION_ID,
          `${Buffer.from(executionId).toString('hex')}.sealed`,
        );
        writeFileSync(
          sealPath,
          JSON.stringify({
            ...JSON.parse(readFileSync(sealPath, 'utf8')),
            evidence: withPosition(checkpoint, (saved) => {
              saved.claims.replyDigest = sha256Hex('different reply');
            }),
          }),
        );
      }
    } else {
      expect(seal?.evidence).toBeUndefined();
    }
    expect(await first.journal.unresolved()).toEqual([]);
    const following = process_(
      async () => answer('follow-up'),
      { sessionStore },
      {
        continuation: 'restartable',
        position: () => undefined,
      },
    );
    following.session.restoreConversation(saved.record);
    if (mode === 'verified') {
      await expect(
        runJournaledTurn(following.session, following.journal, 'again', writer),
      ).resolves.toBe('follow-up');
      expect(vi.mocked(following.provider.prepare).mock.calls[0]?.[0].restart).toEqual(position);
    } else {
      await expect(
        runJournaledTurn(following.session, following.journal, 'again', writer),
      ).rejects.toThrow('No verified native restart position is available');
      expect(following.provider.prepare).not.toHaveBeenCalled();
    }
  });

  it.each([
    'same process',
    'reopened process',
    'altered saved failure',
    'mismatched captured cursor',
    'mismatched persisted cursor',
  ] as const)('uses only matching native failure evidence in the %s', async (mode) => {
    const position: IManagedRestartPosition = {
      claims: { after: 'rejected', messageId: 'native-error' },
      state: { kind: 'fixture', version: 1, value: { boundary: 'native-error' } },
    };
    const mismatched: IManagedRestartPosition = {
      ...position,
      claims: { after: 'rejected', messageId: 'different-native-boundary' },
    };
    const sessionStore = new NodeSessionStore(baseDir, { sealing: 'plain' });
    const writer = { assertManagedRestartWriter: () => undefined };
    const managed = {
      continuation: 'restartable' as const,
      position: (binding: { revision: number }) => {
        if (binding.revision !== 1) return undefined;
        return mode === 'mismatched captured cursor' ? mismatched : position;
      },
    };
    const continuation = vi.fn(async (_input: IManagedTurnInput) => answer('follow-up'));
    const first = process_(
      async (input, host) => {
        if (input.binding.revision === 0) {
          return {
            kind: 'rejected',
            messageId: position.claims.messageId,
            failure: { status: 400 },
          };
        }
        return continuation(input);
      },
      { sessionStore },
      managed,
    );

    await expect(runJournaledTurn(first.session, first.journal, 'try', writer)).rejects.toThrow(
      'The model service rejected the request (HTTP 400).',
    );
    expect(first.effect).not.toHaveBeenCalled();
    expect(first.session.getPendingExecution()).toBeUndefined();
    const saved = sessionStore.load(SESSION_ID);
    if (saved.status !== 'valid') throw new Error('Expected saved conversation');
    const failure = saved.record.messages.at(-1);
    expect(failure).toMatchObject({
      id: position.claims.messageId,
      role: 'assistant',
      metadata: { providerError: true },
    });
    const executionId = failure?.metadata?.executionId;
    if (typeof executionId !== 'string') throw new Error('Expected journal identity');
    const seal = await first.journal.sealOf(executionId);
    if (mode === 'mismatched captured cursor') {
      expect(seal).toMatchObject({ reason: 'failed', records: 1 });
      expect(seal?.evidence).toBeUndefined();
      return;
    }
    expect(seal).toMatchObject({
      reason: 'failed',
      records: 1,
      evidence: {
        outcome: 'rejected',
        binding: { revision: 1, actionFrontier: [], frameIds: [] },
        position,
      },
    });
    expect(await first.journal.unresolved()).toEqual([]);
    if (mode === 'mismatched persisted cursor') {
      const sealPath = join(
        baseDir,
        'journals',
        SESSION_ID,
        `${Buffer.from(executionId).toString('hex')}.sealed`,
      );
      const savedSeal = JSON.parse(readFileSync(sealPath, 'utf8')) as Record<string, unknown>;
      writeFileSync(
        sealPath,
        JSON.stringify({
          ...savedSeal,
          evidence: withPosition(seal!.evidence!, (saved) => (saved.claims = mismatched.claims)),
        }),
      );
    }

    let continuing = first;
    if (mode !== 'same process') {
      continuing = process_((input) => continuation(input), { sessionStore }, managed);
      const restored =
        mode === 'altered saved failure'
          ? {
              ...saved.record,
              messages: saved.record.messages.map((message) =>
                message.id === position.claims.messageId
                  ? { ...message, content: 'The saved failure was altered.' }
                  : message,
              ),
            }
          : saved.record;
      continuing.session.restoreConversation(restored);
    }
    if (mode === 'altered saved failure' || mode === 'mismatched persisted cursor') {
      await expect(
        runJournaledTurn(continuing.session, continuing.journal, 'again', writer),
      ).rejects.toThrow('No verified native restart position is available');
      expect(continuation).not.toHaveBeenCalled();
      return;
    }
    await expect(
      runJournaledTurn(continuing.session, continuing.journal, 'again', writer),
    ).resolves.toBe('follow-up');
    expect(continuation).toHaveBeenCalledOnce();
    const nextInput = continuation.mock.calls[0]?.[0];
    expect(nextInput?.binding.revision).toBe(1);
    expect(nextInput?.restart).toEqual(mode === 'reopened process' ? position : undefined);
  });

  it('does not accept a rejection after host tool work', async () => {
    const captureRestartPosition = vi.fn();
    const p = process_(
      async (_input, host) => {
        await host.execute(frame('frame-1', 'call-1', 1));
        return { kind: 'rejected', messageId: 'native-error', failure: { status: 400 } };
      },
      { checkpointHistory: () => undefined },
      { continuation: 'restartable', position: captureRestartPosition },
    );
    const writer = { assertManagedRestartWriter: () => undefined };
    await expect(runJournaledTurn(p.session, p.journal, 'try', writer)).rejects.toThrow(
      'rejected the turn after a frame',
    );
    expect(p.effect).toHaveBeenCalledOnce();
    expect(captureRestartPosition).not.toHaveBeenCalled();
    await expect(runJournaledTurn(p.session, p.journal, 'again', writer)).rejects.toThrow(
      'This conversation cannot continue',
    );
    expect(p.provider.prepare).toHaveBeenCalledOnce();
  });

  it('flushes an existing revocation after an interrupted directory sync', async () => {
    const p = process_(
      async () => answer('done'),
      { checkpointHistory: () => undefined },
      {
        continuation: 'restartable',
        position: afterFirstTurn,
      },
    );
    await runJournaledTurn(p.session, p.journal, 'go', {
      assertManagedRestartWriter: () => undefined,
    });
    const executionId = p.session.getConversationSnapshot().messages.at(-1)?.metadata
      ?.executionId as string;
    const journalDirectory = join(baseDir, 'journals', SESSION_ID);
    const syncDirectory = vi.fn((directory: string) => {
      if (directory === journalDirectory) throw new Error('directory sync interrupted');
    });
    const restart = new NodeExecutionJournalStore(baseDir, {
      sealing: 'plain',
      io: { syncDirectory },
    }).forSession(SESSION_ID).restartPosition;
    expect(() => restart.retireIfCurrent(() => undefined, executionId)).toThrow(
      /new content is in place/u,
    );
    expect(restart.current()).toBeUndefined();

    syncDirectory.mockImplementation(() => undefined);
    expect(restart.retireIfCurrent(() => undefined)).toBe(false);
    expect(syncDirectory.mock.calls.filter(([path]) => path === journalDirectory)).toHaveLength(2);
  });

  it('does not tell the provider a position was sealed when the host could not seal it', async () => {
    const p = process_(
      async () => answer('done'),
      { checkpointHistory: () => undefined },
      {
        continuation: 'restartable',
        position: afterFirstTurn,
      },
    );
    const seal = vi.spyOn(p.journal, 'seal').mockRejectedValue(new Error('seal refused'));
    // The turn is already committed, so only the position is lost.
    await expect(
      runJournaledTurn(p.session, p.journal, 'go', { assertManagedRestartWriter: () => undefined }),
    ).resolves.toBe('done');
    expect(seal).toHaveBeenCalledOnce();
    expect(p.sealed).toEqual([]);
  });

  it('seals an acknowledged native turn without tool calls and skips a failed save', async () => {
    let failSave = false;
    const captureRestartPosition = vi.fn(afterFirstTurn);
    const p = process_(
      async () => answer('done'),
      {
        checkpointHistory: () => {
          if (failSave) throw new Error('conversation write failed');
        },
      },
      { continuation: 'restartable', position: captureRestartPosition },
    );
    await expect(
      runJournaledTurn(p.session, p.journal, 'go', { assertManagedRestartWriter: () => undefined }),
    ).resolves.toBe('done');
    const executionId = p.session.getConversationSnapshot().messages.at(-1)?.metadata
      ?.executionId as string;
    expect(await p.journal.sealOf(executionId)).toMatchObject({
      reason: 'completed',
      records: 0,
      evidence: { executionId, binding: { actionFrontier: [], frameIds: [] } },
    });
    failSave = true;
    await expect(
      runJournaledTurn(p.session, p.journal, 'again', {
        assertManagedRestartWriter: () => undefined,
      }),
    ).rejects.toThrow();
    expect(captureRestartPosition).toHaveBeenCalledOnce();
  });

  it('keeps the completed turn but omits restart evidence for an ambiguous journal', async () => {
    let inspect = false;
    const p = process_(
      async (_input, host) => {
        await host.execute(frame('frame-1', 'call-1', 1));
        return answer('done');
      },
      { checkpointHistory: () => undefined },
      {
        continuation: 'restartable',
        position: () => {
          inspect = true;
          return afterFirstTurn();
        },
      },
    );
    const read = p.journal.read.bind(p.journal);
    vi.spyOn(p.journal, 'read').mockImplementation(async (executionId) => {
      const records = await read(executionId);
      return inspect ? records.filter((record) => record.kind !== 'tool-result') : records;
    });
    await expect(
      runJournaledTurn(p.session, p.journal, 'go', { assertManagedRestartWriter: () => undefined }),
    ).resolves.toBe('done');
    const executionId = p.session.getConversationSnapshot().messages.at(-1)?.metadata
      ?.executionId as string;
    const saved = await p.journal.sealOf(executionId);
    expect(saved?.reason).toBe('completed');
    expect(saved?.evidence).toBeUndefined();
    expect(p.effect).toHaveBeenCalledOnce();
  });

  it('seals a failed execution that the conversation itself settled', async () => {
    const p = process_(async (_input, host) => {
      await host.execute(frame('frame-1', 'call-1', 1));
      throw new Error('native process lost');
    });
    await expect(runJournaledTurn(p.session, p.journal, 'go')).rejects.toThrow(
      'native process lost',
    );
    expect(p.session.getPendingExecution()).toBeUndefined();
    expect(await p.journal.unresolved()).toEqual([]);
  });

  it('after a crash between an acknowledged append and the commit, refuses to run again and never re-runs the effect', async () => {
    let release!: () => void;
    const hung = new Promise<void>((resolve) => void (release = resolve));
    const crashed = process_(async (_input, host) => {
      await host.execute(frame('frame-1', 'call-1', 1));
      await hung;
      return answer('never committed');
    });
    const inFlight = runJournaledTurn(crashed.session, crashed.journal, 'go');
    inFlight.catch(() => undefined);
    await until(async () => (await crashed.journal.unresolved()).length === 1);
    await until(async () => {
      const [id] = await crashed.journal.unresolved();
      return (await crashed.journal.read(id!)).some((record) => record.kind === 'tool-result');
    });
    expect(crashed.effect).toHaveBeenCalledOnce();

    // The process is gone; a new one opens the same files.
    const restarted = process_(async () => answer('should not run'));
    const unresolved = await restarted.journal.unresolved();
    expect(unresolved).toHaveLength(1);
    await expect(
      runJournaledTurn(restarted.session, restarted.journal, 'again'),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
    expect(restarted.provider.prepare).not.toHaveBeenCalled();
    expect(restarted.effect).not.toHaveBeenCalled();

    // The user abandons it: told what may have happened, recorded, and never resumable.
    const abandoned = await abandonUnresolvedExecutions(restarted.session, restarted.journal);
    expect(abandoned.executionIds).toEqual(unresolved);
    expect(abandoned.message).toMatch(/may have changed files or reached outside/);
    expect(await restarted.journal.sealOf(unresolved[0]!)).toMatchObject({
      reason: 'abandoned',
      note: expect.stringContaining('unknown'),
    });
    await expect(restarted.journal.read(unresolved[0]!)).rejects.toBeInstanceOf(
      ExecutionRecoveryError,
    );

    // The session is usable again.
    await expect(runJournaledTurn(restarted.session, restarted.journal, 'fresh')).resolves.toBe(
      'should not run',
    );
    expect(restarted.provider.prepare).toHaveBeenCalledOnce();

    // The old process, if it were still alive, can no longer write to the abandoned execution.
    release();
    await expect(inFlight).rejects.toBeDefined();
    expect(crashed.effect).toHaveBeenCalledOnce();
  });

  it('a held unresolved execution refuses every kind of input until it is abandoned', async () => {
    let release!: () => void;
    const hung = new Promise<void>((resolve) => void (release = resolve));
    const crashed = process_(async (_input, host) => {
      await host.execute(frame('frame-1', 'call-1', 1));
      await hung;
      return answer('never committed');
    });
    const inFlight = runJournaledTurn(crashed.session, crashed.journal, 'go');
    inFlight.catch(() => undefined);
    await until(async () => (await crashed.journal.unresolved()).length === 1);

    const restarted = process_(async () => answer('after'));
    restarted.session.holdUnresolvedExecutions(await restarted.journal.unresolved());
    expect(() => restarted.session.assertInputAllowed()).toThrow(ExecutionRecoveryError);
    expect(() => restarted.session.clearHistory()).toThrow(ExecutionRecoveryError);
    await abandonUnresolvedExecutions(restarted.session, restarted.journal);
    expect(() => restarted.session.assertInputAllowed()).not.toThrow();
    release();
    await inFlight.catch(() => undefined);
  });

  it('abandon with nothing unresolved reports so and changes nothing', async () => {
    const p = process_(async () => answer('unused'));
    await expect(abandonUnresolvedExecutions(p.session, p.journal)).resolves.toEqual({
      executionIds: [],
      message: 'No managed execution is waiting to be abandoned.',
    });
  });

  it('abandon lifts a stale hold when the journal has nothing unresolved any more', async () => {
    const p = process_(async () => answer('after'));
    p.session.holdUnresolvedExecutions(['exec_sealed_meanwhile']);
    expect(() => p.session.assertInputAllowed()).toThrow(ExecutionRecoveryError);
    await expect(abandonUnresolvedExecutions(p.session, p.journal)).resolves.toMatchObject({
      executionIds: [],
    });
    expect(() => p.session.assertInputAllowed()).not.toThrow();
    await expect(runJournaledTurn(p.session, p.journal, 'go')).resolves.toBe('after');
  });

  it('abandon is refused while a turn runs', async () => {
    let release!: () => void;
    const hung = new Promise<void>((resolve) => void (release = resolve));
    const p = process_(async (_input, host: IManagedTurnHost) => {
      await host.execute(frame('frame-1', 'call-1', 1));
      await hung;
      return answer('done');
    });
    const turn = runJournaledTurn(p.session, p.journal, 'go');
    await until(async () => (await p.journal.unresolved()).length === 1);
    await expect(abandonUnresolvedExecutions(p.session, p.journal)).rejects.toBeInstanceOf(
      SessionBusyError,
    );
    release();
    await expect(turn).resolves.toBe('done');
  });

  it('leaves an execution unsealed while the session still holds its round open', async () => {
    const p = process_(async () => answer('unused'));
    const open = { executionId: 'exec_open', requests: [] };
    const fake = {
      runRecoverable: async (_message: string, options: { executionJournal: typeof p.journal }) => {
        await options.executionJournal.append({
          kind: 'model-request',
          recordId: 'r1',
          executionId: 'exec_open',
          callId: 'c1',
          providerId: 'p',
          modelId: 'm',
          messages: [],
          options: {},
        });
        throw new Error('cut off mid-round');
      },
      getPendingExecution: () => open,
    } as unknown as Session;
    await expect(runJournaledTurn(fake, p.journal, 'go')).rejects.toThrow('cut off mid-round');
    expect(await p.journal.unresolved()).toEqual(['exec_open']);
  });

  it('refuses a managed turn that parks, leaving the execution unsealed', async () => {
    const p = process_(async () => answer('unused'));
    const fake = {
      runRecoverable: async (_message: string, options: { executionJournal: typeof p.journal }) => {
        await options.executionJournal.append({
          kind: 'model-request',
          recordId: 'r1',
          executionId: 'exec_wait',
          callId: 'c1',
          providerId: 'p',
          modelId: 'm',
          messages: [],
          options: {},
        });
        return { status: 'waiting', requests: [] };
      },
      getPendingExecution: () => ({ executionId: 'exec_wait', requests: [] }),
    } as unknown as Session;
    await expect(runJournaledTurn(fake, p.journal, 'go')).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
    });
    expect(await p.journal.unresolved()).toEqual(['exec_wait']);
  });
});

describe('a restored managed conversation that cannot restart', () => {
  const position = afterFirstTurn();
  const writer = { assertManagedRestartWriter: () => undefined };
  const managed = {
    continuation: 'restartable',
    position: () => position,
  } as const;

  /** A completed turn whose restart position was sealed, saved by a process that has since ended. */
  async function savedTurn() {
    const sessionStore = new NodeSessionStore(baseDir, { sealing: 'plain' });
    const first = process_(async () => answer('done'), { sessionStore }, managed);
    await runJournaledTurn(first.session, first.journal, 'go', writer);
    const saved = sessionStore.load(SESSION_ID);
    if (saved.status !== 'valid') throw new Error('Expected saved conversation');
    const executionId = saved.record.messages.at(-1)?.metadata?.executionId;
    if (typeof executionId !== 'string') throw new Error('Expected journal identity');
    const sealPath = join(
      baseDir,
      'journals',
      SESSION_ID,
      `${Buffer.from(executionId).toString('hex')}.sealed`,
    );
    return { sessionStore, record: saved.record, sealPath };
  }

  interface IRestartRefusalScenario {
    change: string;
    reason: TRestartRefusal;
    managed?: { version: string };
    options?: { model?: string; tools?: FunctionTool[] };
    record?: (record: { messages: Array<{ content?: unknown }> }) => object;
    evidence?: (evidence: Record<string, unknown>) => object;
  }

  const otherTool = new FunctionTool(
    { name: 'other', description: 'Another tool', parameters: { type: 'object', properties: {} } },
    async () => 'other',
  );

  it.each<IRestartRefusalScenario>([
    { change: 'provider version', reason: 'provider-version', managed: { version: 'upgraded' } },
    { change: 'model', reason: 'model', options: { model: 'another-model' } },
    { change: 'tools', reason: 'tools', options: { tools: [otherTool] } },
    {
      change: 'conversation',
      reason: 'conversation',
      record: (record: { messages: Array<{ content?: unknown }> }) => ({
        ...record,
        messages: record.messages.map((message, index) =>
          index === 1 ? { ...message, content: 'rewritten' } : message,
        ),
      }),
    },
    {
      change: 'journal',
      reason: 'journal',
      evidence: (evidence) => ({ ...evidence, journalDigest: 'b'.repeat(64) }),
    },
    {
      change: 'opaque state on disk',
      reason: 'unreadable',
      evidence: (evidence) => ({
        ...evidence,
        position: {
          ...(evidence.position as object),
          state: { kind: 'fixture', version: 1, value: { boundary: 'changed on disk' } },
        },
      }),
    },
    {
      change: 'claims',
      reason: 'claims',
      evidence: (evidence) =>
        withPosition(evidence, (saved) => (saved.claims.messageId = 'some-other-reply')),
    },
    {
      change: 'checkpoint shape of an earlier build',
      reason: 'unreadable',
      evidence: (evidence) => ({
        version: 2,
        executionId: evidence.executionId,
        position: { nativeSessionId: 'native-session', nativeMessageId: 'native-boundary' },
      }),
    },
    {
      change: 'outcome',
      reason: 'outcome',
      evidence: (evidence) => ({ ...evidence, outcome: 'rejected' }),
    },
    {
      change: 'workspace',
      reason: 'workspace',
      evidence: (evidence) => ({ ...evidence, cwd: '/somewhere/else' }),
    },
  ])('says the $change changed in the refusal', async (scenario) => {
    const saved = await savedTurn();
    if (scenario.evidence) {
      const seal = JSON.parse(readFileSync(saved.sealPath, 'utf8')) as {
        evidence: Record<string, unknown>;
      };
      writeFileSync(
        saved.sealPath,
        JSON.stringify({ ...seal, evidence: scenario.evidence(seal.evidence) }),
      );
    }
    const following = process_(
      async () => answer('should not run'),
      { sessionStore: saved.sessionStore, ...scenario.options },
      { ...managed, ...scenario.managed },
    );
    following.session.restoreConversation(
      scenario.record ? (scenario.record(saved.record) as never) : saved.record,
    );
    await expect(
      runJournaledTurn(following.session, following.journal, 'again', writer),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'restart-unavailable',
      restart: scenario.reason,
    });
    expect(following.provider.prepare).not.toHaveBeenCalled();
  });

  it('says the outcome differs when a seal disagrees with its restart position', async () => {
    const saved = await savedTurn();
    const reopened = process_(async () => answer('unused'), {}, managed);
    reopened.session.restoreConversation(saved.record);
    const snapshot = reopened.session.getConversationSnapshot();
    const executionId = saved.record.messages.at(-1)?.metadata?.executionId as string;
    const seal = (await reopened.journal.sealOf(executionId))!;
    const verified = await verifyManagedRestart({
      port: {
        assertWriter: () => undefined,
        journal: {
          unresolved: () => reopened.journal.unresolved(),
          read: (id: string) => reopened.journal.read(id),
          restartPosition: reopened.journal.restartPosition,
          sealOf: async () => ({ ...seal, reason: 'failed' as const }),
        } as never,
      },
      snapshot,
      provider: reopened.provider,
      model: 'fixture-model',
      tools: [],
    });
    expect(verified).toEqual({ ok: false, reason: 'outcome' });
  });

  it('keeps the verified position when a turn is cancelled before it reaches the native process', async () => {
    const saved = await savedTurn();
    const controller = new AbortController();
    let cancelled = false;
    const following = process_(
      async () => answer('follow-up'),
      {
        sessionStore: saved.sessionStore,
        hooks: { UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'x' }] }] },
        hookTypeExecutors: [
          {
            type: 'command',
            execute: async () => {
              if (!cancelled) {
                cancelled = true;
                controller.abort();
              }
              return { outcome: 'allow', source: 'command', stdout: '' };
            },
          },
        ],
      },
      managed,
    );
    following.session.restoreConversation(saved.record);
    await expect(
      runJournaledTurn(following.session, following.journal, 'cancelled', {
        ...writer,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(following.provider.prepare).not.toHaveBeenCalled();

    await expect(
      runJournaledTurn(following.session, following.journal, 'again', writer),
    ).resolves.toBe('follow-up');
    expect(vi.mocked(following.provider.prepare).mock.calls[0]?.[0].restart).toEqual(position);
  });

  it('logs once a restart position that cannot be saved and still commits the turn', async () => {
    const log = vi.fn<ISessionLogger['log']>();
    const p = process_(
      async () => answer('done'),
      { checkpointHistory: () => undefined, sessionLogger: { log } },
      managed,
    );
    await expect(
      p.session.runRecoverable('go', {
        executionJournal: p.journal,
        managedRestartHost: { journal: p.journal, assertWriter: () => undefined },
        sealManagedCheckpoint: async () => {
          throw new Error('seal refused');
        },
      }),
    ).resolves.toMatchObject({ status: 'completed' });
    const failures = log.mock.calls.filter(([, , data]) =>
      String(data.message).includes('restart position could not be saved'),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]?.[2].message).toContain('seal refused');
  });
});

describe('the admission step of a restored or live managed conversation', () => {
  /** The position proved after the first of the conversation's turns, which every case restarts from. */
  const position = completedPosition('final-turn-1');
  const writer = { assertManagedRestartWriter: () => undefined };
  const managed = {
    continuation: 'restartable',
    position: afterTurn,
  } as const;
  const promptHook = (during: () => Promise<void>) => ({
    hooks: {
      UserPromptSubmit: [
        { matcher: '', hooks: [{ type: 'command' as const, command: 'fixture' }] },
      ],
    },
    hookTypeExecutors: [
      {
        type: 'command' as const,
        execute: async () => {
          await during();
          return { outcome: 'allow' as const, source: 'command' as const, stdout: '' };
        },
      },
    ],
  });

  /** A completed turn whose restart position was sealed, saved by a process that has since ended. */
  async function savedTurn() {
    const sessionStore = new NodeSessionStore(baseDir, { sealing: 'plain' });
    let turns = 0;
    const first = process_(async () => answer(`turn-${(turns += 1)}`), { sessionStore }, managed);
    await runJournaledTurn(first.session, first.journal, 'go', writer);
    const saved = sessionStore.load(SESSION_ID);
    if (saved.status !== 'valid') throw new Error('Expected saved conversation');
    const executionId = saved.record.messages.at(-1)?.metadata?.executionId as string;
    return { sessionStore, first, record: saved.record, executionId };
  }

  /** A turn held open until the test lets it go, so the process it runs in can be left behind. */
  function held() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    return { gate, release, entered, enter };
  }

  it('keeps the saved position through the prompt hooks, so a Session dropped there restarts from it', async () => {
    const { sessionStore, record, executionId } = await savedTurn();
    const hold = held();
    let during: boolean | undefined;
    const second = process_(
      async () => answer('never'),
      {
        sessionStore,
        ...promptHook(async () => {
          during = second.journal.restartPosition.current() === executionId;
          hold.enter();
          await hold.gate;
        }),
      },
      managed,
    );
    second.session.restoreConversation(record);
    const dropped = runJournaledTurn(second.session, second.journal, 'again', writer).catch(
      () => undefined,
    );
    await hold.entered;
    expect(during).toBe(true);

    const third = process_(async () => answer('after the drop'), { sessionStore }, managed);
    third.session.restoreConversation(record);
    await expect(runJournaledTurn(third.session, third.journal, 'again', writer)).resolves.toBe(
      'after the drop',
    );
    expect(vi.mocked(third.provider.prepare).mock.calls[0]?.[0].restart).toEqual(position);
    hold.release();
    second.session.abort();
    await dropped;
  });

  it('retires the saved position in the step that commits the user message, so a Session dropped after it is refused', async () => {
    const { sessionStore, record, executionId } = await savedTurn();
    const hold = held();
    let retired: boolean | undefined;
    const second = process_(
      async (_input, host) => {
        retired = second.journal.restartPosition.current() === undefined;
        hold.enter();
        await new Promise<void>((resolve) =>
          host.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw new Error('native process dropped');
      },
      { sessionStore },
      managed,
    );
    second.session.restoreConversation(record);
    const dropped = runJournaledTurn(second.session, second.journal, 'again', writer).catch(
      () => undefined,
    );
    await hold.entered;
    expect(retired).toBe(true);

    const saved = sessionStore.load(SESSION_ID);
    if (saved.status !== 'valid') throw new Error('Expected saved conversation');
    const third = process_(async () => answer('never'), { sessionStore }, managed);
    third.session.restoreConversation(saved.record);
    await expect(
      runJournaledTurn(third.session, third.journal, 'again', writer),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'restart-unavailable',
      restart: 'no-position',
    });
    expect(third.provider.prepare).not.toHaveBeenCalled();
    second.session.abort();
    await dropped;
  });

  it.each(['provider', 'connection-ended'] as const)(
    'leaves a restored conversation, its binding and its position as they were when preparation refuses (%s)',
    async (reason) => {
      const { sessionStore, record, executionId } = await savedTurn();
      let turns = 1;
      const second = process_(
        async () => answer(`turn-${(turns += 1)}`),
        { sessionStore },
        managed,
      );
      second.session.restoreConversation(record);
      const before = second.session.getHistory();
      vi.mocked(second.provider.prepare).mockImplementationOnce(async () => ({
        kind: 'refused',
        reason,
      }));
      await expect(
        runJournaledTurn(second.session, second.journal, 'again', writer),
      ).rejects.toMatchObject({ code: 'MANAGED_TURN_REFUSED', reason });
      expect(second.session.getHistory()).toEqual(before);
      expect(second.journal.restartPosition.current()).toBe(executionId);

      await expect(runJournaledTurn(second.session, second.journal, 'again', writer)).resolves.toBe(
        'turn-2',
      );
      expect(vi.mocked(second.provider.prepare).mock.calls.at(-1)?.[0].restart).toEqual(position);
    },
  );

  it('cancelled during preparation leaves a restored conversation and its position as they were', async () => {
    const { sessionStore, record, executionId } = await savedTurn();
    let turns = 1;
    const second = process_(async () => answer(`turn-${(turns += 1)}`), { sessionStore }, managed);
    second.session.restoreConversation(record);
    const before = second.session.getHistory();
    vi.mocked(second.provider.prepare).mockImplementationOnce(async () => {
      second.session.abort();
      return { kind: 'ready', turn: { run: async () => ({ kind: 'interrupted' }) } };
    });
    await expect(
      runJournaledTurn(second.session, second.journal, 'again', writer),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(second.session.getHistory()).toEqual(before);
    expect(second.journal.restartPosition.current()).toBe(executionId);

    await expect(runJournaledTurn(second.session, second.journal, 'again', writer)).resolves.toBe(
      'turn-2',
    );
    expect(vi.mocked(second.provider.prepare).mock.calls.at(-1)?.[0].restart).toEqual(position);
  });

  it('takes the restart path after a live connection ended during preparation', async () => {
    const { first, executionId } = await savedTurn();
    const before = first.session.getHistory();
    vi.mocked(first.provider.prepare).mockImplementationOnce(async () => ({
      kind: 'refused',
      reason: 'connection-ended',
    }));
    await expect(
      runJournaledTurn(first.session, first.journal, 'again', writer),
    ).rejects.toMatchObject({ code: 'MANAGED_TURN_REFUSED', reason: 'connection-ended' });
    expect(first.session.getHistory()).toEqual(before);
    expect(first.journal.restartPosition.current()).toBe(executionId);

    await expect(runJournaledTurn(first.session, first.journal, 'again', writer)).resolves.toBe(
      'turn-2',
    );
    expect(vi.mocked(first.provider.prepare).mock.calls.at(-1)?.[0].restart).toEqual(position);
  });
});
