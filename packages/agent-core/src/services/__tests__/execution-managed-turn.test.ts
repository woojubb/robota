import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationAgent } from '../../core/conversation-agent';
import { ObservableEventService } from '../../event-service/event-service';
import type {
  IRecoverableExecutionJournal,
  TExecutionJournalRecord,
} from '../../interfaces/execution-journal';
import type { IManagedRunOptions } from '../../interfaces/agent';
import type {
  IManagedRunProvider,
  IManagedTurnAdmission,
  IManagedTurnHost,
} from '../../interfaces/managed-provider';
import {
  createManagedRunHarness,
  createScriptedManagedProvider,
  managedToolFrame,
  managedTurnInput,
} from '../../testing';
import { EXECUTION_EVENT_PREFIX, EXECUTION_EVENTS } from '../execution-constants';
import type { TPluginWithHooks } from '../plugin-hook-dispatcher';

const EXECUTION_ERROR = `${EXECUTION_EVENT_PREFIX}.${EXECUTION_EVENTS.ERROR}`;
const EXECUTION_START = `${EXECUTION_EVENT_PREFIX}.${EXECUTION_EVENTS.START}`;

function recorder(calls: string[]): TPluginWithHooks {
  // Answers every hook name the host looks up, so each hook a turn reaches is recorded.
  const identity: Record<string, unknown> = { name: 'hook-recorder', version: 'fixture' };
  return new Proxy(identity, {
    get: (target, key) =>
      typeof key === 'symbol' || key in target
        ? Reflect.get(target, key)
        : () => {
            calls.push(key);
          },
  }) as unknown as TPluginWithHooks;
}

function managedAgent(provider: IManagedRunProvider): ConversationAgent {
  return new ConversationAgent({
    name: 'managed-frame',
    aiProviders: [provider],
    defaultModel: { provider: provider.name, model: 'managed-model' },
  });
}

function admission(): IManagedTurnAdmission {
  return {
    binding: managedTurnInput().binding,
    check: () => {},
    assertActive: () => {},
    begin: () => {},
    settle: () => {},
  };
}

/** The options a Session maps for one managed turn: the honoured ones, over an in-memory journal. */
function managedOptions(signal: AbortSignal): IManagedRunOptions {
  const records: TExecutionJournalRecord[] = [];
  const journal: IRecoverableExecutionJournal = {
    append: async (record) => void records.push(structuredClone(record)),
    read: async () => structuredClone(records),
  };
  return { signal, sessionId: 'session', executionJournal: journal };
}

function observed() {
  const names: string[] = [];
  const service = new ObservableEventService();
  service.subscribe((event) => void names.push(event));
  return { service, names };
}

describe('a managed turn inside the turn frame', () => {
  it('announces a failed turn once: the error hook and the execution error event', async () => {
    const hooks: string[] = [];
    const { service, names } = observed();
    const f = createManagedRunHarness(
      [
        () => {
          throw new Error('native process crashed');
        },
      ],
      { plugins: [recorder(hooks)], eventService: service },
    );

    const result = await f.execute();

    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('native process crashed') },
    });
    expect(hooks.filter((hook) => hook === 'onError')).toHaveLength(1);
    expect(names.filter((name) => name === EXECUTION_ERROR)).toHaveLength(1);
    expect(names.filter((name) => name === EXECUTION_START)).toHaveLength(1);
  });

  it('refuses before START: nothing is announced and nothing is written', async () => {
    const hooks: string[] = [];
    const { service, names } = observed();
    const f = createManagedRunHarness([], { plugins: [recorder(hooks)], eventService: service });
    f.abort.abort();

    await expect(f.execute()).rejects.toMatchObject({ name: 'AbortError' });

    expect(names.filter((name) => name === EXECUTION_START)).toHaveLength(0);
    expect(hooks).toEqual([]);
    expect(f.history()).toEqual([]);
    expect(f.records).toEqual([]);
  });

  it('reports a live batch to the turn observers once, and announces each message once', async () => {
    const f = createManagedRunHarness([{ execute: managedToolFrame('frame-1', [['call-1', 1]]) }]);

    await expect(f.execute()).resolves.toMatchObject({ success: true });

    const named = (name: string) => f.events.filter((event) => event.name === name);
    expect(named('tool_batch_started')).toHaveLength(1);
    expect(named('tool_execution_request')).toHaveLength(1);
    expect(named('tool_execution_result')).toHaveLength(1);
    const appended = named('history_mutation').map(
      (event) => (event.data as { index: number }).index,
    );
    expect(appended).toEqual(f.history().map((_message, index) => index));
  });

  it('resolves a cancelled turn for the agent with its signal aborted', async () => {
    const controller = new AbortController();
    const { provider } = createScriptedManagedProvider(
      [() => controller.abort(), { interrupt: { id: 'partial-1', content: 'half an answer' } }],
      { continuation: 'live' },
    );
    const agent = managedAgent(provider);
    const interrupted = vi.fn();
    try {
      const reply = await agent.runManagedTurn(
        'do the work',
        { ...admission(), settle: interrupted },
        managedOptions(controller.signal),
      );

      expect(reply).toBe('half an answer');
      expect(controller.signal.aborted).toBe(true);
      expect(interrupted).toHaveBeenCalledTimes(1);
    } finally {
      await agent.destroy();
    }
  });

  it('ends a cancelled turn with no partial in an empty interrupted message the settlement names', async () => {
    const controller = new AbortController();
    const { provider } = createScriptedManagedProvider(
      [() => controller.abort(), { end: { kind: 'interrupted' } }],
      { continuation: 'live' },
    );
    const agent = managedAgent(provider);
    const settle = vi.fn();
    try {
      await expect(
        agent.runManagedTurn(
          'do the work',
          { ...admission(), settle },
          managedOptions(controller.signal),
        ),
      ).resolves.toBe('');

      const last = agent.getHistory().at(-1);
      expect(last).toMatchObject({ role: 'assistant', content: '', state: 'interrupted' });
      expect(settle).toHaveBeenCalledOnce();
      expect(settle).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'interrupted', messageId: last?.id }),
      );
    } finally {
      await agent.destroy();
    }
  });

  it('begins in the step that commits the user message, after every refusal and before its hooks', async () => {
    const order: string[] = [];
    const f = createManagedRunHarness([], {
      plugins: [recorder(order)],
      admission: {
        check: () => void order.push('check'),
        begin: () => void order.push('begin'),
      },
      preparing: () => void order.push('prepare'),
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });

    const steps = ['check', 'prepare', 'begin', 'beforeRun', 'onMessageAdded'].map((step) =>
      order.indexOf(step),
    );
    expect(steps.every((at) => at >= 0)).toBe(true);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    const userAppend = f.events.findIndex((event) => event.name === 'history_mutation');
    expect(userAppend).toBe(0);
  });

  it('leaves history untouched and runs the next turn when a preparation is cancelled', async () => {
    const first = new AbortController();
    let preparations = 0;
    const { provider } = createScriptedManagedProvider([], {
      continuation: 'live',
      preparing: () => {
        preparations += 1;
        if (preparations === 1) first.abort();
      },
    });
    const agent = managedAgent(provider);
    const begin = vi.fn();
    try {
      const before = agent.getHistory();
      await expect(
        agent.runManagedTurn('first', { ...admission(), begin }, managedOptions(first.signal)),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(begin).not.toHaveBeenCalled();
      expect(agent.getHistory()).toEqual(before);

      await expect(
        agent.runManagedTurn(
          'second',
          { ...admission(), begin },
          managedOptions(new AbortController().signal),
        ),
      ).resolves.toBe('done');
      expect(begin).toHaveBeenCalledOnce();
    } finally {
      await agent.destroy();
    }
  });

  it.each(['connection-ended', 'provider'] as const)(
    'refuses the turn with the %s reason and leaves history untouched',
    async (reason) => {
      const { provider, started } = createScriptedManagedProvider([], {
        continuation: 'live',
        preparing: () => ({ kind: 'refused', reason }),
      });
      const agent = managedAgent(provider);
      const begin = vi.fn();
      try {
        const before = agent.getHistory();
        await expect(
          agent.runManagedTurn(
            'first',
            { ...admission(), begin },
            managedOptions(new AbortController().signal),
          ),
        ).rejects.toMatchObject({ code: 'MANAGED_TURN_REFUSED', reason });
        expect(begin).not.toHaveBeenCalled();
        expect(started()).toBe(0);
        expect(agent.getHistory()).toEqual(before);
      } finally {
        await agent.destroy();
      }
    },
  );

  it('refuses a managed provider in run() and takes no admission there', async () => {
    const { provider, runs } = createScriptedManagedProvider([]);
    const agent = managedAgent(provider);
    try {
      await expect(
        // @ts-expect-error a managed admission is no run option
        agent.run('do the work', { managedTurn: admission() }),
      ).rejects.toMatchObject({ code: 'EXECUTION_CAPABILITY_UNAVAILABLE' });
      expect(runs).toHaveLength(0);
    } finally {
      await agent.destroy();
    }
  });
});

describe('the liveness of a managed turn', () => {
  afterEach(() => vi.useRealTimers());

  // Only the timers the host's clocks use: a faked Date would move the turn's own timestamps.
  const useClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const never = () => new Promise<never>(() => {});
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  it('fails a stalled run at the configured idle bound', async () => {
    useClock();
    const f = createManagedRunHarness([never], { timeout: 1000, stopWithinMs: 50 });
    const turn = f.execute();
    await vi.advanceTimersByTimeAsync(999);
    f.abort.signal.throwIfAborted();
    await vi.advanceTimersByTimeAsync(1 + 50);

    const result = await turn;
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('idle timeout after 1000ms');
    expect(f.settlements).toEqual([]);
  });

  it('keeps a run that reports activity, usage and reasoning alive past the bound', async () => {
    useClock();
    const f = createManagedRunHarness(
      [
        async (_input, host) => {
          await sleep(700);
          await host.emit({ kind: 'activity' });
          await sleep(700);
          await host.emit({ kind: 'thinking-delta', frameId: 'frame-1', text: 'hm' });
          await sleep(700);
          await host.emit({
            kind: 'usage',
            frameId: 'frame-1',
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          });
          await sleep(700);
        },
        { reply: 'done' },
      ],
      { timeout: 1000 },
    );
    const turn = f.execute();
    await vi.advanceTimersByTimeAsync(2800);

    await expect(turn).resolves.toMatchObject({ success: true });
  });

  it('stands the idle clock still while a frame is in the host hands, then starts it over', async () => {
    useClock();
    let approve!: () => void;
    const approved = new Promise<void>((resolve) => (approve = resolve));
    const f = createManagedRunHarness(
      [{ execute: managedToolFrame('frame-1', [['call-1', 1]]) }, never],
      { timeout: 1000, stopWithinMs: 10, onEffect: () => approved },
    );
    const turn = f.execute();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.abort.signal.aborted).toBe(false);
    expect(f.toolEffects).toEqual([]);

    approve();
    await vi.advanceTimersByTimeAsync(999);
    expect(f.toolEffects).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1 + 10);

    const result = await turn;
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('idle timeout after 1000ms');
  });

  it('ends a run that ignores the abort at its declared bound and closes the port', async () => {
    useClock();
    let port!: IManagedTurnHost;
    const f = createManagedRunHarness(
      [
        (_input, host) => {
          port = host;
          f.abort.abort();
          return never();
        },
      ],
      { stopWithinMs: 200 },
    );
    let ended = false;
    const turn = f.execute().then(
      () => (ended = true),
      (error: unknown) => ((ended = true), error),
    );
    await vi.advanceTimersByTimeAsync(199);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    // The caller cancelled, so the turn leaves as a throw of the host's failure, not as a cancel.
    await expect(turn).resolves.toMatchObject({ code: 'MANAGED_PROTOCOL_VIOLATION' });
    expect(f.settlements).toEqual([]);
    // The closed port refuses everything the abandoned run still sends, with the failure that closed it.
    const closed = { code: 'MANAGED_PROTOCOL_VIOLATION' };
    await expect(port.emit({ kind: 'activity' })).rejects.toMatchObject(closed);
    await expect(port.execute(managedToolFrame('late', [['late-call', 9]]))).rejects.toMatchObject(
      closed,
    );
    expect(f.toolEffects).toEqual([]);
  });

  it('lets a run that honours the abort settle inside its bound as a clean cancel', async () => {
    useClock();
    const f = createManagedRunHarness(
      [
        async () => {
          f.abort.abort();
          await sleep(100);
          return { kind: 'interrupted' } as const;
        },
      ],
      { stopWithinMs: 200, timeout: 1000 },
    );
    const turn = f.execute();
    await vi.advanceTimersByTimeAsync(100);

    await expect(turn).resolves.toMatchObject({ success: true, interrupted: true });
    expect(f.settlements).toHaveLength(1);
  });
});
