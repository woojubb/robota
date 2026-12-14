/**
 * Scripted managed-run provider (test-only): the managed-run counterpart of
 * `createScriptedProvider`. It performs a declared script against the real host; `violation`
 * makes it break exactly one host obligation, which is how a conformance case proves it can fail.
 */

import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedContinuation,
  TManagedPreparation,
  TManagedToolBatch,
  TManagedTurnEvent,
  TManagedTurnOutcome,
} from '../interfaces/managed-provider.js';

export type TManagedViolation =
  | 'usage-after-submission'
  | 'changed-repeat-usage'
  | 'overlapping-frames'
  | 'reused-frame-identity'
  | 'rejection-after-frame'
  | 'reused-message-identity';

/**
 * One step of a native run, in order. A function step lets a test observe or time the run; a
 * result it returns ends the turn.
 */
export type TManagedStep =
  | { emit: TManagedTurnEvent }
  | { execute: TManagedToolBatch }
  | { end: TManagedTurnOutcome }
  /** The run throws this value. */
  | { fail: unknown }
  | { interrupt: { id: string; content: string } }
  | { reply: string | { id: string; content: string } }
  | ((
      input: IManagedTurnInput,
      host: IManagedTurnHost,
    ) => Promise<TManagedTurnOutcome | void> | TManagedTurnOutcome | void);

/** One scripted step that runs the native turn itself. */
export type TManagedRunStep = Extract<TManagedStep, (...args: never[]) => unknown>;

export interface IScriptedManagedProviderOptions {
  /** Defaults to `scripted-managed-provider`. */
  name?: string;
  version?: string;
  /** How a later turn continues: defaults to `fresh`. */
  continuation?: TManagedContinuation['mode'];
  /** The position a `restartable` provider proves for a committed binding; defaults to none. */
  position?: (committed: IManagedConnectionBinding) => IManagedRestartPosition | undefined;
  /** Defaults to false. */
  isolatesHelperRequests?: boolean;
  /** Defaults to 0. */
  stopWithinMs?: number;
  violation?: TManagedViolation;
  /**
   * Runs inside the preparation, before it answers. A returned preparation is the answer, so a test
   * can refuse the turn or hold the preparation open and cancel it.
   */
  preparing?: (
    input: IManagedTurnInput,
    signal: AbortSignal,
  ) => Promise<TManagedPreparation | void> | TManagedPreparation | void;
}

export interface IScriptedManagedProvider {
  provider: IManagedRunProvider;
  /** The input of every preparation, in order. */
  runs: IManagedTurnInput[];
  /** How many prepared turns went on to run. */
  started: () => number;
  /** The connection ids the host released, in order. */
  released: string[];
  /** The bindings whose position the host sealed, in order. */
  sealed: IManagedConnectionBinding[];
}

/** A complete assistant frame whose calls (`[callId, value?]`) go to one fixture tool. */
export function managedToolFrame(
  id: string,
  calls: ReadonlyArray<readonly [string, number?]>,
  toolName = 'act',
): TManagedToolBatch {
  return {
    id,
    role: 'assistant',
    content: '',
    timestamp: new Date('2026-01-01T00:00:01.000Z'),
    state: 'complete',
    toolCalls: calls.map(([callId, value]) => ({
      id: callId,
      type: 'function' as const,
      function: {
        name: toolName,
        arguments: value === undefined ? '{}' : JSON.stringify({ value }),
      },
    })) as TManagedToolBatch['toolCalls'],
  };
}

export function managedFinalReply(id = 'final-frame', content = 'done'): TManagedTurnOutcome {
  return { kind: 'completed', reply: { id, content } };
}

/** The input a Session gives a first turn: nothing committed and a fresh connection. */
export function managedTurnInput(overrides: Partial<IManagedTurnInput> = {}): IManagedTurnInput {
  const binding = { version: 1, sessionId: 'session', connectionId: 'connection' } as const;
  return {
    history: [],
    prompt: 'do the work',
    tools: [],
    model: 'managed-model',
    binding: { ...binding, revision: 0, actionFrontier: [], frameIds: [] },
    ...overrides,
  };
}

/** The host as seen by a provider that breaks one obligation; `settle` ends what it left open. */
function violatingHost(host: IManagedTurnHost, input: IManagedTurnInput, v: TManagedViolation) {
  const open: Array<Promise<unknown>> = [];
  const late: TManagedTurnEvent[] = [];
  const reported = new Set<string>();
  const flush = async () => {
    for (const event of late.splice(0)) await host.emit(event);
  };
  const earlier = input.history.find((message) => message.role === 'assistant');
  const wrapped: IManagedTurnHost = {
    ...host,
    emit: async (event) => {
      if (v === 'usage-after-submission') return void late.push(event);
      const repeated = event.kind === 'usage' && reported.has(event.frameId);
      if (event.kind !== 'activity') reported.add(event.frameId);
      if (v !== 'changed-repeat-usage' || !repeated || event.kind !== 'usage')
        return host.emit(event);
      const cacheReadTokens = (event.usage.cacheReadTokens ?? 0) + 1;
      return host.emit({ ...event, usage: { ...event.usage, cacheReadTokens } });
    },
    execute: async (batch) => {
      const submitted = host.execute(
        v === 'reused-frame-identity' && earlier ? { ...batch, id: earlier.id } : batch,
      );
      if (v === 'overlapping-frames') return (void open.push(submitted), []);
      const receipts = await submitted;
      await flush();
      return receipts;
    },
  };
  const settle = async () => {
    for (const outcome of await Promise.allSettled(open))
      if (outcome.status === 'rejected') throw outcome.reason;
    await flush();
  };
  return { host: wrapped, settle };
}

export function createScriptedManagedProvider(
  script: readonly TManagedStep[] = [],
  options: IScriptedManagedProviderOptions = {},
): IScriptedManagedProvider {
  const {
    name = 'scripted-managed-provider',
    version = 'test',
    continuation: mode = 'fresh',
    position = () => undefined,
    isolatesHelperRequests = false,
    stopWithinMs = 0,
    violation,
    preparing,
  } = options;
  const runs: IManagedTurnInput[] = [];
  const released: string[] = [];
  const sealed: IManagedConnectionBinding[] = [];
  const release = (connectionId: string) => void released.push(connectionId);
  const continuation: TManagedContinuation =
    mode === 'fresh'
      ? { mode }
      : mode === 'live'
        ? { mode, release }
        : { mode, release, position, sealed: (committed) => void sealed.push(committed) };
  let started = 0;
  const performs = async (
    input: IManagedTurnInput,
    realHost: IManagedTurnHost,
  ): Promise<TManagedTurnOutcome> => {
    const { host, settle } = violation
      ? violatingHost(realHost, input, violation)
      : { host: realHost, settle: async () => {} };
    for (const step of script) {
      if (typeof step === 'function') {
        const result = await step(input, host);
        if (result) return result;
      } else if ('emit' in step) await host.emit(step.emit);
      else if ('execute' in step) await host.execute(step.execute);
      else if ('fail' in step) throw step.fail;
      else if ('end' in step) {
        // The violation: the rejection comes after a frame was already submitted.
        if (violation === 'rejection-after-frame' && step.end.kind === 'rejected')
          await host.execute(managedToolFrame('violation-frame', [['violation-call', 0]]));
        return step.end;
      } else if ('interrupt' in step) {
        const committed = input.history.at(-1);
        const reuse = violation === 'reused-message-identity' && committed;
        return {
          kind: 'interrupted',
          partial: { ...step.interrupt, ...(reuse && { id: committed.id }) },
        };
      } else {
        await settle();
        const { id, content } =
          typeof step.reply === 'string' ? { id: undefined, content: step.reply } : step.reply;
        return managedFinalReply(id, content);
      }
    }
    await settle();
    return managedFinalReply();
  };
  const provider: IManagedRunProvider = {
    kind: 'managed-run',
    name,
    version,
    continuation,
    isolatesHelperRequests,
    stopWithinMs,
    async prepare(input, signal) {
      runs.push(input);
      const answer = await preparing?.(input, signal);
      if (answer) return answer;
      return {
        kind: 'ready',
        turn: {
          run: (host) => {
            started += 1;
            return performs(input, host);
          },
        },
      };
    },
    close: async () => {},
  };
  return { provider, runs, started: () => started, released, sealed };
}
