/**
 * The session names itself once, after its first turn that ran, with the provider it uses
 * then. A failed turn or a failed title generation leaves the next turn to try again.
 */

import { createAssistantMessage } from '@robota-sdk/agent-core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { InteractiveSession } from '../interactive-session.js';
import { SessionAutoNaming, UNNAMED_MANAGED_NOTICE } from '../session-auto-naming.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { createSideCallPort } from '../../__tests__/side-call-port.js';
import { sessionUsageRecords } from './session-usage-records.js';

import type {
  IAIProvider,
  IChatOptions,
  IProviderCallStatement,
  TExecutionProvider,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type {
  IInteractiveSessionEvents,
  IInteractiveSessionRecord,
  TInteractiveEventName,
  TSessionLoadOutcome,
} from '@robota-sdk/agent-interface/session';

const testHost = createTestFrameworkHost();

interface IFakeProvider extends IAIProvider {
  chat: Mock<IAIProvider['chat']>;
}

function fakeProvider(title: string | Promise<string>): IFakeProvider {
  return {
    name: 'fake',
    chat: vi.fn(async () => ({ role: 'assistant', content: await title })),
  } as unknown as IFakeProvider;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function runtimeSession(initial: IAIProvider): Record<string, unknown> {
  let provider = initial;
  const port = createSideCallPort();
  return {
    sideCall: vi.fn(port.sideCall),
    run: vi.fn().mockResolvedValue('answer'),
    abort: vi.fn(),
    assertInputAllowed: vi.fn(),
    getConversationSnapshot(
      this: Pick<import('@robota-sdk/agent-session').Session, 'getSessionId' | 'getHistory'>,
    ) {
      return { id: this.getSessionId(), cwd: '/workspace', messages: this.getHistory() };
    },
    getHistory: vi.fn().mockReturnValue([]),
    getContextState: () => ({
      maxTokens: 100,
      usedTokens: 0,
      usedPercentage: 0,
      remainingPercentage: 100,
    }),
    getSessionId: () => 'session_auto_name',
    getModelId: () => 'test-model',
    getProviderId: () => 'fake',
    getMessageCount: () => 0,
    getSystemMessage: vi.fn().mockReturnValue('system'),
    getSystemPromptManifest: () => undefined,
    getToolSchemas: vi.fn().mockReturnValue([]),
    getEventService: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
    injectMessage: vi.fn(),
    getExecutionProvider: () => provider,
    swapProvider: (next: IAIProvider) => {
      provider = next;
    },
  };
}

async function runTurn(session: InteractiveSession, input: string): Promise<void> {
  const handle = await session.submit(input);
  await handle.completed;
}

/** The next name the session gives itself. */
function nextName(session: InteractiveSession): Promise<string> {
  return new Promise((resolve) => {
    session.on('session_renamed', ({ name }) => resolve(name));
  });
}

/** Settles when the session's name is read next, which the naming does right before it writes one. */
function nameRead(session: InteractiveSession): Promise<void> {
  const getName = session.getName.bind(session);
  return new Promise((resolve) => {
    vi.spyOn(session, 'getName').mockImplementation(() => {
      resolve();
      return getName();
    });
  });
}

/**
 * A session built on a real `Session`, so a title request crosses the call path that observes it
 * and the usage it records is the session's own. The first request answers the turn; the second
 * is the title, and `titleAsked` settles when it arrives.
 */
function realSession(
  title: Promise<TUniversalMessage> | TUniversalMessage,
  extra: Partial<ConstructorParameters<typeof InteractiveSession>[0]> = {},
  titleStatement?: IProviderCallStatement,
): { session: InteractiveSession; titleAsked: Promise<void>; dispose: () => Promise<void> } {
  const cwd = mkdtempSync(join(tmpdir(), 'robota-auto-name-'));
  const asked = deferred<void>();
  const provider = {
    name: 'fake',
    version: '1',
    chat: vi
      .fn()
      .mockImplementationOnce(async () => createAssistantMessage('answer'))
      .mockImplementationOnce(async (_messages: TUniversalMessage[], options?: IChatOptions) => {
        asked.resolve();
        const reply = await title;
        if (titleStatement !== undefined) options?.onSettlement?.(titleStatement);
        return reply;
      }),
    generateResponse: vi.fn(),
    supportsTools: () => true,
    validateConfig: () => true,
  } as unknown as IFakeProvider;
  const session = new InteractiveSession({
    host: testHost,
    cwd,
    provider,
    model: 'test-model',
    bare: true,
    defaultTools: [],
    autoName: true,
    ...extra,
  } as never);
  return {
    session,
    titleAsked: asked.promise,
    dispose: async () => {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

describe('InteractiveSession auto-naming', () => {
  it('names the session after its first turn', async () => {
    const provider = fakeProvider('refactor-auth-middleware');
    const runtime = runtimeSession(provider);
    const session = new InteractiveSession({
      host: testHost,
      session: runtime as never,
      cwd: '/tmp',
      autoName: true,
    });
    const named = nextName(session);

    await runTurn(session, 'Refactor the auth middleware');

    // A title is asked for as the turn ends: once the turn is over without a request, none comes.
    expect(runtime['sideCall']).toHaveBeenCalledTimes(1);
    expect(await named).toBe('refactor-auth-middleware');
    expect(session.getName()).toBe('refactor-auth-middleware');
    expect(provider.chat).toHaveBeenCalledTimes(1);
    expect(sessionUsageRecords(session)).toEqual([]);
    // Naming never enables hosted tools: the title call disables tool use.
    expect(provider.chat.mock.calls[0]?.[1]).toMatchObject({ toolChoice: 'none' });

    await runTurn(session, 'Now the tests');
    expect(runtime['sideCall']).toHaveBeenCalledTimes(1);
  });

  it('does not name a session unless the host turns it on', async () => {
    const runtime = runtimeSession(fakeProvider('never-used'));
    const session = new InteractiveSession({
      host: testHost,
      session: runtime as never,
      cwd: '/tmp',
    });

    await runTurn(session, 'Hello');

    expect(runtime['sideCall']).not.toHaveBeenCalled();
    expect(session.getName()).toBeUndefined();
  });

  it('keeps a name the session already has', async () => {
    const runtime = runtimeSession(fakeProvider('generated-title'));
    const session = new InteractiveSession({
      host: testHost,
      session: runtime as never,
      cwd: '/tmp',
      sessionName: 'given-name',
      autoName: true,
    });

    await runTurn(session, 'Hello');

    expect(runtime['sideCall']).not.toHaveBeenCalled();
    expect(session.getName()).toBe('given-name');
  });

  it('lets a rename made while the title is generated win', async () => {
    const title = deferred<string>();
    const asked = deferred<void>();
    const provider = fakeProvider('unused');
    provider.chat.mockImplementation(async () => {
      asked.resolve();
      return createAssistantMessage(await title.promise);
    });
    const renamed = vi.fn();
    const session = new InteractiveSession({
      host: testHost,
      session: runtimeSession(provider) as never,
      cwd: '/tmp',
      autoName: true,
    });
    session.on('session_renamed', renamed);

    await runTurn(session, 'Hello');
    await asked.promise;
    session.setName('chosen-by-user');
    const decided = Promise.race([nameRead(session), nextName(session)]);
    title.resolve('generated-title');
    await decided;

    expect(session.getName()).toBe('chosen-by-user');
    expect(renamed).not.toHaveBeenCalled();
  });

  it('persists the separately priced title request after a concurrent manual rename', async () => {
    const reply = deferred<TUniversalMessage>();
    let stored: IInteractiveSessionRecord | undefined;
    // The title request is one observation: the route that answered, its usage and its cost.
    const sideCalls = () =>
      stored?.history?.filter(
        (entry) =>
          entry.type === 'usage-observation' &&
          (entry.data as { source?: { scope?: string } }).source?.scope === 'side',
      ) ?? [];
    const sideCallSaved = deferred<void>();
    const sessionStore = withHoldReadClaim({
      load: (): TSessionLoadOutcome =>
        stored === undefined ? { status: 'missing' } : { status: 'valid', record: stored },
      save: (record: IInteractiveSessionRecord) => {
        stored = structuredClone(record);
        if (sideCalls().length > 0) sideCallSaved.resolve();
      },
      list: () => [],
      delete: () => false,
    });
    const { session, titleAsked, dispose } = realSession(reply.promise, { sessionStore } as never, {
      usage: {
        promptTokens: 100,
        completionTokens: 10,
        totalTokens: 110,
        cacheReadTokens: 60,
        cacheWriteTokens: 10,
      },
      cost: { status: 'estimated', amountMicroUsd: 155 },
    });

    try {
      await runTurn(session, 'A private first prompt');
      await titleAsked;
      session.setName('owner-title');
      reply.resolve(
        createAssistantMessage('private-title-response', {
          metadata: { model: 'title-model' },
        }),
      );

      const source = { scope: 'side', id: 'session-title', label: 'Session title' };
      const cost = { status: 'estimated', amountMicroUsd: 155 };
      await sideCallSaved.promise;
      expect(sideCalls()).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            providerId: 'fake',
            modelId: 'title-model',
            source,
            usage: expect.objectContaining({ cost }),
          }),
        }),
      ]);
      expect(stored?.name).toBe('owner-title');
      expect(sessionUsageRecords(session)).toEqual([
        expect.objectContaining({ promptTokens: 100, completionTokens: 10, cost, source }),
      ]);
      expect(
        JSON.stringify(stored?.history?.filter((entry) => entry.type.startsWith('usage'))),
      ).not.toMatch(/private first prompt|private-title-response/);
    } finally {
      await dispose();
    }
  });

  it('records stated title tokens without guessing the cost of an unpriced model', async () => {
    const { session, dispose } = realSession(
      createAssistantMessage('generated-title'),
      {},
      {
        usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
        cost: { status: 'unknown', reason: 'no-rate' },
      },
    );

    try {
      // The request's usage is on record before its title is.
      const named = nextName(session);
      await runTurn(session, 'Hello');
      expect(await named).toBe('generated-title');
      expect(session.getFullHistory()).toContainEqual(
        expect.objectContaining({
          type: 'usage-observation',
          data: expect.objectContaining({
            usage: expect.objectContaining({
              cost: { status: 'unknown', unpriced: 1 },
              totalTokens: 5,
            }),
          }),
        }),
      );
      expect(sessionUsageRecords(session)[0]).toMatchObject({
        cost: { status: 'unknown', unpriced: 1 },
      });
    } finally {
      await dispose();
    }
  });

  it('uses the provider the session switched to before the turn ended', async () => {
    const first = fakeProvider('from-first');
    const second = fakeProvider('from-second');
    const runtime = runtimeSession(first);
    const session = new InteractiveSession({
      host: testHost,
      session: runtime as never,
      cwd: '/tmp',
      provider: first,
      autoName: true,
    });

    (runtime['swapProvider'] as (next: IAIProvider) => void)(second);
    const named = nextName(session);
    await runTurn(session, 'Hello');

    expect(await named).toBe('from-second');
    expect(first.chat).not.toHaveBeenCalled();
  });
});

describe('InteractiveSession auto-naming under a managed provider', () => {
  it('sends only the typed question to the helper and uses it for the local naming fallback', async () => {
    const helper = fakeProvider('!');
    const runtime = runtimeSession(fakeProvider('unused'));
    const managedProvider = createScriptedManagedProvider([], { name: 'managed' }).provider;
    const session = new InteractiveSession({
      host: testHost,
      session: {
        ...runtime,
        getExecutionProvider: () => managedProvider,
        refreshUnresolvedExecutions: async () => undefined,
      } as never,
      provider: managedProvider,
      execution: { journals: {} as never, helperProvider: helper as never },
      cwd: '/tmp',
      autoName: true,
    });
    const question = 'Summarize the selected notes';
    const display = `${question}\n\nAttached files: private-title-name.txt`;
    const named = nextName(session);
    const turn = await session.submit(question, display, undefined, {
      textAttachments: [{ name: 'private-title-name.txt', text: 'provider-only-attachment-body' }],
    });
    await turn.completed;
    expect(await named).toBe('summarize-the-selected-notes');
    expect(helper.chat).toHaveBeenCalledTimes(1);
    expect(helper.chat.mock.calls[0]?.[0].find((message) => message.role === 'user')?.content).toBe(
      question,
    );
    expect(runtime.run).toHaveBeenCalledWith(
      expect.stringContaining('provider-only-attachment-body'),
      question,
    );
    expect(session.getFullHistory().find((entry) => entry.type === 'user')).toMatchObject({
      data: { content: display },
    });
  });

  it('does not ask a provider to name an attachment-only turn', async () => {
    const runtime = runtimeSession(fakeProvider('unused'));
    const session = new InteractiveSession({
      host: testHost,
      session: runtime as never,
      cwd: '/tmp',
      autoName: true,
    });
    const turn = await session.submit('', 'Attached files: selected.txt', undefined, {
      textAttachments: [{ name: 'selected.txt', text: 'attachment-only-body' }],
    });
    await turn.completed;
    expect(runtime['sideCall']).not.toHaveBeenCalled();
    expect(session.getName()).toBeUndefined();
    expect(runtime.run).toHaveBeenCalledWith(
      expect.stringContaining('Review the attached files.'),
      '',
    );
  });

  it('says once that the session stays unnamed when no helper is configured', async () => {
    const managedProvider = createScriptedManagedProvider([], { name: 'managed' }).provider;
    const session = new InteractiveSession({
      host: testHost,
      session: {
        ...runtimeSession(fakeProvider('unused')),
        getExecutionProvider: () => managedProvider,
        getHelperProvider: () => undefined,
      } as never,
      cwd: '/tmp',
      autoName: true,
    });

    await runTurn(session, 'First');
    await runTurn(session, 'Second');

    const notices = session
      .getFullHistory()
      .filter((entry) => JSON.stringify(entry.data).includes(UNNAMED_MANAGED_NOTICE));
    expect(notices).toHaveLength(1);
    expect(session.getName()).toBeUndefined();
  });
});

describe('SessionAutoNaming', () => {
  function bus(): {
    on: <E extends TInteractiveEventName>(event: E, handler: IInteractiveSessionEvents[E]) => void;
    emit: (event: TInteractiveEventName, ...args: unknown[]) => void;
  } {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    return {
      on: (event, handler) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler as never]);
      },
      emit: (event, ...args) => {
        for (const handler of handlers.get(event) ?? []) handler(...args);
      },
    };
  }

  it('does not take a remote-control notice for the first message', async () => {
    const events = bus();
    const provider = fakeProvider('real-title');
    let name: string | undefined;
    const naming = new SessionAutoNaming({
      on: events.on,
      getName: () => name,
      setName: (next) => {
        name = next;
      },
      emitRenamed: () => {},
      getProvider: () => provider,
      getHelperProvider: () => undefined,
      sideCall: createSideCallPort().sideCall,
      notify: () => {},
    });

    events.emit('user_message', '[remote-control] queued input from remote:1 was cancelled.');
    events.emit('interrupted', {});
    events.emit('turn_source', 'user');
    events.emit('user_message', 'Fix the flaky test');
    events.emit('complete', {});

    await naming.generating;
    expect(name).toBe('real-title');
    expect(provider.chat).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(provider.chat.mock.calls[0])).toContain('Fix the flaky test');
    expect(JSON.stringify(provider.chat.mock.calls[0])).not.toContain('remote-control');
  });

  function namingFor(provider: IAIProvider): {
    naming: SessionAutoNaming;
    events: ReturnType<typeof bus>;
    name: () => string | undefined;
    renamed: ReturnType<typeof vi.fn>;
  } {
    const events = bus();
    const renamed = vi.fn();
    let name: string | undefined;
    const naming = new SessionAutoNaming({
      on: events.on,
      getName: () => name,
      setName: (next) => {
        name = next;
      },
      emitRenamed: renamed,
      getProvider: () => provider,
      getHelperProvider: () => undefined,
      sideCall: createSideCallPort().sideCall,
      notify: () => {},
    });
    return { naming, events, name: () => name, renamed };
  }

  function turn(events: ReturnType<typeof bus>, message: string, end: 'complete' | 'error'): void {
    events.emit('turn_source', 'user');
    events.emit('user_message', message);
    events.emit(end, end === 'error' ? new Error('turn failed') : {});
  }

  it('does not spend its attempt on a turn that failed: the next turn names the session', async () => {
    const provider = fakeProvider('second-title');
    const { naming, events, name } = namingFor(provider);

    turn(events, 'First', 'error');
    expect(naming.generating).toBeUndefined();

    turn(events, 'Second', 'complete');

    await naming.generating;
    expect(name()).toBe('second-title');
    expect(provider.chat).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(provider.chat.mock.calls[0])).toContain('Second');
    expect(JSON.stringify(provider.chat.mock.calls[0])).not.toContain('First');
  });

  it('names from a turn that completed after a background error was reported during it', async () => {
    const provider = fakeProvider('the-title');
    const { naming, events, name } = namingFor(provider);

    events.emit('turn_source', 'user');
    events.emit('user_message', 'Fix the build');
    events.emit('error', new Error('background failure'));
    events.emit('complete', {});

    await naming.generating;
    expect(name()).toBe('the-title');
  });

  it('retries a failed title generation on the next turn, then never renames', async () => {
    const provider = fakeProvider('retried-title');
    provider.chat.mockRejectedValueOnce(new Error('provider down'));
    const { naming, events, name, renamed } = namingFor(provider);

    turn(events, 'First', 'complete');
    await naming.generating;
    expect(provider.chat).toHaveBeenCalledTimes(1);
    expect(name()).toBeUndefined();

    turn(events, 'Second', 'complete');
    await naming.generating;
    expect(name()).toBe('retried-title');
    expect(provider.chat).toHaveBeenCalledTimes(2);

    turn(events, 'Third', 'complete');
    expect(naming.generating).toBeUndefined();
    expect(provider.chat).toHaveBeenCalledTimes(2);
    expect(renamed).toHaveBeenCalledTimes(1);
  });

  it('starts one generation at a time: a turn ending while a title is generated does not start another', async () => {
    const title = deferred<string>();
    const provider = fakeProvider(title.promise);
    const { naming, events, name } = namingFor(provider);

    turn(events, 'First', 'complete');
    const first = naming.generating;
    expect(first).toBeDefined();
    turn(events, 'Second', 'complete');
    expect(naming.generating).toBe(first);
    title.resolve('first-title');

    await first;
    expect(name()).toBe('first-title');
    expect(provider.chat).toHaveBeenCalledTimes(1);
  });

  describe('under a managed provider', () => {
    const managedProvider: TExecutionProvider = createScriptedManagedProvider([], {
      name: 'managed',
    }).provider;

    function managedNaming(helper: IAIProvider | undefined) {
      const events = bus();
      const notify = vi.fn();
      let name: string | undefined;
      const naming = new SessionAutoNaming({
        on: events.on,
        getName: () => name,
        setName: (next) => {
          name = next;
        },
        emitRenamed: () => {},
        getProvider: () => managedProvider,
        getHelperProvider: () => helper,
        sideCall: createSideCallPort().sideCall,
        notify,
      });
      return { naming, events, notify, name: () => name };
    }

    it('names the session with the explicit helper', async () => {
      const helper = fakeProvider('helper-title');
      const { naming, events, notify, name } = managedNaming(helper);
      turn(events, 'Hello', 'complete');
      await naming.generating;
      expect(name()).toBe('helper-title');
      expect(helper.chat).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
    });

    it('stays unnamed with exactly one notice across turns when there is no helper', async () => {
      const { naming, events, notify, name } = managedNaming(undefined);
      turn(events, 'First', 'complete');
      turn(events, 'Second', 'complete');
      turn(events, 'Third', 'complete');
      expect(naming.generating).toBeUndefined();
      expect(name()).toBeUndefined();
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0]?.[0]).toContain('helperProvider');
    });
  });
});
