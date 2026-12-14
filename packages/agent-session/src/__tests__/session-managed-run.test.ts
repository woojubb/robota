import { afterEach, describe, expect, it, vi } from 'vitest';
import { FunctionTool, sumMessagesUsage } from '@robota-sdk/agent-core';
import type {
  ConversationAgent,
  IAIProvider,
  IManagedRunProvider,
  IManagedTurnHost,
  TExecutionJournalRecord,
  TManagedToolBatch,
  TManagedTurnEvent,
  TManagedTurnOutcome,
  IManagedTurnInput,
  TManagedContinuation,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import {
  createScriptedManagedProvider,
  managedFinalReply as finalFrame,
  managedToolFrame as frame,
} from '@robota-sdk/agent-core/testing';
import type { TManagedRunStep } from '@robota-sdk/agent-core/testing';
import { CONSECUTIVE_BLOCK_LIMIT } from '../auto-mode-gate.js';
import { Session } from '../session.js';
import { SessionBusyError } from '../turn-claim.js';
import { MANAGED_AUTO_REFUSAL } from '../managed-helper.js';
import type { ISessionOptions } from '../session-types.js';

const sessions: Session[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
});

function fixture(
  run: TManagedRunStep,
  options: Partial<
    Pick<
      ISessionOptions,
      | 'permissions'
      | 'permissionHandler'
      | 'onProjectAllowTool'
      | 'checkpointHistory'
      | 'hooks'
      | 'hookTypeExecutors'
      | 'permissionMode'
      | 'onTextDelta'
      | 'contextMaxTokens'
      | 'autoCompactThreshold'
      | 'permissionClassifier'
      | 'permissionClassifierFromHelper'
      | 'helperProvider'
    >
  > = {},
  continuation?: TManagedContinuation['mode'],
  isolatesHelperRequests?: true,
) {
  const records: TExecutionJournalRecord[] = [];
  const journal = {
    append: vi.fn(async (record: TExecutionJournalRecord) => {
      const prior = records.find((saved) => saved.recordId === record.recordId);
      if (prior) expect(record).toEqual(prior);
      else records.push(structuredClone(record));
    }),
    read: vi.fn(async (executionId: string) =>
      structuredClone(records.filter((record) => record.executionId === executionId)),
    ),
  };
  const { provider, released } = createScriptedManagedProvider([run], {
    name: 'managed-fixture',
    version: 'fixture',
    continuation,
    isolatesHelperRequests,
  });
  vi.spyOn(provider, 'prepare');
  const effect = vi.fn(async (value: number) => `effect:${value}`);
  const session = new Session({
    cwd: '/tmp',
    sessionId: 'managed-session',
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
    toolExecutionPolicy: (calls) => ({
      mode: 'parallel',
      maxConcurrency: 2,
      scheduling: new Map(
        calls.map((call, index) => [
          call.id,
          { resources: [], ...(index === 1 && { dependsOn: [calls[0].id] }) },
        ]),
      ),
    }),
    ...options,
  });
  sessions.push(session);
  return { session, provider, effect, journal, records, released };
}

describe('managed Session turn', () => {
  it('requires committed conversation storage before starting a live native connection', async () => {
    const f = fixture(
      async () => {
        throw new Error('Native process must not run');
      },
      {},
      'live',
    );
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
      message: 'Managed live continuation requires a committed conversation store',
    });
    expect(f.provider.prepare).not.toHaveBeenCalled();
  });

  it('continues only the exact live provider and committed action frontier', async () => {
    const seen: IManagedTurnInput[] = [];
    const f = fixture(
      async (input, host) => {
        seen.push(input);
        if (seen.length === 1) await host.execute(frame('live-frame', [['live-call', 1]]));
        return finalFrame(`live-final-${seen.length}`, `answer-${seen.length}`);
      },
      { checkpointHistory: () => {} },
      'live',
    );
    expect(await f.session.runRecoverable('first', { executionJournal: f.journal })).toEqual({
      status: 'completed',
      response: 'answer-1',
    });
    expect(await f.session.runRecoverable('second', { executionJournal: f.journal })).toEqual({
      status: 'completed',
      response: 'answer-2',
    });
    expect(seen).toHaveLength(2);
    expect(seen[0].binding).toMatchObject({
      sessionId: 'managed-session',
      revision: 0,
      actionFrontier: [],
    });
    expect(seen[1].binding).toMatchObject({
      sessionId: 'managed-session',
      connectionId: seen[0].binding.connectionId,
      revision: 1,
      actionFrontier: [expect.any(String)],
    });
    expect(seen[1].history.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(seen[1].prompt).toBe('second');
    expect(f.effect).toHaveBeenCalledTimes(1);
  });

  it('refuses a reconstructed Session without the live connection', async () => {
    const f = fixture(
      async () => finalFrame('live-answer', 'done'),
      { checkpointHistory: () => {} },
      'live',
    );
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    const restored = fixture(
      async () => {
        throw new Error('Native process must not run');
      },
      { checkpointHistory: () => {} },
      'live',
    );
    restored.session.restoreConversation(f.session.getConversationSnapshot());
    await expect(
      restored.session.runRecoverable('second', { executionJournal: restored.journal }),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'provider-state-gone',
    });
    expect(restored.provider.prepare).not.toHaveBeenCalled();
  });

  it('poisons a live connection after an uncommitted provider failure', async () => {
    let calls = 0;
    const f = fixture(
      async () => {
        calls += 1;
        if (calls === 2) throw new Error('native process lost');
        return finalFrame('first-live-answer', 'done');
      },
      { checkpointHistory: () => {} },
      'live',
    );
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toThrow('native process lost');
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'turn-unattested',
    });
    expect(calls).toBe(2);
  });

  it('runs two complete tool frames through durable Session authority and closes retained callbacks', async () => {
    let retained!: IManagedTurnHost['execute'];
    const f = fixture(async (input, host) => {
      retained = host.execute;
      expect(input.history.map((message) => message.role)).toEqual(['system']);
      expect(input.prompt).toBe('perform actions');
      expect(input.tools.map((tool) => tool.name)).toEqual(['act']);
      const first = await host.execute(
        frame('first-frame', [
          ['first-call', 1],
          ['second-call', 2],
        ]),
      );
      expect(first.map((receipt) => receipt.observation.content)).toEqual(['effect:1', 'effect:2']);
      await host.emit({
        kind: 'usage',
        frameId: 'final-frame',
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
      });
      const second = await host.execute(frame('second-frame', [['third-call', 3]]));
      expect(second[0].observation.content).toBe('effect:3');
      return finalFrame('final-frame', 'done');
    });
    const result = await f.session.runRecoverable('perform actions', {
      executionJournal: f.journal,
    });
    expect(result).toEqual({ status: 'completed', response: 'done' });
    expect(f.effect).toHaveBeenCalledTimes(3);
    expect(f.records.filter((record) => record.kind === 'managed-frame')).toHaveLength(2);
    expect(f.records.filter((record) => record.kind === 'tool-effect-start')).toHaveLength(3);
    expect(f.records.filter((record) => record.kind === 'tool-result')).toHaveLength(3);
    expect(f.session.getHistory().map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'tool',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(f.session.getHistory().at(-1)?.metadata).toMatchObject({
      inputTokens: 3,
      outputTokens: 2,
      totalTokens: 5,
      usageProvenance: 'complete',
    });
    await expect(retained(frame('late-frame', [['late-call', 4]]))).rejects.toBeDefined();
    expect(f.effect).toHaveBeenCalledTimes(3);
    await expect(
      f.session.runRecoverable('continue', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
      message: 'Managed provider cannot continue an existing conversation',
    });
    expect(f.provider.prepare).toHaveBeenCalledOnce();
  });

  it('rejects a provider success that hid a conflicting host action', async () => {
    const f = fixture(async (_input, host) => {
      await host.execute(frame('first-frame', [['first-call', 1]]));
      try {
        await host.execute(frame('first-frame', [['first-call', 9]]));
      } catch {
        // The fixture intentionally swallows its host error.
      }
      return finalFrame('final-frame', 'false success');
    });
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_CONFLICT' });
    expect(f.effect).toHaveBeenCalledOnce();
    expect(f.session.getHistory().at(-1)?.content).not.toBe('false success');
  });

  it('checkpoints the user and complete assistant intent before an effect', async () => {
    const saved: TUniversalMessage[][] = [];
    const f = fixture(
      async (_input, host) => {
        await host.execute(frame('first-frame', [['first-call', 1]]));
        return finalFrame('final-frame', 'done');
      },
      { checkpointHistory: () => void saved.push(structuredClone(f.session.getHistory())) },
    );
    f.effect.mockImplementation(async () => {
      expect(saved.at(-1)?.at(-1)).toMatchObject({
        role: 'assistant',
        toolCalls: [{ id: 'first-call' }],
      });
      return 'effect';
    });
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'done' });
    expect(saved.some((messages) => messages.at(-1)?.role === 'user')).toBe(true);
    expect(f.effect).toHaveBeenCalledOnce();
  });

  it('refuses a final frame that tries to submit unjournaled tool calls', async () => {
    const f = fixture(
      async () =>
        ({
          ...frame('invalid-final', [['hidden-call', 1]]),
          content: 'pretend the action ran',
        }) as unknown as TManagedTurnOutcome,
    );
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_PROTOCOL_VIOLATION' });
    expect(f.effect).not.toHaveBeenCalled();
    expect(f.records).toHaveLength(0);
  });

  it('rejects a final frame that reuses a committed tool-frame identity', async () => {
    const f = fixture(async (_input, host) => {
      await host.execute(frame('shared-frame', [['first-call', 1]]));
      return finalFrame('shared-frame', 'ambiguous final');
    });
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_CONFLICT' });
    expect(f.effect).toHaveBeenCalledOnce();
    expect(f.session.getHistory().at(-1)?.content).not.toBe('ambiguous final');
  });

  it('refuses an unsupported peer capability before invoking the provider', async () => {
    const run = vi.fn<TManagedRunStep>();
    const hook = vi.fn(async () => ({
      outcome: 'allow' as const,
      source: 'command' as const,
      stdout: '',
    }));
    const f = fixture(run, {
      hooks: {
        UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'fixture' }] }],
      },
      hookTypeExecutors: [{ type: 'command', execute: hook }],
    });
    await expect(
      f.session.runRecoverable('perform actions', {
        executionJournal: f.journal,
        peerTurn: true,
      }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'requestOptions',
      use: 'peerTurn',
    });
    expect(run).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
    expect(f.effect).not.toHaveBeenCalled();
    expect(f.records).toHaveLength(0);
  });

  it('refuses a per-turn memory context by the option name before invoking the provider', async () => {
    const run = vi.fn<TManagedRunStep>();
    const f = fixture(run);
    await expect(
      f.session.runRecoverable('recall', {
        executionJournal: f.journal,
        ephemeralSystemContext: 'remembered facts',
      }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'requestOptions',
      use: 'ephemeralSystemContext',
    });
    expect(run).not.toHaveBeenCalled();
    expect(f.records).toHaveLength(0);
  });

  it('refuses model-backed hooks without an isolated helper route', async () => {
    const run = vi.fn<TManagedRunStep>();
    const helper = vi.fn(async () => ({
      outcome: 'allow' as const,
      source: 'prompt' as const,
      stdout: '',
    }));
    const f = fixture(run, {
      hooks: { UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'prompt', prompt: 'Check' }] }] },
      hookTypeExecutors: [{ type: 'prompt', execute: helper }],
    });
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'modelRequests',
    });
    expect(helper).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('holds the turn claim while an aborted host action settles', async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const f = fixture(async (_input, host) => {
      await host.execute(frame('first-frame', [['first-call', 1]]));
      return finalFrame('final-frame', 'should not finish');
    });
    f.effect.mockImplementation(async (value) => {
      entered();
      await gate;
      return `effect:${value}`;
    });
    const running = f.session.runRecoverable('perform actions', { executionJournal: f.journal });
    const rejected = expect(running).rejects.toBeDefined();
    await started;
    f.session.abort();
    expect(f.session.isRunning()).toBe(true);
    await expect(
      f.session.runRecoverable('other turn', { executionJournal: f.journal }),
    ).rejects.toBeInstanceOf(SessionBusyError);
    release();
    await rejected;
    expect(f.session.isRunning()).toBe(false);
    expect(f.effect).toHaveBeenCalledOnce();
    expect(f.session.getHistory().at(-1)?.content).not.toBe('should not finish');
  });

  it('waits for an unawaited tool frame before rejecting a premature final answer', async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const f = fixture(async (_input, host) => {
      void host.execute(frame('first-frame', [['first-call', 1]])).catch(() => {});
      await started;
      return finalFrame('final-frame', 'premature');
    });
    f.effect.mockImplementation(async (value) => {
      entered();
      await gate;
      return `effect:${value}`;
    });
    const running = f.session.runRecoverable('perform actions', { executionJournal: f.journal });
    const rejected = expect(running).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
    await started;
    expect(f.session.isRunning()).toBe(true);
    release();
    await rejected;
    expect(f.session.isRunning()).toBe(false);
    expect(f.effect).toHaveBeenCalledOnce();
    expect(f.session.getHistory().at(-1)?.content).not.toBe('premature');
  });

  it('stops dependent admissions when a provider event violates the host contract', async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const f = fixture(async (_input, host) => {
      const pending = host.execute(
        frame('first-frame', [
          ['first-call', 1],
          ['second-call', 2],
        ]),
      );
      await started;
      await host
        .emit({
          kind: 'usage',
          frameId: 'bad-usage',
          usage: { promptTokens: -1, completionTokens: 1, totalTokens: 0 },
        })
        .catch(() => {});
      release();
      await pending.catch(() => {});
      return finalFrame('final-frame', 'false success');
    });
    f.effect.mockImplementation(async (value) => {
      if (value === 1) {
        entered();
        await gate;
      }
      return `effect:${value}`;
    });
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
      message: 'Managed provider emitted invalid usage',
    });
    expect(f.effect).toHaveBeenCalledOnce();
    expect(f.session.getHistory().at(-1)?.content).not.toBe('false success');
  });

  it('refuses transient text output until interrupted frames can be saved', async () => {
    const onTextDelta = vi.fn();
    const f = fixture(
      async (_input, host) => {
        await host
          .emit({
            kind: 'text-delta',
            frameId: 'final-frame',
            text: 'partial',
          } as unknown as TManagedTurnEvent)
          .catch(() => {});
        return finalFrame('final-frame', 'false success');
      },
      { onTextDelta },
    );
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
    expect(onTextDelta).not.toHaveBeenCalled();
  });

  it('rejects usage duplicated on a tool frame and the host event channel', async () => {
    const f = fixture(async (_input, host) => {
      const batch = frame('first-frame', [['first-call', 1]]);
      batch.metadata = { usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 } };
      await host.execute(batch).catch(() => {});
      await host
        .emit({
          kind: 'usage',
          frameId: 'first-frame',
          usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 },
        })
        .catch(() => {});
      return finalFrame('final-frame', 'false success');
    });
    await expect(
      f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
    expect(f.effect).not.toHaveBeenCalled();
    expect(f.records).toHaveLength(0);
  });

  it('does not commit a final answer when cancellation arrives during the final journal read', async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    let providerReturned = false;
    const f = fixture(async () => {
      providerReturned = true;
      return finalFrame('final-frame', 'must not commit');
    });
    const read = f.journal.read.getMockImplementation()!;
    f.journal.read.mockImplementation(async (executionId) => {
      if (providerReturned) {
        entered();
        await gate;
      }
      return read(executionId);
    });
    const running = f.session.runRecoverable('perform actions', { executionJournal: f.journal });
    const rejected = expect(running).rejects.toBeDefined();
    await started;
    f.session.abort();
    release();
    await rejected;
    expect(f.session.getHistory().some((message) => message.content === 'must not commit')).toBe(
      false,
    );
  });

  describe('approval in a managed turn', () => {
    const ask = { permissions: { allow: [], deny: [], ask: ['act'] } };
    const runCall = (callId = 'first-call') =>
      async function run(_input: IManagedTurnInput, host: IManagedTurnHost) {
        await host.execute(frame(`${callId}-frame`, [[callId, 1]]));
        return finalFrame(`${callId}-final`, 'finished');
      };
    const kinds = (records: TExecutionJournalRecord[]) => records.map((record) => record.kind);

    it('asks the handler once and saves the wait and its answer before the effect', async () => {
      const handler = vi.fn(async () => true);
      const f = fixture(runCall(), { ...ask, permissionHandler: handler });
      await expect(
        f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
      ).resolves.toEqual({ status: 'completed', response: 'finished' });
      expect(handler).toHaveBeenCalledOnce();
      const order = kinds(f.records);
      expect(order.indexOf('tool-wait')).toBeGreaterThan(-1);
      expect(order.indexOf('tool-response')).toBe(order.indexOf('tool-wait') + 1);
      expect(order.indexOf('tool-effect-start')).toBeGreaterThan(order.indexOf('tool-response'));
      const response = f.records.find((record) => record.kind === 'tool-response');
      expect(response).toMatchObject({ response: { response: { approved: true } } });
      expect(f.effect).toHaveBeenCalledOnce();
    });

    it('keeps project permissions and tool effects unchanged when the answer cannot be saved', async () => {
      const onProjectAllowTool = vi.fn();
      const f = fixture(runCall(), {
        permissions: { allow: [], deny: [], ask: [] },
        permissionHandler: async () => 'allow-project',
        onProjectAllowTool,
      });
      const append = f.journal.append.getMockImplementation()!;
      f.journal.append.mockImplementation(async (record) => {
        if (record.kind === 'tool-response')
          throw new Error('Approval response could not be saved');
        await append(record);
      });

      await expect(
        f.session.runRecoverable('perform an action', { executionJournal: f.journal }),
      ).rejects.toMatchObject({ cause: { message: 'Approval response could not be saved' } });
      expect(onProjectAllowTool).not.toHaveBeenCalled();
      expect(f.effect).not.toHaveBeenCalled();
    });

    it('refuses the call when the handler declines and still completes the turn', async () => {
      const handler = vi.fn(async () => false);
      const f = fixture(runCall(), { ...ask, permissionHandler: handler });
      await expect(
        f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
      ).resolves.toEqual({ status: 'completed', response: 'finished' });
      expect(handler).toHaveBeenCalledOnce();
      expect(f.effect).not.toHaveBeenCalled();
      expect(f.records.find((record) => record.kind === 'tool-response')).toMatchObject({
        response: { response: { approved: false } },
      });
      expect(f.session.getRecentPermissionDenials()).toEqual([
        expect.objectContaining({ toolName: 'act', reason: 'user' }),
      ]);
    });

    it('denies in place when no approver exists and does not suspend', async () => {
      const f = fixture(runCall(), ask);
      await expect(
        f.session.runRecoverable('perform actions', { executionJournal: f.journal }),
      ).resolves.toEqual({ status: 'completed', response: 'finished' });
      expect(f.effect).not.toHaveBeenCalled();
      expect(f.records.find((record) => record.kind === 'tool-response')).toMatchObject({
        response: { response: { approved: false } },
      });
      expect(f.session.getRecentPermissionDenials()).toEqual([
        expect.objectContaining({ toolName: 'act', reason: 'no-approver' }),
      ]);
    });

    it('remembers an allow-for-session answer so a later identical call is not asked', async () => {
      const handler = vi.fn(async () => 'allow-session' as const);
      let turn = 0;
      const f = fixture(
        async (_input, host) => {
          turn++;
          await host.execute(frame(`frame-${turn}`, [[`call-${turn}`, 1]]));
          return finalFrame(`final-${turn}`, `answer-${turn}`);
        },
        // An `ask` rule must reach the person every time, so remembering needs the default prompt.
        {
          permissions: { allow: [], deny: [], ask: [] },
          permissionHandler: handler,
          checkpointHistory: () => {},
        },
        'live',
      );
      await f.session.runRecoverable('first', { executionJournal: f.journal });
      await f.session.runRecoverable('second', { executionJournal: f.journal });
      expect(handler).toHaveBeenCalledOnce();
      expect(f.effect).toHaveBeenCalledTimes(2);
    });

    it('saves no answer and runs no effect when the turn is cancelled during the prompt', async () => {
      let asked!: () => void;
      const prompted = new Promise<void>((resolve) => (asked = resolve));
      const handler = vi.fn(async () => {
        asked();
        return new Promise<boolean>(() => undefined);
      });
      const f = fixture(runCall(), { ...ask, permissionHandler: handler });
      const running = f.session.runRecoverable('perform actions', { executionJournal: f.journal });
      const settled = running.then(
        () => 'resolved',
        () => 'rejected',
      );
      await prompted;
      f.session.abort();
      await settled;
      expect(f.records.some((record) => record.kind === 'tool-response')).toBe(false);
      expect(f.effect).not.toHaveBeenCalled();
    });
  });
});

describe('managed continuation binding', () => {
  const live = (run: TManagedRunStep) => fixture(run, { checkpointHistory: () => {} }, 'live');

  it('refuses changes to bound tools before queuing them and continues with the original tools', async () => {
    const tool = (name: string) =>
      new FunctionTool(
        { name, description: 'A fixture tool', parameters: { type: 'object', properties: {} } },
        async () => 'done',
      );
    const seen: IManagedTurnInput[] = [];
    const f = live(async (input) => {
      seen.push(input);
      if (seen.length === 1)
        await expect(f.session.addTools([tool('during')])).rejects.toThrow(
          'keeps its original tools',
        );
      return finalFrame(`fixed-tools-${seen.length}`, 'done');
    });

    await expect(f.session.addTools([tool('before')])).resolves.toEqual(['before']);
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await expect(f.session.addTools([tool('after')])).rejects.toThrow('keeps its original tools');
    await expect(f.session.addTools([tool('act')])).resolves.toEqual([]);
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({
      status: 'completed',
      response: 'done',
    });
    expect(seen[0]?.tools.map(({ name }) => name)).toEqual(['act', 'before']);
    expect(seen[1]?.tools).toEqual(seen[0]?.tools);
    expect(seen[1]?.binding.connectionId).toBe(seen[0]?.binding.connectionId);
  });

  it('records a committed turn even when the journal cannot be read afterwards', async () => {
    const seen: IManagedTurnInput[] = [];
    let committed = false;
    const f = fixture(
      async (input, host) => {
        seen.push(input);
        if (seen.length === 1) await host.execute(frame('read-frame', [['read-call', 1]]));
        return finalFrame(`read-final-${seen.length}`, `answer-${seen.length}`);
      },
      {
        checkpointHistory: () => {
          if (f.session.getHistory().at(-1)?.content === 'answer-1') committed = true;
        },
      },
      'live',
    );
    const read = f.journal.read.getMockImplementation()!;
    f.journal.read.mockImplementation(async (executionId) => {
      if (committed) throw new Error('journal unreadable after commit');
      return read(executionId);
    });
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'answer-1' });
    f.journal.read.mockImplementation(read);
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    expect(seen[1].binding).toMatchObject({ revision: 1, actionFrontier: [expect.any(String)] });
  });

  it('does not lock a fresh-only provider out after a failed turn', async () => {
    let calls = 0;
    const f = fixture(async () => {
      calls += 1;
      if (calls === 1) throw new Error('first turn failed');
      return finalFrame(`fresh-final-${calls}`, `answer-${calls}`);
    });
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toThrow('first turn failed');
    f.session.clearHistory();
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'answer-2' });
  });

  it('starts a new connection and clears the poison when only system messages remain', async () => {
    const seen: IManagedTurnInput[] = [];
    const f = live(async (input) => {
      seen.push(input);
      if (seen.length === 2) throw new Error('native process lost');
      return finalFrame(`fresh-connection-${seen.length}`, `answer-${seen.length}`);
    });
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toThrow('native process lost');
    f.session.clearHistory();
    f.session.injectMessage('system', 'Fixture');
    await f.session.runRecoverable('third', { executionJournal: f.journal });
    expect(seen).toHaveLength(3);
    expect(seen[2].binding.revision).toBe(0);
    expect(seen[2].binding.connectionId).not.toBe(seen[0].binding.connectionId);
  });

  it('refuses compaction under a managed provider without ending the connection', async () => {
    const seen: IManagedTurnInput[] = [];
    const f = live(async (input) => {
      seen.push(input);
      return finalFrame(`compact-final-${seen.length}`, `answer-${seen.length}`);
    });
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await expect(f.session.compact()).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'compaction',
    });
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    expect(seen[1].binding).toMatchObject({
      connectionId: seen[0].binding.connectionId,
      revision: 1,
    });
  });

  it('refuses a continuation frame that reuses an earlier turn frame identity', async () => {
    let turn = 0;
    const f = live(async (_input, host) => {
      turn += 1;
      await host.execute(frame('shared-frame', [[`call-${turn}`, turn]]));
      return finalFrame(`reuse-final-${turn}`, `answer-${turn}`);
    });
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_CONFLICT',
      message: 'Managed continuation frame reused an earlier turn frame identity',
    });
    expect(f.effect).toHaveBeenCalledOnce();
  });

  it('refuses a continuation frame that reuses an earlier turn native call identity', async () => {
    let turn = 0;
    const f = live(async (_input, host) => {
      turn += 1;
      await host.execute(frame(`frame-${turn}`, [['shared-call', turn]]));
      return finalFrame(`reuse-final-${turn}`, `answer-${turn}`);
    });
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_CONFLICT',
      message: 'Managed continuation frame reused an earlier turn native call identity',
    });
    expect(f.effect).toHaveBeenCalledOnce();
  });

  it('ends continuation on explicit invalidation', async () => {
    let turn = 0;
    const f = live(async () => finalFrame(`invalid-final-${++turn}`, 'done'));
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    f.session.endManagedContinuation('workspace-rewound');
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_CONTINUATION_ENDED', ended: 'workspace-rewound' });
    expect(f.released).toHaveLength(1);
    expect(f.provider.prepare).toHaveBeenCalledOnce();
  });

  it('does not record a continuation for a turn invalidated while it ran', async () => {
    let turn = 0;
    const f = live(async () => {
      turn += 1;
      if (turn === 2) f.session.endManagedContinuation('workspace-rewound');
      return finalFrame(`mid-final-${turn}`, `answer-${turn}`);
    });
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_CONTINUATION_ENDED', ended: 'workspace-rewound' });
    expect(turn).toBe(2);
    expect(f.released).toHaveLength(1);
  });

  it('refuses a model change with the reason and the conversation continues', async () => {
    let turn = 0;
    const f = live(async () => finalFrame(`model-final-${++turn}`, 'done'));
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    const model = f.session.getModelId();
    await expect(f.session.applyModelOptions({ model: 'other-model' })).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'reconfiguration',
    });
    await expect(f.session.applyModelOptions({ temperature: 0.2 })).rejects.toMatchObject({
      capability: 'requestOptions',
      use: 'temperature',
    });
    expect(f.session.getModelId()).toBe(model);
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    expect(f.provider.prepare).toHaveBeenCalledTimes(2);
  });

  it('refuses a provider swap with the reason and the conversation continues', async () => {
    let turn = 0;
    const f = live(async () => finalFrame(`swap-final-${++turn}`, 'done'));
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    const other = fixture(async () => finalFrame('other-final', 'other'), {}, 'live');
    expect(() => f.session.swapProvider(other.provider, 'fixture-model')).toThrow(
      expect.objectContaining({ capability: 'reconfiguration' }),
    );
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    expect(f.provider.prepare).toHaveBeenCalledTimes(2);
    expect(other.provider.prepare).not.toHaveBeenCalled();
  });

  it('ends continuation on a history replacement and refuses an unnoticed history edit', async () => {
    let turn = 0;
    const f = live(async () => finalFrame(`edit-final-${++turn}`, 'done'));
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    f.session.injectMessage('user', 'smuggled');
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_CONTINUATION_ENDED', ended: 'history-changed' });
    f.session.clearHistory();
    f.session.injectMessage('user', 'replacement');
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_CONTINUATION_ENDED', ended: 'provider-state-gone' });
    expect(f.provider.prepare).toHaveBeenCalledOnce();
  });
});

describe('refusals before native input', () => {
  it('admits a turn past the automatic compaction threshold and still refuses compaction', async () => {
    const seen: IManagedTurnInput[] = [];
    const f = fixture(
      async (input) => {
        seen.push(input);
        return finalFrame(`auto-compact-final-${seen.length}`, `answer-${seen.length}`);
      },
      { checkpointHistory: () => {}, contextMaxTokens: 600 },
      'live',
    );
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await f.session.runRecoverable('long '.repeat(400), { executionJournal: f.journal });
    expect(seen).toHaveLength(2);
    expect(seen[1].binding).toMatchObject({
      connectionId: seen[0].binding.connectionId,
      revision: 1,
    });
    expect(f.session.getContextState().usedTokens).toBeGreaterThan(300);
    await expect(f.session.compact()).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'compaction',
    });
  });

  it('builds the compaction tracker from the capability and refuses a numeric threshold', async () => {
    const f = fixture(async () => finalFrame('t-final', 'done'), {}, 'live');
    expect(f.session.getAutoCompactThreshold()).toBe(false);
    expect(() => f.session.setAutoCompactThreshold(0.5)).toThrow(
      expect.objectContaining({ capability: 'compaction' }),
    );
    expect(() =>
      fixture(async () => finalFrame('t-final', 'done'), { autoCompactThreshold: 0.5 }),
    ).toThrow(expect.objectContaining({ capability: 'compaction' }));
  });

  it('admits the next turn on the context of the last request after a long tool turn', async () => {
    const seen: IManagedTurnInput[] = [];
    const usage = { promptTokens: 20_000, completionTokens: 100, totalTokens: 20_100 };
    const f = fixture(
      async (input, host) => {
        seen.push(input);
        if (seen.length === 1)
          for (let index = 1; index <= 10; index += 1) {
            await host.emit({ kind: 'usage', frameId: `long-frame-${index}`, usage });
            await host.execute(frame(`long-frame-${index}`, [[`long-call-${index}`, index]]));
          }
        const id = `long-final-${seen.length}`;
        await host.emit({ kind: 'usage', frameId: id, usage });
        return finalFrame(id, `answer-${seen.length}`);
      },
      {
        checkpointHistory: () => {},
        contextMaxTokens: 200_000,
      },
      'live',
    );
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    // The turn spent eleven requests; the context holds only the last one.
    expect(sumMessagesUsage(f.session.getHistory())).toMatchObject({
      promptTokens: 220_000,
      completionTokens: 1_100,
    });
    expect(f.session.getContextState().usedTokens).toBe(20_100);
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'answer-2' });
    expect(seen).toHaveLength(2);
    expect(seen[1].binding).toMatchObject({
      connectionId: seen[0].binding.connectionId,
      revision: 1,
    });
  });

  it('keeps the connection after auto permission mode is refused', async () => {
    const seen: IManagedTurnInput[] = [];
    const f = fixture(
      async (input) => {
        seen.push(input);
        return finalFrame(`auto-mode-final-${seen.length}`, `answer-${seen.length}`);
      },
      { checkpointHistory: () => {}, permissionClassifier: { classify: vi.fn() } as never },
      'live',
    );
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    expect(() => f.session.setPermissionMode('auto')).toThrow(MANAGED_AUTO_REFUSAL);
    await f.session.runRecoverable('third', { executionJournal: f.journal });
    expect(seen).toHaveLength(2);
    expect(seen[1].binding).toMatchObject({
      connectionId: seen[0].binding.connectionId,
      revision: 1,
    });
  });
});

describe('managed helper isolation', () => {
  const modelStepHelper = (): IAIProvider =>
    ({ name: 'helper', version: 'h', chat: vi.fn(), validateConfig: () => true }) as never;

  it('refuses a managed provider as the helper with a typed error', () => {
    const managedHelper = createScriptedManagedProvider([], { name: 'other-managed' })
      .provider as never;
    expect(() =>
      fixture(async () => finalFrame('x', 'y'), { helperProvider: managedHelper }),
    ).toThrow(expect.objectContaining({ capability: 'modelRequests', use: 'the helper provider' }));
  });

  it('exposes the explicit helper and never invents one', () => {
    const helper = modelStepHelper();
    expect(
      fixture(async () => finalFrame('x', 'y'), {
        helperProvider: helper,
      }).session.getHelperProvider(),
    ).toBe(helper);
    expect(fixture(async () => finalFrame('x', 'y')).session.getHelperProvider()).toBeUndefined();
  });

  it('refuses auto without an isolated classifier and says what to configure', () => {
    const classifier = { classify: vi.fn() } as never;
    const notDeclared = fixture(async () => finalFrame('x', 'y'), {
      permissionClassifier: classifier,
      permissionClassifierFromHelper: true,
    });
    expect(() => notDeclared.session.setPermissionMode('auto')).toThrow(/helperProvider/);
    const notFromHelper = fixture(
      async () => finalFrame('x', 'y'),
      { permissionClassifier: classifier },
      undefined,
      true,
    );
    expect(() => notFromHelper.session.setPermissionMode('auto')).toThrow(/isolatesHelperRequests/);
    const noClassifier = fixture(async () => finalFrame('x', 'y'), {}, undefined, true);
    expect(() => noClassifier.session.setPermissionMode('auto')).toThrow(MANAGED_AUTO_REFUSAL);
  });

  it('judges tool calls with the isolated classifier in auto mode', async () => {
    const classify = vi.fn(async () => ({ decision: 'allow' as const, reason: 'safe' }));
    const f = fixture(
      async (_input, host) => {
        await host.execute(frame('auto-frame', [['auto-call', 1]]));
        return finalFrame('auto-final', 'done');
      },
      {
        permissions: { allow: [], deny: [], ask: [] },
        permissionClassifier: { classify } as never,
        permissionClassifierFromHelper: true,
      },
      undefined,
      true,
    );
    f.session.setPermissionMode('auto');
    await expect(f.session.runRecoverable('go', { executionJournal: f.journal })).resolves.toEqual({
      status: 'completed',
      response: 'done',
    });
    expect(classify).toHaveBeenCalledTimes(1);
    expect(f.effect).toHaveBeenCalledOnce();
  });

  it('resumes the paused classifier after an approval answered in place', async () => {
    const classify = vi.fn(async () => undefined as never);
    const handler = vi.fn(async () => true);
    const f = fixture(
      async (_input, host) => {
        for (let index = 1; index <= CONSECUTIVE_BLOCK_LIMIT + 2; index += 1)
          await host.execute(frame(`paused-frame-${index}`, [[`paused-call-${index}`, index]]));
        return finalFrame('paused-final', 'done');
      },
      {
        permissions: { allow: [], deny: [], ask: [] },
        permissionClassifier: { classify } as never,
        permissionClassifierFromHelper: true,
        permissionHandler: handler,
      },
      undefined,
      true,
    );
    f.session.setPermissionMode('auto');
    await f.session.runRecoverable('go', { executionJournal: f.journal });
    // The unusable answers pause the gate; the next call goes to the person, who approves in place.
    expect(classify).toHaveBeenCalledTimes(CONSECUTIVE_BLOCK_LIMIT + 1);
    expect(handler).toHaveBeenCalledOnce();
    expect(f.effect).toHaveBeenCalledOnce();
  });

  it('still refuses model-backed hooks under an isolated classifier', async () => {
    const f = fixture(
      async () => finalFrame('x', 'y'),
      {
        permissionClassifier: { classify: vi.fn() } as never,
        permissionClassifierFromHelper: true,
        hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'prompt', prompt: 'p' }] }] } as never,
      },
      undefined,
      true,
    );
    await expect(
      f.session.runRecoverable('go', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'modelRequests',
    });
    expect(f.provider.prepare).not.toHaveBeenCalled();
  });
});

/** Wraps whatever the agent's run rejects with, as a layer between core and the Session would. */
function wrapFailures(session: Session): void {
  const agent = (session as unknown as { agent: ConversationAgent }).agent;
  const original = agent.runManagedTurn.bind(agent);
  vi.spyOn(agent, 'runManagedTurn').mockImplementation((...args) =>
    original(...args).catch((error: unknown) => {
      throw new Error('wrapped', { cause: error });
    }),
  );
}

describe('rejected managed turn on a live process', () => {
  const rejection = (status = 400): TManagedTurnOutcome => ({
    kind: 'rejected',
    messageId: 'native-rejection',
    failure: { status },
  });

  function rejectedFirst(first: TManagedRunStep) {
    const seen: IManagedTurnInput[] = [];
    const f = fixture(
      async (input, host) => {
        seen.push(input);
        if (seen.length > 1) return finalFrame(`after-${seen.length}`, 'continued');
        return first(input, host);
      },
      { checkpointHistory: () => {} },
      'live',
    );
    return { f, seen };
  }

  it('keeps the conversation and continues on the same connection', async () => {
    const { f, seen } = rejectedFirst(async () => rejection());
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.session.getHistory().at(-1)).toMatchObject({
      id: 'native-rejection',
      metadata: { providerError: true },
    });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'continued' });
    expect(seen[1].binding).toMatchObject({
      connectionId: seen[0].binding.connectionId,
      revision: seen[0].binding.revision + 1,
    });
  });

  it('keeps the connection when something wraps the failure between core and the Session', async () => {
    const { f, seen } = rejectedFirst(async () => rejection());
    wrapFailures(f.session);
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toThrow('wrapped');
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'continued' });
    expect(seen[1].binding.connectionId).toBe(seen[0].binding.connectionId);
  });

  it('ends the conversation for a failure the provider threw', async () => {
    const { f } = rejectedFirst(async () => {
      throw Object.assign(new Error('forbidden'), { status: 403 });
    });
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_ERROR' });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'turn-unattested',
    });
    expect(f.provider.prepare).toHaveBeenCalledTimes(1);
  });

  it('ends the conversation for a rejection after a frame', async () => {
    const { f } = rejectedFirst(async (_input, host) => {
      await host.execute(frame('frame-1', [['call-1', 1]]));
      return rejection();
    });
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_PROTOCOL_VIOLATION' });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_CONTINUATION_ENDED', ended: 'turn-unattested' });
  });
});

describe('cancelled managed turn on a live process', () => {
  /** Runs one turn that waits for the person's cancel, then reports it as the provider chooses. */
  function cancellable(
    onCancel: (host: IManagedTurnHost) => Promise<TManagedTurnOutcome>,
    before?: (host: IManagedTurnHost) => Promise<void>,
  ) {
    const seen: IManagedTurnInput[] = [];
    let entered!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const f = fixture(
      async (input, host) => {
        seen.push(input);
        if (seen.length > 1) return finalFrame(`after-${seen.length}`, 'continued');
        await before?.(host);
        entered();
        await new Promise<void>((resolve) =>
          host.signal.aborted
            ? resolve()
            : host.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        return onCancel(host);
      },
      { checkpointHistory: () => {} },
      'live',
    );
    const cancelFirst = async (reason?: Error) => {
      const controller = reason ? new AbortController() : undefined;
      const running = f.session.runRecoverable('first', {
        executionJournal: f.journal,
        ...(controller ? { signal: controller.signal } : {}),
      });
      const rejected = expect(running).rejects.toBeDefined();
      await started;
      if (controller) controller.abort(reason);
      else f.session.abort();
      await rejected;
    };
    return { f, seen, cancelFirst };
  }

  const interrupted =
    (partial?: { id: string; content: string }) => async (): Promise<TManagedTurnOutcome> => ({
      kind: 'interrupted',
      ...(partial === undefined ? {} : { partial }),
    });

  it('keeps the cut-off reply and continues the conversation on the same connection', async () => {
    const { f, seen, cancelFirst } = cancellable(
      interrupted({ id: 'cut-off', content: 'half an answ' }),
    );
    await cancelFirst();
    const history = f.session.getHistory();
    expect(history.map((message) => message.role)).toEqual(['system', 'user', 'assistant']);
    expect(history.at(-1)).toMatchObject({
      id: 'cut-off',
      content: 'half an answ',
      state: 'interrupted',
    });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'continued' });
    expect(seen[1].binding).toMatchObject({
      connectionId: seen[0].binding.connectionId,
      revision: seen[0].binding.revision + 1,
    });
    expect(seen[1].history.map((message) => [message.role, message.content])).toContainEqual([
      'assistant',
      'half an answ',
    ]);
  });

  it('carries a tool frame settled before the cancel into the next binding', async () => {
    const { f, seen, cancelFirst } = cancellable(
      interrupted({ id: 'cut-off', content: 'partial' }),
      async (host) => {
        await host.execute(frame('settled-frame', [['settled-call', 1]]));
      },
    );
    await cancelFirst();
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    expect(f.effect).toHaveBeenCalledOnce();
    expect(seen[1].binding.frameIds).toEqual(['settled-frame']);
    expect(seen[1].binding.actionFrontier).toHaveLength(1);
  });

  it('keeps the connection when a queued host event reaches the turn after it is cancelled', async () => {
    const reason = new Error('The caller cancelled the turn');
    let rejectedEvent: unknown;
    const { f, seen, cancelFirst } = cancellable(async (host) => {
      await host
        .emit({ kind: 'thinking-delta', frameId: 'late-frame', text: 'late' })
        .catch((error: unknown) => {
          rejectedEvent = error;
        });
      return interrupted()();
    });

    await cancelFirst(reason);
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'continued' });
    expect(seen[1].binding).toMatchObject({ connectionId: seen[0].binding.connectionId });
    expect(rejectedEvent).toBe(reason);
  });

  it('keeps the connection when something wraps the failure between core and the Session', async () => {
    const { f, seen, cancelFirst } = cancellable(
      interrupted({ id: 'cut-off', content: 'half an answ' }),
    );
    wrapFailures(f.session);
    await cancelFirst();
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toEqual({ status: 'completed', response: 'continued' });
    expect(seen[1].binding.connectionId).toBe(seen[0].binding.connectionId);
  });

  it('keeps an empty interrupted reply for a blank cut-off and still continues', async () => {
    const { f, seen, cancelFirst } = cancellable(interrupted({ id: 'blank', content: '   ' }));
    await cancelFirst();
    expect(f.session.getHistory().map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
    ]);
    expect(f.session.getHistory().at(-1)).toMatchObject({ content: '', state: 'interrupted' });
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).resolves.toMatchObject({ status: 'completed' });
    expect(seen).toHaveLength(2);
  });

  it('ends the conversation when the provider reports an interruption nobody asked for', async () => {
    const f = fixture(
      async () => {
        return { kind: 'interrupted', partial: { id: 'x', content: 'text' } };
      },
      { checkpointHistory: () => {} },
      'live',
    );
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toBeDefined();
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'turn-unattested',
    });
    expect(f.provider.prepare).toHaveBeenCalledTimes(1);
  });

  it('ends the conversation when a host failure other than the cancel happened during the turn', async () => {
    const { f, cancelFirst } = cancellable(
      interrupted({ id: 'cut-off', content: 'text' }),
      async (host) => {
        await host
          .emit({ kind: 'text-delta', frameId: 'frame', text: 'x' } as unknown as TManagedTurnEvent)
          .catch(() => undefined);
      },
    );
    await cancelFirst();
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'turn-unattested',
    });
    expect(f.provider.prepare).toHaveBeenCalledTimes(1);
  });
});

describe('the admission step of a live managed turn', () => {
  function twoTurns(options: Parameters<typeof fixture>[1] = {}) {
    const seen: IManagedTurnInput[] = [];
    let turns = 0;
    const f = fixture(
      async (input) => {
        seen.push(input);
        return finalFrame(`reply-${(turns += 1)}`, `answer ${turns}`);
      },
      { checkpointHistory: () => {}, ...options },
      'live',
    );
    return { f, seen };
  }

  it.each(['refused', 'cancelled'] as const)(
    'leaves the history and the binding as they were when preparation is %s, and the next turn runs',
    async (how) => {
      const { f, seen } = twoTurns();
      await f.session.runRecoverable('first', { executionJournal: f.journal });
      const before = f.session.getHistory();
      vi.mocked(f.provider.prepare).mockImplementationOnce(async () => {
        if (how === 'refused') return { kind: 'refused', reason: 'provider' };
        f.session.abort();
        return { kind: 'ready', turn: { run: async () => ({ kind: 'interrupted' }) } };
      });
      await expect(
        f.session.runRecoverable('second', { executionJournal: f.journal }),
      ).rejects.toMatchObject(
        how === 'refused' ? { code: 'MANAGED_TURN_REFUSED' } : { name: 'AbortError' },
      );
      expect(f.session.getHistory()).toEqual(before);

      await expect(
        f.session.runRecoverable('third', { executionJournal: f.journal }),
      ).resolves.toEqual({ status: 'completed', response: 'answer 2' });
      expect(seen[1].binding).toMatchObject({
        connectionId: seen[0].binding.connectionId,
        revision: seen[0].binding.revision + 1,
      });
      expect(seen[1].history).toEqual(before);
      expect(seen[1].prompt).toBe('third');
    },
  );

  it('refuses the turn with the reason when the connection ended during preparation, history unchanged', async () => {
    const { f } = twoTurns();
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    const before = f.session.getHistory();
    vi.mocked(f.provider.prepare).mockImplementationOnce(async () => ({
      kind: 'refused',
      reason: 'connection-ended',
    }));
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_TURN_REFUSED', reason: 'connection-ended' });
    expect(f.session.getHistory()).toEqual(before);
    // The ended connection cannot be continued, and nothing here can restart it.
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_CONTINUATION_ENDED', ended: 'provider-state-gone' });
  });

  it('ends continuation when the user message cannot be saved after the admission began', async () => {
    let failSave = false;
    const { f } = twoTurns({
      checkpointHistory: () => {
        if (failSave) throw new Error('disk full');
      },
    });
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    failSave = true;
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toThrow('disk full');
    failSave = false;
    f.session.checkpoint();
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'turn-unattested',
    });
    // The provider prepared the second turn but its native loop never ran.
    expect(f.provider.prepare).toHaveBeenCalledTimes(2);
  });
});

describe('releasing the provider connection', () => {
  let turns = 0;
  const settledLive = (
    run: TManagedRunStep = async () => finalFrame(`reply-${++turns}`, 'answer'),
  ) => fixture(run, { checkpointHistory: () => {} }, 'live');
  const firstConnection = (f: ReturnType<typeof settledLive>) =>
    vi.mocked(f.provider.prepare).mock.calls[0]![0].binding.connectionId;

  it('keeps the connection while turns continue on it', async () => {
    const f = settledLive();
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await f.session.runRecoverable('second', { executionJournal: f.journal });
    expect(f.released).toEqual([]);
  });

  it('releases it once when the conversation is cleared', async () => {
    const f = settledLive();
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    f.session.clearHistory();
    f.session.clearHistory();
    await f.session.shutdown();
    expect(f.released).toEqual([firstConnection(f)]);
  });

  it('releases it once at shutdown', async () => {
    const f = settledLive();
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    await f.session.shutdown();
    await f.session.shutdown();
    expect(f.released).toEqual([firstConnection(f)]);
  });

  it('releases it when the host ends it for a change it cannot observe', async () => {
    const f = settledLive();
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    f.session.endManagedContinuation('workspace-rewound');
    f.session.endManagedContinuation('workspace-rewound');
    await f.session.shutdown();
    expect(f.released).toEqual([firstConnection(f)]);
  });

  it('releases the connection of a begun turn that ended unattested, once', async () => {
    const f = settledLive(async () => {
      throw Object.assign(new Error('forbidden'), { status: 403 });
    });
    await expect(
      f.session.runRecoverable('first', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_ERROR' });
    expect(f.released).toEqual([firstConnection(f)]);
    await f.session.shutdown();
    expect(f.released).toEqual([firstConnection(f)]);
  });

  it('releases the connection when the user message could not be saved after the turn began', async () => {
    let failSave = false;
    const f = fixture(
      async () => finalFrame('reply-1', 'answer'),
      {
        checkpointHistory: () => {
          if (failSave) throw new Error('disk full');
        },
      },
      'live',
    );
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    failSave = true;
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toThrow('disk full');
    expect(f.released).toEqual([firstConnection(f)]);
    failSave = false;
    f.session.checkpoint();
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ ended: 'turn-unattested' });
    expect(f.released).toHaveLength(1);
  });

  it('releases the connection a preparation reported as ended, and names why a live-only provider cannot go on', async () => {
    const f = settledLive();
    await f.session.runRecoverable('first', { executionJournal: f.journal });
    vi.mocked(f.provider.prepare).mockImplementationOnce(async () => ({
      kind: 'refused',
      reason: 'connection-ended',
    }));
    await expect(
      f.session.runRecoverable('second', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ code: 'MANAGED_TURN_REFUSED', reason: 'connection-ended' });
    expect(f.released).toEqual([firstConnection(f)]);
    await expect(
      f.session.runRecoverable('third', { executionJournal: f.journal }),
    ).rejects.toMatchObject({ ended: 'provider-state-gone' });
    await f.session.shutdown();
    expect(f.released).toHaveLength(1);
  });
});
