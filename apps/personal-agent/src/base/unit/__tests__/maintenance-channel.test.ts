/**
 * What a unit's maintenance channel does with a request, over a real loopback socket with real Ed25519
 * keys. The controller behind it is a fake that records what it was asked, so a refused request is shown
 * to have reached nothing. Deadlines run on a clock the test advances.
 */
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { startMaintenanceChannel } from '../maintenance-channel.js';
import { createMaintenanceController } from '../maintenance-control.js';
import {
  answered,
  ask,
  ended,
  GENERATION,
  hostKey,
  open,
} from '../../../testing/maintenance-kit.js';
import { manualTimers, testUnit } from '../../../testing/unit-kit.js';

import type { IMaintenanceChannel } from '../maintenance-channel.js';
import type { IMaintenanceController, TStopOutcome } from '../maintenance-control.js';
import type { TClearOutcome } from '../processes.js';
import type { TProtection } from '../maintenance-settings.js';
import type { IManualTimers } from '../../../testing/unit-kit.js';

const OPERATION = '0b9d6f3e-5a21-4c87-8e14-7d3a9c2b6f01';
const NOW = 1_800_000_000_000;

interface IAnswers {
  quiesce: 'idle' | 'busy' | 'conflict';
  resume: 'released' | 'conflict';
  stop: TStopOutcome;
}

function fakeController(answers: Partial<IAnswers> = {}) {
  const calls: string[] = [];
  const decided: IAnswers = {
    quiesce: 'idle',
    resume: 'released',
    stop: { status: 'stopping' },
    ...answers,
  };
  const controller: IMaintenanceController = {
    quiesce: async (operationId, leaseMs) => {
      calls.push(`quiesce ${operationId} ${leaseMs}`);
      return decided.quiesce;
    },
    resume: (operationId) => {
      calls.push(`resume ${operationId}`);
      return decided.resume;
    },
    stop: async (operationId) => {
      calls.push(`stop ${operationId}`);
      return decided.stop;
    },
  };
  return { controller, calls, decided };
}

interface IWatchedTimers extends IManualTimers {
  /** Resolves once exactly this many timers are set: the unit holds one for each request it waits for. */
  holding(count: number): Promise<void>;
}

function watchedTimers(): IWatchedTimers {
  const manual = manualTimers();
  const waiting: { readonly count: number; readonly resolve: () => void }[] = [];
  const settle = (): void => {
    for (const wait of waiting.splice(0)) {
      if (wait.count === manual.scheduled) wait.resolve();
      else waiting.push(wait);
    }
  };
  return {
    set(run, ms) {
      const handle = manual.set(run, ms);
      settle();
      return handle;
    },
    clear(handle) {
      manual.clear(handle);
      settle();
    },
    advance(ms) {
      manual.advance(ms);
      settle();
    },
    get scheduled() {
      return manual.scheduled;
    },
    holding(count) {
      return new Promise((resolve) => {
        waiting.push({ count, resolve });
        settle();
      });
    },
  };
}

const channels: IMaintenanceChannel[] = [];
const sockets: { destroy(): unknown }[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(channels.splice(0).map((channel) => channel.close()));
});

async function setup(
  options: {
    protection?: () => TProtection;
    answers?: Partial<IAnswers>;
    wire?: boolean;
    /** Serves this controller instead of the recording fake. */
    controller?: IMaintenanceController;
    nonceLimit?: number;
  } = {},
) {
  let clock = NOW;
  const key = hostKey(() => clock);
  const timers = watchedTimers();
  const exit = vi.fn<(code: number) => void>();
  const logs: string[] = [];
  const channel = await startMaintenanceChannel({
    publicKey: key.publicKey,
    generation: GENERATION,
    port: 0,
    protection: options.protection ?? (() => ({ protected: true })),
    exit,
    now: () => clock,
    timers,
    log: (line) => logs.push(line),
    ...(options.nonceLimit !== undefined && { nonceLimit: options.nonceLimit }),
  });
  channels.push(channel);
  const fake = fakeController(options.answers);
  if (options.wire !== false) channel.wire(options.controller ?? fake.controller);
  return {
    channel,
    key,
    timers,
    exit,
    logs,
    ...fake,
    send: (body: string | Buffer) => ask(channel.port, body),
    /** One exchange on a connection of its own, which reaches no controller and changes nothing. */
    roundTrip: async (): Promise<void> => {
      expect((await ask(channel.port, '')).status).toBe('denied');
    },
    setClock: (value: number) => {
      clock = value;
    },
  };
}

describe('every action and every answer', () => {
  const quiesce = (status: 'idle' | 'busy' | 'conflict') => ({
    action: 'quiesce' as const,
    answers: { quiesce: status },
    status,
  });
  it.each([quiesce('idle'), quiesce('busy'), quiesce('conflict')])(
    'answers a signed quiesce with $status and hands the controller its operation and lease',
    async ({ answers, status }) => {
      const unit = await setup({ answers });
      const result = await unit.send(
        unit.key.request({ action: 'quiesce', operationId: OPERATION, leaseMs: 45_000 }),
      );
      expect(result.status).toBe(status);
      expect(result.text).toBe(JSON.stringify({ status }));
      expect(unit.calls).toEqual([`quiesce ${OPERATION} 45000`]);
    },
  );

  it.each(['released', 'conflict'] as const)('answers a signed resume with %s', async (status) => {
    const unit = await setup({ answers: { resume: status } });
    const result = await unit.send(unit.key.request({ action: 'resume', operationId: OPERATION }));
    expect(result.status).toBe(status);
    expect(unit.calls).toEqual([`resume ${OPERATION}`]);
  });

  it.each([
    ['busy', { status: 'busy' }],
    ['conflict', { status: 'conflict', failure: { step: 'lease', message: 'no lease' } }],
  ] as const)('answers a signed stop with %s and does not exit', async (status, outcome) => {
    const unit = await setup({ answers: { stop: outcome as TStopOutcome } });
    const result = await unit.send(unit.key.request({ action: 'stop', operationId: OPERATION }));
    expect(result.status).toBe(status);
    expect(unit.calls).toEqual([`stop ${OPERATION}`]);
    unit.timers.advance(60_000);
    expect(unit.exit).not.toHaveBeenCalled();
  });

  it('keeps the reason of a refused stop in the unit log and out of the answer', async () => {
    const unit = await setup({
      answers: {
        stop: { status: 'conflict', failure: { step: 'lease', message: 'no lease' } },
      },
    });
    const result = await unit.send(unit.key.request({ action: 'stop' }));
    expect(result.text).not.toContain('no lease');
    expect(unit.logs.join('\n')).toContain('"lease": no lease');
  });

  it('accepts a request that expires right now and one that expires at the far edge of the window', async () => {
    const unit = await setup();
    expect((await unit.send(unit.key.request({ action: 'resume', expiresAt: NOW }))).status).toBe(
      'released',
    );
    expect(
      (await unit.send(unit.key.request({ action: 'resume', expiresAt: NOW + 300_000 }))).status,
    ).toBe('released');
  });

  it('drops the connection with no answer when the controller itself fails', async () => {
    const unit = await setup();
    unit.channel.wire({
      quiesce: async () => {
        throw new Error('broken');
      },
      resume: () => 'released',
      stop: async () => ({ status: 'stopping' }),
    });
    const result = await unit.send(unit.key.request({ action: 'quiesce' }));
    expect(result).toEqual({ text: '', status: undefined });
    expect(unit.logs.join('\n')).toContain('broken');
  });
});

describe('a request the unit refuses', () => {
  async function refused(unit: Awaited<ReturnType<typeof setup>>, body: string | Buffer) {
    const result = await unit.send(body);
    expect(result.text).toBe('{"status":"denied"}');
    expect(unit.calls).toEqual([]);
  }

  it.each([
    ['text that is not JSON', 'not json'],
    ['a JSON array', '[]'],
    ['an empty body', ''],
    ['a number', '7'],
  ])('answers denied to %s', async (_name, body) => {
    await refused(await setup(), body);
  });

  it('answers denied to a body that is not valid UTF-8', async () => {
    await refused(await setup(), Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  });

  it.each([
    ['a field left out', { accountId: undefined }],
    ['a field added', { extra: 'x' }],
    ['another version', { version: 2 }],
    ['an unknown action', { action: 'restart' }],
    ['an account id that is not a string', { accountId: 7 }],
    ['an empty account id', { accountId: '' }],
    ['a generation that is not a UUID', { generation: 'abc' }],
    ['an operation id with capitals', { operationId: OPERATION.toUpperCase() }],
    ['a nonce that is not a UUID', { nonce: 'n' }],
    ['an expiry that is a string', { expiresAt: String(NOW + 1000) }],
    ['an expiry that is not whole', { expiresAt: NOW + 0.5 }],
    ['a lease that is too short', { leaseMs: 999 }],
    ['a lease that is too long', { leaseMs: 300_001 }],
    ['a lease that is not whole', { leaseMs: 5000.5 }],
    ['a signature of the wrong length', { signature: 'abc' }],
    ['a signature that is not base64url', { signature: `${'+'.repeat(86)}` }],
  ])('answers denied to a signed quiesce with %s', async (_name, change) => {
    const unit = await setup();
    await refused(unit, unit.key.request({ action: 'quiesce' }, { tamper: change }));
  });

  it('answers denied to a lease on anything but a quiesce', async () => {
    const unit = await setup();
    await refused(unit, unit.key.request({ action: 'resume' }, { tamper: { leaseMs: 5000 } }));
    await refused(unit, unit.key.request({ action: 'stop' }, { tamper: { leaseMs: 5000 } }));
  });

  it('answers denied to a signature by another key, over another domain, or over changed fields', async () => {
    const unit = await setup();
    const other = hostKey(() => NOW);
    await refused(unit, other.request({ action: 'quiesce' }));
    await refused(unit, unit.key.request({ action: 'quiesce' }, { domain: '' }));
    await refused(
      unit,
      unit.key.request({ action: 'quiesce' }, { domain: 'robota.something.else.v1\n' }),
    );
    // A signed quiesce re-labelled as a stop: the lease is fixed to zero so only the signature is wrong.
    await refused(
      unit,
      unit.key.request({ action: 'quiesce' }, { tamper: { action: 'stop', leaseMs: 0 } }),
    );
    await refused(unit, unit.key.request({ action: 'resume' }, { tamper: { accountId: 'other' } }));
    await refused(
      unit,
      unit.key.request({ action: 'resume' }, { tamper: { operationId: OPERATION } }),
    );
  });

  it('answers denied to a request made for another start of the unit', async () => {
    const unit = await setup();
    await refused(
      unit,
      unit.key.request({ action: 'quiesce', generation: '8a4f2c10-9b3d-4e65-8f17-2c6e5d1a0b39' }),
    );
  });

  it('does not check the account id, which the unit does not know', async () => {
    const unit = await setup();
    expect(
      (await unit.send(unit.key.request({ action: 'resume', accountId: 'another-account' })))
        .status,
    ).toBe('released');
  });

  it('answers denied to a request that has expired or expires too far ahead', async () => {
    const unit = await setup();
    await refused(unit, unit.key.request({ action: 'quiesce', expiresAt: NOW - 1 }));
    await refused(unit, unit.key.request({ action: 'quiesce', expiresAt: NOW + 300_001 }));
    // The unit's own clock decides, not the one the request was made on.
    const late = unit.key.request({ action: 'resume', expiresAt: NOW + 10_000 });
    unit.setClock(NOW + 10_001);
    await refused(unit, late);
  });

  it('answers denied to a request it has seen, and acts on the first once', async () => {
    const unit = await setup();
    const body = unit.key.request({ action: 'quiesce', operationId: OPERATION });
    expect((await unit.send(body)).status).toBe('idle');
    expect((await unit.send(body)).text).toBe('{"status":"denied"}');
    expect(unit.calls).toEqual([`quiesce ${OPERATION} 60000`]);
  });

  it('remembers a nonce until its request could no longer be accepted, within a bound', async () => {
    const unit = await setup({ nonceLimit: 3 });
    const resume = async (expiresAt: number) =>
      (await unit.send(unit.key.request({ action: 'resume', expiresAt }))).status;
    for (let kept = 0; kept < 3; kept += 1) expect(await resume(NOW + 1_000)).toBe('released');
    // The cache is full of requests that could still be accepted: it refuses rather than forget one.
    expect(await resume(NOW + 60_000)).toBe('denied');
    unit.setClock(NOW + 1_000);
    expect(await resume(NOW + 60_000)).toBe('denied');
    // Once they have expired nothing can replay them, and the room is back.
    unit.setClock(NOW + 1_001);
    expect(await resume(NOW + 60_000)).toBe('released');
  });

  it('answers denied to a body over 4096 bytes, even when it is a signed request padded out', async () => {
    const unit = await setup();
    await refused(unit, `${unit.key.request({ action: 'quiesce' })}${' '.repeat(4_096)}`);
    await refused(unit, Buffer.alloc(100_000, 0x61));
  });

  it('accepts a body of exactly 4096 bytes', async () => {
    const unit = await setup();
    const body = unit.key.request({ action: 'resume' });
    const padded = `${body}${' '.repeat(4_096 - Buffer.byteLength(body))}`;
    expect(Buffer.byteLength(padded)).toBe(4_096);
    expect((await unit.send(padded)).status).toBe('released');
  });
});

describe('connections', () => {
  it('drops a connection that has not finished its request in 5 seconds, and keeps one that finishes in time', async () => {
    const unit = await setup();
    const slow = await open(unit.channel.port);
    sockets.push(slow);
    const closed = ended(slow);
    slow.write(unit.key.request({ action: 'quiesce' }).slice(0, 40));
    await unit.timers.holding(1);
    unit.timers.advance(4_999);
    expect(unit.timers.scheduled).toBe(1);
    unit.timers.advance(1);
    await closed;
    expect(unit.calls).toEqual([]);

    const prompt = await open(unit.channel.port);
    sockets.push(prompt);
    const answer = answered(prompt);
    await unit.timers.holding(1);
    unit.timers.advance(4_999);
    prompt.end(unit.key.request({ action: 'quiesce' }));
    expect(await answer).toBe('idle');
  });

  it('takes at most 32 connections at once and drops the rest, then serves again when room is back', async () => {
    const unit = await setup();
    const held = await Promise.all(Array.from({ length: 32 }, () => open(unit.channel.port)));
    sockets.push(...held);
    await unit.timers.holding(32);

    const extra = await open(unit.channel.port);
    sockets.push(extra);
    const dropped = await new Promise<string>((resolve) => {
      let text = '';
      extra.setEncoding('utf8');
      extra.on('data', (chunk: string) => (text += chunk));
      void ended(extra).then(() => resolve(text));
      extra.end(unit.key.request({ action: 'quiesce' }));
    });
    expect(dropped).toBe('');
    expect(unit.calls).toEqual([]);

    // A reset ends the connection on the unit's side at once, so its timer goes as the room comes back;
    // a client that only hung up would still be answered first.
    held[0]?.resetAndDestroy();
    await unit.timers.holding(31);
    expect((await unit.send(unit.key.request({ action: 'quiesce' }))).status).toBe('idle');
  });

  it('listens on the IPv4 loopback address and on no other, so a wildcard bind cannot be what answers', async ({
    skip,
  }) => {
    const outward = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry !== undefined && !entry.internal && entry.family === 'IPv4');
    if (outward === undefined) return skip('this machine has no IPv4 address but the loopback one');
    const unit = await setup();
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      const socket = connect({ host: outward.address, port: unit.channel.port });
      sockets.push(socket);
      socket.once('connect', () => resolve(new Error('reachable')));
      socket.once('error', resolve);
    });
    expect(error.code).toBe('ECONNREFUSED');
  });
});

describe('a unit that is not protected, or not wired yet', () => {
  it('answers unsupported to every request, valid or not, logs why, and reaches the controller never', async () => {
    const unit = await setup({
      protection: () => ({ protected: false, reason: '/proc/self/environ is owned by user 1000' }),
    });
    for (const action of ['quiesce', 'resume', 'stop'] as const) {
      expect((await unit.send(unit.key.request({ action }))).status).toBe('unsupported');
    }
    expect((await unit.send('not json')).status).toBe('unsupported');
    expect((await unit.send(hostKey(() => NOW).request({ action: 'stop' }))).status).toBe(
      'unsupported',
    );
    expect(unit.calls).toEqual([]);
    expect(unit.logs).toHaveLength(1);
    expect(unit.logs[0]).toContain('/proc/self/environ is owned by user 1000');
    expect(unit.logs[0]).toContain('unsupported');
  });

  it('is still bound, so no other process of the user can take the port', async () => {
    const unit = await setup({ protection: () => ({ protected: false, reason: 'no' }) });
    const squatter = createServer();
    await expect(
      new Promise((resolve, reject) => {
        squatter.once('error', reject);
        squatter.listen({ host: '127.0.0.1', port: unit.channel.port }, () => resolve('bound'));
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    squatter.close();
  });

  it('asks whether it is protected once, as it is bound', async () => {
    const protection = vi.fn<() => TProtection>(() => ({ protected: true }));
    const unit = await setup({ protection });
    await unit.send(unit.key.request({ action: 'resume' }));
    await unit.send(unit.key.request({ action: 'resume' }));
    expect(protection).toHaveBeenCalledTimes(1);
  });

  it('answers busy to a verified request until a controller is wired, then serves it', async () => {
    const unit = await setup({ wire: false });
    for (const action of ['quiesce', 'resume', 'stop'] as const) {
      expect((await unit.send(unit.key.request({ action }))).status).toBe('busy');
    }
    // A request that fails a check is refused before any of that.
    expect((await unit.send('not json')).status).toBe('denied');
    unit.channel.wire(unit.controller);
    expect((await unit.send(unit.key.request({ action: 'quiesce' }))).status).toBe('idle');
  });
});

/**
 * The unit notices a client that hung up by writing to the connection on a timer. The test moves that
 * timer one write at a time, and an exchange on another connection between two writes gives the first
 * one's failure the time to come back. An exit at the 2 second bound would not show that it was noticed.
 */
async function untilExit(unit: Awaited<ReturnType<typeof setup>>): Promise<void> {
  for (let passed = 25; unit.exit.mock.calls.length === 0; passed += 25) {
    if (passed >= 2_000) throw new Error('The unit did not notice that the client hung up');
    unit.timers.advance(25);
    await unit.roundTrip();
  }
}

/** A client that sends a stop, takes the answer, and then does what the test says with the connection. */
async function stopAndKeepOpen(unit: Awaited<ReturnType<typeof setup>>, status = 'stopping') {
  const client = await open(unit.channel.port);
  sockets.push(client);
  let text = '';
  client.on('data', (chunk: string) => (text += chunk));
  const answer = answered(client);
  client.end(unit.key.request({ action: 'stop', operationId: OPERATION }));
  expect(await answer).toBe(status);
  return { client, text: () => text };
}

/** A stop whose client is gone before the controller has decided it; resolves with what decides it. */
async function stopLeftBehind(
  unit: Awaited<ReturnType<typeof setup>>,
): Promise<(outcome: TStopOutcome) => void> {
  const client = await open(unit.channel.port);
  sockets.push(client);
  const finish = await new Promise<(outcome: TStopOutcome) => void>((begun, reject) => {
    unit.channel.wire({
      quiesce: async () => 'idle',
      resume: () => 'released',
      stop: () => new Promise((resolve) => begun(resolve)),
    });
    client.once('close', () => reject(new Error('The unit hung up without beginning the stop')));
    client.end(unit.key.request({ action: 'stop' }));
  });
  const gone = once(client, 'close');
  client.resetAndDestroy();
  await gone;
  return finish;
}

describe('after a stop is answered', () => {
  it('delivers the answer first and exits with 0 only when the 2 second bound is reached', async () => {
    const unit = await setup();
    const { text } = await stopAndKeepOpen(unit);
    expect(JSON.parse(text())).toEqual({ status: 'stopping' });
    expect(unit.exit).not.toHaveBeenCalled();
    unit.timers.advance(1_999);
    expect(unit.exit).not.toHaveBeenCalled();
    unit.timers.advance(1);
    expect(unit.exit).toHaveBeenCalledTimes(1);
    // The exit drops the held connection, and its close, seen by now, does not end the unit again.
    await unit.roundTrip();
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('exits as soon as the client has hung up, without waiting for the bound', async () => {
    const unit = await setup();
    const { client } = await stopAndKeepOpen(unit);
    client.destroy();
    await untilExit(unit);
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('exits as soon as the client resets the connection', async () => {
    const unit = await setup();
    const { client } = await stopAndKeepOpen(unit);
    client.resetAndDestroy();
    await untilExit(unit);
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('exits even when the client is already gone before the stop finishes', async () => {
    const unit = await setup();
    const finish = await stopLeftBehind(unit);
    finish({ status: 'stopping' });
    await untilExit(unit);
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('exits once, however many connections took a stopping answer', async () => {
    const unit = await setup();
    const first = await stopAndKeepOpen(unit);
    const second = await stopAndKeepOpen(unit);
    first.client.resetAndDestroy();
    second.client.resetAndDestroy();
    await untilExit(unit);
    unit.timers.advance(10_000);
    // Both connections have closed on the unit's side by the time it has served another one.
    await unit.roundTrip();
    expect(unit.exit).toHaveBeenCalledTimes(1);
  });

  it('does not exit for a stop that was not answered stopping', async () => {
    const unit = await setup({ answers: { stop: { status: 'busy' } } });
    await unit.send(unit.key.request({ action: 'stop' }));
    unit.timers.advance(10_000);
    expect(unit.exit).not.toHaveBeenCalled();
  });
});

describe('a stop that fails once the listeners are closed', () => {
  const failed: TStopOutcome = {
    status: 'failed',
    failure: { step: 'checkpoint', message: 'disk full' },
  };

  it('answers failed, logs the step, and ends the unit with status 1 once the client has hung up', async () => {
    const unit = await setup({ answers: { stop: failed } });
    const { client, text } = await stopAndKeepOpen(unit, 'failed');
    expect(JSON.parse(text())).toEqual({ status: 'failed', step: 'checkpoint' });
    expect(text()).not.toContain('disk full');
    expect(unit.logs.join('\n')).toMatch(/"checkpoint": disk full.*ends/u);
    expect(unit.exit).not.toHaveBeenCalled();
    client.destroy();
    await untilExit(unit);
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('ends the unit with status 1 at the 2 second bound when the client stays connected', async () => {
    const unit = await setup({ answers: { stop: failed } });
    await stopAndKeepOpen(unit, 'failed');
    unit.timers.advance(1_999);
    expect(unit.exit).not.toHaveBeenCalled();
    unit.timers.advance(1);
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('ends the unit with status 1 even when the client is already gone', async () => {
    const unit = await setup();
    const finish = await stopLeftBehind(unit);
    finish(failed);
    await untilExit(unit);
    expect(unit.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  describe('through the real stop sequence', () => {
    const SETTLE = { rounds: 2, waitMs: 5, sleep: async () => undefined };

    /** The channel serving a real controller whose effects the test decides, on a unit gate it can hold. */
    async function serving(
      effects: {
        closeIngress?: () => Promise<void>;
        closeBrowser?: () => Promise<void>;
        clearProcesses?: () => Promise<TClearOutcome>;
        checkpointSessions?: () => void;
        syncState?: () => Promise<unknown>;
      },
      gate = testUnit(),
    ) {
      const controller = createMaintenanceController({
        activity: gate.activity,
        stateDir: '/unused',
        settle: SETTLE,
        closeBrowser: async () => undefined,
        checkpointSessions: () => undefined,
        clearProcesses: async () => ({ status: 'cleared', killed: 0 }),
        syncState: async () => undefined,
        ...effects,
      });
      const unit = await setup({ controller });
      const quiesce = await unit.send(
        unit.key.request({ action: 'quiesce', operationId: OPERATION }),
      );
      expect(quiesce.status).toBe('idle');
      return { ...unit, gate };
    }

    it.each([
      ['ingress', { closeIngress: () => Promise.reject(new Error('still open')) }],
      ['browser', { closeBrowser: () => Promise.reject(new Error('would not close')) }],
      [
        'processes',
        {
          clearProcesses: async (): Promise<TClearOutcome> => ({ status: 'survivors', pids: [4] }),
        },
      ],
      [
        'checkpoint',
        {
          checkpointSessions: () => {
            throw new Error('chat a was not saved');
          },
        },
      ],
      ['state', { syncState: () => Promise.reject(new Error('flush failed')) }],
    ])('a failing %s answers failed and ends the unit with status 1', async (step, effects) => {
      const unit = await serving(effects);
      const { client, text } = await stopAndKeepOpen(unit, 'failed');
      expect(JSON.parse(text())).toEqual({ status: 'failed', step });
      expect(unit.exit).not.toHaveBeenCalled();
      client.destroy();
      await untilExit(unit);
      expect(unit.exit).toHaveBeenCalledExactlyOnceWith(1);
    });

    it('a last look that still finds work after its rounds answers failed and ends the unit with status 1', async () => {
      const gate = testUnit();
      let pending = 0;
      let flushes = 0;
      gate.activity.count('read in flight', () => pending);
      const unit = await serving(
        {
          syncState: async () => {
            // Work begins during the flush, between the two looks of the last decision.
            if ((flushes += 1) === 1) gate.duringQuiet(() => (pending = 1));
          },
        },
        gate,
      );
      const { client, text } = await stopAndKeepOpen(unit, 'failed');
      expect(JSON.parse(text())).toEqual({ status: 'failed', step: 'idle' });
      client.destroy();
      await untilExit(unit);
      expect(unit.exit).toHaveBeenCalledExactlyOnceWith(1);
    });

    it('a last look that finds work ending within its rounds still stops the unit with status 0', async () => {
      let pending = 0;
      let flushes = 0;
      let sleeps = 0;
      const gate = testUnit();
      gate.activity.count('read in flight', () => pending);
      const controller = createMaintenanceController({
        activity: gate.activity,
        stateDir: '/unused',
        settle: {
          rounds: 2,
          waitMs: 5,
          sleep: async () => {
            if ((sleeps += 1) === 1) pending = 0;
          },
        },
        closeBrowser: async () => undefined,
        checkpointSessions: () => undefined,
        clearProcesses: async () => ({ status: 'cleared', killed: 0 }),
        syncState: async () => {
          if ((flushes += 1) === 1) gate.duringQuiet(() => (pending = 1));
        },
      });
      const unit = await setup({ controller });
      await unit.send(unit.key.request({ action: 'quiesce', operationId: OPERATION }));
      const { client } = await stopAndKeepOpen(unit);
      client.destroy();
      await untilExit(unit);
      expect(unit.exit).toHaveBeenCalledExactlyOnceWith(0);
    });

    it('a refusal before the ingress is closed does not end the unit, which goes on answering', async () => {
      const gate = testUnit();
      const controller = createMaintenanceController({
        activity: gate.activity,
        stateDir: '/unused',
        settle: SETTLE,
        closeBrowser: async () => undefined,
        checkpointSessions: () => undefined,
        clearProcesses: async () => ({ status: 'cleared', killed: 0 }),
        syncState: async () => undefined,
      });
      const unit = await setup({ controller });
      // Work that began before the lease keeps the unit busy.
      const inFlight = gate.activity.enter()!;
      const request = (action: 'quiesce' | 'stop', operationId = OPERATION) =>
        unit.send(unit.key.request({ action, operationId }));
      expect((await request('quiesce')).status).toBe('busy');
      // No lease of its own: refused before anything was touched.
      expect((await request('stop', '8d3e5f20-1a4b-4c76-9e08-3b7a2d6c5f19')).status).toBe(
        'conflict',
      );
      // The first look finds the work: nothing was closed either.
      expect((await request('stop')).status).toBe('busy');
      unit.timers.advance(60_000);
      expect(unit.exit).not.toHaveBeenCalled();
      inFlight();
      expect((await request('quiesce')).status).toBe('idle');
    });
  });
});

describe('closing the channel', () => {
  it('stops listening and drops open connections, and can be asked twice', async () => {
    const unit = await setup();
    const held = await open(unit.channel.port);
    const closed = ended(held);
    await unit.timers.holding(1);
    await unit.channel.close();
    await closed;
    await unit.channel.close();
    await expect(open(unit.channel.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
