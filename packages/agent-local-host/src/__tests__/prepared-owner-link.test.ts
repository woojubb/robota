import { afterEach, expect, it, vi } from 'vitest';

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';

const transport = vi.hoisted(() => ({ openOwner: vi.fn() }));
vi.mock('@robota-sdk/agent-transport/link', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-transport/link')>()),
  openSelectedOwnerLink: transport.openOwner,
}));

import { openPreparedOwnerLink } from '../owner-link-client.js';

afterEach(() => {
  vi.useRealTimers();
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
