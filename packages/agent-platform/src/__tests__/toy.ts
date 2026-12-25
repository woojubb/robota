import { DomainError } from '../kernel/errors.js';
import type { ICapability, IConnectionKind } from '../domain/capability.js';
import {
  ExecutionError,
  defineBinding,
  type ICapabilityBinding,
  type ICapabilityExecutor,
  type IExecutionContext,
  type TExecutionOutcome,
} from '../application/ports.js';

/**
 * A capability that has nothing to do with agents, so the platform tests prove it is capability-agnostic.
 * It echoes text; a unit is one character.
 */
export const TEXT_ECHO = 'text.echo@1';

export const textEcho: ICapability<{ text: string }> = {
  id: TEXT_ECHO,
  unit: 'character',
  normalize(raw) {
    const text = (raw as { text?: unknown } | null)?.text;
    if (typeof text !== 'string' || text.length === 0 || text.length > 1000) {
      throw new DomainError('invalid_request', 'text: a string of 1 to 1000 characters');
    }
    return { text };
  },
  describe: () => ({ example: { text: 'hello' } }),
};

/** Where executors stop until the test opens it; `reached` resolves once the first one stands there. */
export function createGate() {
  let open = (): void => undefined;
  let reach = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (reach = resolve));
  return { open, reached, pass: () => (reach(), opened) };
}

interface IEchoOptions {
  /** Every run works until the gate opens or it is aborted; without one a run ends at once. */
  gate?: ReturnType<typeof createGate>;
  available?: boolean;
}

export class TextEchoExecutor implements ICapabilityExecutor<{ text: string }, { text: string }> {
  readonly capability = TEXT_ECHO;

  constructor(private readonly options: IEchoOptions = {}) {}

  isAvailable(): boolean {
    return this.options.available ?? true;
  }

  async execute({ text }: { text: string }, signal: AbortSignal) {
    if (this.options.gate) {
      const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve));
      await Promise.race([this.options.gate.pass(), aborted]);
    }
    if (signal.aborted) {
      throw new ExecutionError('cancelled', 'Stopped', {
        usage: { units: 1, detail: {}, status: 'reported' },
      });
    }
    if (text === 'fail')
      throw new ExecutionError('failed', 'Asked to fail', { reason: 'text.echo/asked' });
    return {
      result: { text },
      usage: {
        units: text.length,
        detail: { characters: text.length },
        status: 'reported' as const,
      },
    };
  }
}

export function textEchoBinding(options?: IEchoOptions): ICapabilityBinding {
  return defineBinding(textEcho, new TextEchoExecutor(options)) as ICapabilityBinding;
}

/**
 * A capability whose runs wait for their caller, also unrelated to agents: it adds a number to a running
 * total, but only after the caller confirms. The total is the run's saved state, so a run that names an
 * earlier one as `previousRunId` keeps counting from where it ended. A unit is one segment.
 */
export const CONFIRMED_ADD = 'confirmed.add@1';

export const confirmedAdd: ICapability<{ add: number }> = {
  id: CONFIRMED_ADD,
  unit: 'segment',
  normalize(raw) {
    const add = (raw as { add?: unknown } | null)?.add;
    if (!Number.isSafeInteger(add)) throw new DomainError('invalid_request', 'add: an integer');
    return { add: add as number };
  },
  describe: () => ({ example: { add: 1 } }),
  normalizeAnswer(raw, asked) {
    const ok = (raw as { ok?: unknown } | null)?.ok;
    if (typeof ok !== 'boolean') throw new DomainError('invalid_request', 'answer.ok: a boolean');
    return { ok, asked };
  },
};

export class ConfirmedAddExecutor implements ICapabilityExecutor<
  { add: number },
  { total: number }
> {
  readonly capability = CONFIRMED_ADD;

  isAvailable(): boolean {
    return true;
  }

  async execute(
    { add }: { add: number },
    _signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<{ total: number }>> {
    const total = (context.state as { total?: number } | undefined)?.total ?? 0;
    const segment = { units: 1, detail: {}, status: 'reported' as const };
    if (context.answer === undefined) {
      await context.report([{ type: 'asked', add }]);
      return { action: { confirm: add }, state: { total }, usage: segment };
    }
    const { ok } = context.answer as { ok: boolean };
    await context.report([{ type: 'answered', ok }]);
    const next = ok ? total + add : total;
    return { result: { total: next }, state: { total: next }, usage: segment };
  }
}

export function confirmedAddBinding(): ICapabilityBinding {
  return defineBinding(confirmedAdd, new ConfirmedAddExecutor()) as ICapabilityBinding;
}

/** A connection kind for tests: an `endpoint` URL and any secrets. */
export const demoConnectionKind: IConnectionKind = {
  kind: 'demo',
  describe: () => ({
    title: 'Demo service',
    description: 'A service the tests connect to.',
    fields: [{ key: 'endpoint', label: 'Endpoint', type: 'url', required: true }],
    secrets: { label: 'Headers', help: 'Sent with each request.', example: 'authorization' },
  }),
  normalize(config, secrets) {
    const endpoint = config.endpoint;
    if (typeof endpoint !== 'string' || !endpoint.startsWith('https://'))
      throw new DomainError('invalid_request', 'config.endpoint: an https URL');
    return { config: { endpoint }, ...(secrets ? { secrets } : {}) };
  },
};

/**
 * A capability that reads one of its project's connections on the executor and reports what it got,
 * secrets counted, never shown. A unit is one read.
 */
export const CONNECTION_READ = 'connection.read@1';

export const connectionRead: ICapability<{ name: string }> = {
  id: CONNECTION_READ,
  unit: 'read',
  normalize(raw, context) {
    const name = (raw as { name?: unknown } | null)?.name;
    if (typeof name !== 'string' || !context.connections.some((entry) => entry.name === name))
      throw new DomainError('invalid_request', 'name: a connection of this project');
    return { name };
  },
  describe: () => ({ example: { name: 'demo' } }),
};

export class ConnectionReadExecutor implements ICapabilityExecutor<
  { name: string },
  Record<string, unknown>
> {
  readonly capability = CONNECTION_READ;

  isAvailable(): boolean {
    return true;
  }

  async execute(
    { name }: { name: string },
    _signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<Record<string, unknown>>> {
    const connection = await context.connection(name);
    return {
      result: connection
        ? {
            kind: connection.kind,
            config: connection.config,
            authorization: connection.secrets.authorization === 'Bearer s3cret',
          }
        : { missing: true },
      usage: { units: 1, detail: {}, status: 'reported' },
    };
  }
}

export function connectionReadBinding(): ICapabilityBinding {
  return defineBinding(connectionRead, new ConnectionReadExecutor()) as ICapabilityBinding;
}
