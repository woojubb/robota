import { PassThrough } from 'node:stream';

import { createRuntimeIdentity, openOwnerHandover, startSpawnerExchange } from '@robota-sdk/agent-keyring';
import { DEFAULT_OPEN_TIMEOUT_MS, OwnerLinkClosedError } from '@robota-sdk/agent-transport/link';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { openRegisteredOwnerLink, openRegisteredSpawnerLink } from '../owner-link-client.js';
import { SupervisedControlTimeoutError } from '../supervised-control-timeout.js';
import { FIXTURE_PASSPHRASE, fixtureKeyring } from '../testing.js';

const connect = vi.hoisted(() => vi.fn());
vi.mock('../supervised-control-carrier.js', async (original) => ({
  ...(await original<typeof import('../supervised-control-carrier.js')>()),
  openRegisteredControlStream: connect,
}));

afterEach(() => {
  vi.useRealTimers();
  connect.mockReset();
});

describe.each(['owner', 'spawner'] as const)('opening a registered %s link', (standing) => {
  async function silentRuntime(deadline?: AbortSignal) {
    const cancel = new AbortController();
    const registration = { root: '/supervised', id: 'runtime', generation: 'generation', signal: cancel.signal, deadline };
    const { keyring } = await fixtureKeyring();
    const handover = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    onTestFinished(() => handover.dispose());
    const exchange = startSpawnerExchange();
    const pair = exchange.complete(createRuntimeIdentity().answerSpawnerExchange(exchange.message));
    onTestFinished(() => pair.spawnerKey.wipe());
    const stream = new PassThrough();
    onTestFinished(() => { stream.destroy(); });
    const asked = new Promise<void>((resolve) => {
      stream.write = () => { resolve(); return true; };
    });
    connect.mockResolvedValueOnce(stream);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const attempt = standing === 'owner'
      ? openRegisteredOwnerLink({ ...registration, handover })
      : openRegisteredSpawnerLink({ ...registration, ...pair });
    const outcome = attempt.then(() => 'opened', (error: unknown) => error);
    await asked;
    return { cancel, stream, outcome };
  }

  it('ends the handshake at the deadline even after the default has passed', async () => {
    const deadline = new AbortController();
    const { stream, outcome } = await silentRuntime(deadline.signal);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(stream.destroyed).toBe(false);
    deadline.abort();
    expect(await outcome).toBeInstanceOf(SupervisedControlTimeoutError);
    expect(stream.destroyed).toBe(true);
  });

  it('can still be cancelled before the deadline', async () => {
    const { cancel, stream, outcome } = await silentRuntime(new AbortController().signal);
    cancel.abort();
    expect(await outcome).toEqual(new Error('The owner link was cancelled.'));
    expect(stream.destroyed).toBe(true);
  });

  it('keeps the transport limit when given no deadline', async () => {
    const { stream, outcome } = await silentRuntime();
    await vi.advanceTimersByTimeAsync(DEFAULT_OPEN_TIMEOUT_MS - 1);
    expect(stream.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(OwnerLinkClosedError);
    expect(stream.destroyed).toBe(true);
  });
});
