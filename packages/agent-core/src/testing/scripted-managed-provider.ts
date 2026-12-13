/**
 * Scripted managed-run provider (test-only): the managed-run counterpart of
 * `createScriptedProvider`. It performs a declared script against the real host; `violation`
 * makes it break exactly one host obligation, which is how a conformance case proves it can fail.
 */

import { ManagedTurnInterruptedError } from '../interfaces/managed-provider.js';
import type {
  IManagedRunProvider,
  IManagedTurnFailure,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedToolBatch,
  TManagedTurnEvent,
  TManagedTurnResult,
} from '../interfaces/managed-provider.js';

export type TManagedViolation =
  | 'usage-after-submission'
  | 'changed-repeat-usage'
  | 'overlapping-frames'
  | 'reused-frame-identity'
  | 'unattested-rejection'
  | 'reused-message-identity';

/**
 * One step of a native run, in order. A function step lets a test observe or time the run; a
 * result it returns ends the turn.
 */
export type TManagedStep =
  | { emit: TManagedTurnEvent }
  | { execute: TManagedToolBatch }
  | { fail: IManagedTurnFailure }
  | { interrupt: { id: string; content: string } }
  | { reply: string | { id: string; content: string } }
  | ((
      input: IManagedTurnInput,
      host: IManagedTurnHost,
    ) => Promise<TManagedTurnResult | void> | TManagedTurnResult | void);

export interface IScriptedManagedProviderOptions extends Partial<
  Pick<
    IManagedRunProvider,
    | 'continuation'
    | 'restartFromCheckpoint'
    | 'captureRestartPosition'
    | 'isolatesHelperRequests'
    | 'version'
  >
> {
  /** Defaults to `scripted-managed-provider`. */
  name?: string;
  violation?: TManagedViolation;
}

export interface IScriptedManagedProvider {
  provider: IManagedRunProvider;
  /** The input of every run, in order. */
  runs: IManagedTurnInput[];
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

export function managedFinalReply(id = 'final-frame', content = 'done'): TManagedTurnResult {
  return { id, role: 'assistant', content, timestamp: new Date(), state: 'complete' };
}

/** The input a Session gives a first turn: nothing committed and a fresh connection. */
export function managedTurnInput(overrides: Partial<IManagedTurnInput> = {}): IManagedTurnInput {
  const binding = { version: 1, sessionId: 'session', connectionId: 'connection' } as const;
  return {
    messages: [],
    tools: [],
    model: 'managed-model',
    options: {},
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
  const earlier = input.messages.find((message) => message.role === 'assistant');
  const wrapped: IManagedTurnHost = {
    ...host,
    emit: async (event) => {
      if (v === 'usage-after-submission') return void late.push(event);
      const repeated = event.kind === 'usage' && reported.has(event.frameId);
      reported.add(event.frameId);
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
    ...(host.settleFailure && {
      settleFailure: (failure) =>
        host.settleFailure!(
          v === 'unattested-rejection' ? { ...failure, status: 401 as never } : failure,
        ),
    }),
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
  const { name = 'scripted-managed-provider', violation, ...declared } = options;
  const runs: IManagedTurnInput[] = [];
  const provider: IManagedRunProvider = {
    kind: 'managed-run',
    name,
    version: 'test',
    validateConfig: () => true,
    // A capability the caller left undefined stays absent, as it is on a provider that lacks it.
    ...Object.fromEntries(Object.entries(declared).filter(([, value]) => value !== undefined)),
    async run(input, realHost) {
      runs.push(input);
      const { host, settle } = violation
        ? violatingHost(realHost, input, violation)
        : { host: realHost, settle: async () => {} };
      for (const step of script) {
        if (typeof step === 'function') {
          const result = await step(input, host);
          if (result) return result;
        } else if ('emit' in step) await host.emit(step.emit);
        else if ('execute' in step) await host.execute(step.execute);
        else if ('fail' in step) {
          if (!host.settleFailure) throw new Error('The host offers no terminal failure');
          throw host.settleFailure(step.fail);
        } else if ('interrupt' in step) {
          const committed = input.messages.at(-1);
          const reuse = violation === 'reused-message-identity' && committed;
          throw new ManagedTurnInterruptedError(name, {
            ...step.interrupt,
            ...(reuse && { id: committed.id }),
          });
        } else {
          await settle();
          const { id, content } =
            typeof step.reply === 'string' ? { id: undefined, content: step.reply } : step.reply;
          return managedFinalReply(id, content);
        }
      }
      await settle();
      return managedFinalReply();
    },
  };
  return { provider, runs };
}
