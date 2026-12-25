import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';

const NEVER = new Promise<never>(() => undefined);
const link = vi.hoisted(() => ({
  custody: { unlocked: true, certified: true },
  onCustody: vi.fn(() => () => undefined),
  session: { onMessage: vi.fn(() => () => undefined), send: vi.fn() },
  control: vi.fn(),
  unlock: vi.fn(async () => 'verified'),
  lock: vi.fn(async () => undefined),
  revokeToCleanup: vi.fn(),
  close: vi.fn(),
  closed: undefined as unknown as Promise<void>,
}));
const list = vi.hoisted(() => vi.fn());
const prepared = vi.hoisted(() => ({ grantNeeded: false }));
const openedFence = vi.hoisted(() => vi.fn());

vi.mock('@robota-sdk/agent-local-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-local-host')>()),
  SecureWorkspaceRootFence: class {
    constructor(...args: unknown[]) {
      openedFence(...args);
    }
    proof() {
      return { tag: 'root', generation: 1, trustTag: 'untrusted' };
    }
    assertCurrent() {}
    close() {}
  },
  openPreparedOwnerLink: async () => ({ link, ...prepared }),
  openRegisteredOwnerLink: async () => link,
}));
vi.mock('../supervised-session-control.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../supervised-session-control.js')>()),
  listSupervisedSessions: list,
}));

import { openSecureAttach } from '../secure-attach-client.js';
import { secureOwnerControl } from '../secure-owner-control.js';
import { createInventoryRuntime } from './product-runtime.js';

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const GENERATION = 'Gq3vK8mP2xR9tY5wZ1aB4c';
const dispose = vi.fn();
const handover = { dispose } as unknown as IOwnerHandover;

/** The runtime answers every request but `silent`, whose arrival it reports. */
function silentOn(silent: string): Promise<void> {
  return new Promise((asked) => {
    link.control.mockImplementation(({ command }: { command: string }) => {
      if (command === silent) {
        asked();
        return NEVER;
      }
      return Promise.resolve(
        command === 'workspace-root-proof'
          ? { status: 'root-proof', tag: 'root', generation: 1, trustTag: 'untrusted' }
          : { status: 'attached', driverId: 'driver' },
      );
    });
  });
}

const attach = (deadline?: AbortSignal) =>
  openSecureAttach({
    root: process.cwd(),
    workspace: process.cwd(),
    brokerEndpoint: 'synthetic',
    brokerTimeoutMs: 60_000,
    id: 'runtime',
    generation: GENERATION,
    mode: 'observe',
    handover,
    deadline,
  });
const rename = (deadline?: AbortSignal) =>
  secureOwnerControl({
    productRuntime: createInventoryRuntime(),
    root: '/supervised',
    id: 'runtime',
    command: 'rename',
    fields: { name: 'Evening review' },
    openOwner: async () => handover,
    deadline,
  });

beforeEach(() => {
  vi.clearAllMocks();
  prepared.grantNeeded = false;
  const closed = deferred<void>();
  link.closed = closed.promise;
  link.close.mockImplementation(closed.resolve);
  list.mockResolvedValue([
    { id: 'runtime', liveness: 'alive', control: 'available', generation: GENERATION },
  ]);
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each([
  {
    step: 'attach',
    ask: attach,
    silent: 'attach',
    defaultMs: 10_000,
    expired: 'Secure attach timed out.',
  },
  {
    step: 'control request',
    ask: rename,
    silent: 'rename',
    defaultMs: 10_000,
    expired: 'Secure runtime control timed out.',
  },
])('a secure $step the runtime does not answer', ({ ask, silent, defaultMs, expired }) => {
  it('ends after its default when the caller sets no deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = silentOn(silent);
    const ended = vi.fn();
    const outcome = ask().catch((error: unknown) => {
      ended();
      return error;
    });
    await asked;
    await vi.advanceTimersByTimeAsync(defaultMs - 1);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toEqual(new Error(expired));
    expect(link.close).toHaveBeenCalled();
  });

  it('ends at the deadline of the caller and not before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deadline = new AbortController();
    const asked = silentOn(silent);
    const ended = vi.fn();
    const outcome = ask(deadline.signal).catch((error: unknown) => {
      ended();
      return error;
    });
    await asked;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(ended).not.toHaveBeenCalled();
    deadline.abort();
    expect(await outcome).toEqual(new Error(expired));
    expect(link.close).toHaveBeenCalled();
  });
});

it('lets the broker be silent on what its fence asks for as long as the caller says', async () => {
  void silentOn('owner-detach');
  await attach();
  expect(openedFence).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    'synthetic',
    false,
    undefined,
    { timeoutMs: 60_000 },
  );
});

it('gives a detach the runtime does not confirm until the deadline of the caller', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const deadline = new AbortController();
  const asked = silentOn('owner-detach');
  const connection = await attach(deadline.signal);
  const ended = vi.fn();
  const outcome = Promise.resolve(connection.detach()).then(ended, (error: unknown) => {
    ended();
    return error;
  });
  await asked;
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(ended).not.toHaveBeenCalled();
  deadline.abort();
  expect(await outcome).toEqual(
    new Error('Secure detach could not confirm the runtime disposition.'),
  );
  expect(link.close).toHaveBeenCalled();
});

it('gives a detach its own five seconds when the deadline of the caller passes meanwhile', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const deadline = new AbortController();
  const asked = silentOn('owner-detach');
  const connection = await attach(deadline.signal);
  const outcome = Promise.resolve(connection.detach()).catch((error: unknown) => error);
  await asked;
  deadline.abort();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(link.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(link.close).toHaveBeenCalled();
  expect(await outcome).toEqual(
    new Error('Secure detach could not confirm the runtime disposition.'),
  );
});

it('still has the runtime confirm the detach when the deadline of the caller ended the attach', async () => {
  prepared.grantNeeded = true;
  const deadline = new AbortController();
  const detach = deferred<{ status: string }>();
  const detachAsked = deferred<void>();
  const attachAsked = silentOn('attach');
  const answer = link.control.getMockImplementation()!;
  link.control.mockImplementation((request: { command: string }) => {
    if (request.command !== 'owner-detach') return answer(request);
    detachAsked.resolve();
    return detach.promise;
  });
  const outcome = attach(deadline.signal).catch((error: unknown) => error);
  await attachAsked;
  deadline.abort();
  await detachAsked.promise;
  // Whatever gave the detach up already has done so by the next turn of the loop.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(link.close).not.toHaveBeenCalled();
  detach.resolve({ status: 'detached' });
  expect(await outcome).toEqual(new Error('Secure attach timed out.'));
  expect(link.close).toHaveBeenCalled();
});

it('asks for the registration of the runtime under the deadline of the caller', async () => {
  const deadline = new AbortController().signal;
  link.control.mockResolvedValue({ status: 'renamed' });
  expect(await rename(deadline)).toEqual({ status: 'renamed' });
  expect(list).toHaveBeenCalledExactlyOnceWith('/supervised', undefined, {
    includeGeneration: true,
    deadline,
  });
  expect(dispose).toHaveBeenCalledOnce();
});
