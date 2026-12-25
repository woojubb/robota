import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';

const transport = vi.hoisted(() => ({ openOwner: vi.fn(), openSpawner: vi.fn() }));
const carrier = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@robota-sdk/agent-transport/link', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-transport/link')>()),
  openSelectedOwnerLink: transport.openOwner,
  openSelectedSpawnerLink: transport.openSpawner,
}));
vi.mock('../supervised-control-carrier.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../supervised-control-carrier.js')>()),
  openRegisteredControlStream: carrier.open,
}));

import {
  openPreparedOwnerLink,
  openRegisteredOwnerLink,
  openRegisteredSpawnerLink,
} from '../owner-link-client.js';

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('gives a runtime that does not say who is attached until the deadline of the caller', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const deadline = new AbortController();
  let asked!: () => void;
  const membershipAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const link = {
    control: vi.fn(() => {
      asked();
      return new Promise<never>(() => undefined);
    }),
    revokeToCleanup: vi.fn(),
    close: vi.fn(),
  };
  transport.openOwner.mockResolvedValueOnce(link);
  const ended = vi.fn();
  const outcome = openPreparedOwnerLink({
    root: '/supervised',
    id: 'runtime',
    generation: 'generation',
    handover: {} as IOwnerHandover,
    deadline: deadline.signal,
  }).catch((error: unknown) => {
    ended();
    return error;
  });
  await membershipAsked;
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(ended).not.toHaveBeenCalled();
  deadline.abort();
  expect(await outcome).toEqual(new Error('Secure owner barrier timed out.'));
  expect(link.control).toHaveBeenCalledExactlyOnceWith({
    command: 'custody-membership',
    fields: {},
  });
  expect(link.close).toHaveBeenCalledOnce();
  expect(transport.openOwner).toHaveBeenCalledOnce();
});

it('waits for the connection behind a link until the deadline of the caller', async () => {
  const registration = { root: '/supervised', id: 'runtime', generation: 'generation' };
  const deadline = new AbortController().signal;
  await openRegisteredOwnerLink({ ...registration, handover: {} as IOwnerHandover, deadline });
  await openRegisteredSpawnerLink({
    ...registration,
    spawnerKey: {} as never,
    instancePublicKey: new Uint8Array(),
    deadline,
  });
  for (const open of [transport.openOwner, transport.openSpawner]) {
    const cancelled = new AbortController().signal;
    (open.mock.calls[0]![0] as { openStream: (signal: AbortSignal) => unknown }).openStream(cancelled);
    expect(carrier.open).toHaveBeenLastCalledWith('/supervised', 'runtime', 'generation', cancelled, {
      deadline,
    });
  }
  expect(carrier.open).toHaveBeenCalledTimes(2);
});

// Checked by the type check: a caller that says `cleanup` is told that an opening has none, not ignored.
it('takes a deadline and no cleanup', () => {
  // One by one: of several functions at once only the options they all have would be seen.
  expectTypeOf(openPreparedOwnerLink).parameter(0).toHaveProperty('deadline');
  expectTypeOf(openPreparedOwnerLink).parameter(0).not.toHaveProperty('cleanup');
  expectTypeOf(openRegisteredOwnerLink).parameter(0).toHaveProperty('deadline');
  expectTypeOf(openRegisteredOwnerLink).parameter(0).not.toHaveProperty('cleanup');
  expectTypeOf(openRegisteredSpawnerLink).parameter(0).toHaveProperty('deadline');
  expectTypeOf(openRegisteredSpawnerLink).parameter(0).not.toHaveProperty('cleanup');
});
