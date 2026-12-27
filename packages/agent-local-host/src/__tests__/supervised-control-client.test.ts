// @runs-on win32 (and Linux): a control is a socket or a pipe, and a process ends in its own way.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Duplex } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { controlSocketPath, ensurePrivateDirectory, readRegisteredProcessStartTime, SupervisedControlPathTooLongError } from '../supervised-control-carrier.js';
import {
  lockSupervisedSession,
  openSupervisedAttachSocket,
  requestSupervisedControl,
  stopStartedSupervisedSession,
  stopSupervisedSession,
  watchControlDeadline,
  type TControlCommand,
} from '../supervised-control-client.js';
import { SupervisedControlTimeoutError } from '../supervised-control-timeout.js';
import { createSupervisedTestRoot, type ISupervisedTestRoot } from '../testing-supervised-root.js';
import { FIXTURE_GENERATION, replyOf, startControlEndpoint, writeRegistration, type IControlEndpoint, type TControlAnswer } from '../testing/control-endpoint.js';
import { steppedClock, type ISteppedClock } from './helpers/stepped-clock.js';

import type { IControlChannel } from '../windows-control-pipe.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const GENERATION = FIXTURE_GENERATION;
/** Only what the endpoint does, or a cancellation, ends these requests: never how long it takes. */
const PATIENT = { deadline: new AbortController().signal };

let directory: ISupervisedTestRoot;
let root: string;
const endpoints: IControlEndpoint[] = [];
const children: ChildProcess[] = [];

it('keeps the original endpoint through the exact byte limit and honors explicit roots', () => {
  const base = '/a/é';
  const full = base + 'x'.repeat(100 - Buffer.byteLength(controlSocketPath(base, ID)));
  const longer = full + 'a';
  if (process.platform === 'win32') {
    expect(controlSocketPath(longer, ID, 'managed')).toBe(controlSocketPath(longer, ID));
    return;
  }
  expect(Buffer.byteLength(controlSocketPath(full, ID))).toBe(100);
  expect(controlSocketPath(full, ID, 'managed')).toBe(controlSocketPath(full, ID));
  expect(() => controlSocketPath(longer, ID)).toThrow(SupervisedControlPathTooLongError);
  expect(Buffer.byteLength(controlSocketPath(longer, ID, 'managed'))).toBeLessThanOrEqual(100);
});

beforeEach(() => {
  directory = createSupervisedTestRoot();
  root = directory.root;
  ensurePrivateDirectory(root);
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const endpoint of endpoints.splice(0)) await endpoint.close();
  directory.remove();
});

async function endpointAnswering(
  answer: (request: Record<string, unknown>, context: { readonly id: string; readonly generation: string }) => TControlAnswer | Promise<TControlAnswer>,
  options: { readonly pid?: number; readonly startedAt?: string } = {},
): Promise<IControlEndpoint> {
  const endpoint = await startControlEndpoint({ root, id: ID, answer, ...options });
  endpoints.push(endpoint);
  return endpoint;
}

/** This process stays registered, and its control endpoint is not there any more. */
async function leaveOnlyTheRegistration(endpoint: IControlEndpoint): Promise<void> {
  await endpoint.close();
  writeRegistration(root, ID, {
    id: ID, pid: process.pid, startedAt: readRegisteredProcessStartTime(process.pid), generation: GENERATION,
  });
}

const statusOnly = (status: string) => (_request: Record<string, unknown>, context: { readonly id: string; readonly generation: string }) =>
  replyOf(context.id, context.generation, { status });

/** An endpoint that takes the request and leaves it unanswered; `asked` settles once it has it. */
async function silentEndpoint(): Promise<{ endpoint: IControlEndpoint; asked: Promise<void> }> {
  const asked = Promise.withResolvers<void>();
  const endpoint = await endpointAnswering(() => {
    asked.resolve();
    return new Promise<never>(() => undefined);
  });
  return { endpoint, asked: asked.promise };
}

/**
 * A runtime that leaves in two steps once it was asked to stop: its registration after the first
 * look of the wait under test, its process, which nothing else ends, after the second.
 */
async function stoppingRuntime(answer: TControlAnswer): Promise<{ endpoint: IControlEndpoint; clock: ISteppedClock }> {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
  children.push(child);
  const endpoint = await endpointAnswering(() => answer, { pid: child.pid! });
  const clock = steppedClock(
    () => rmSync(join(root, ID), { recursive: true, force: true }),
    async () => {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    },
  );
  return { endpoint, clock };
}

describe('control request bytes', () => {
  const head = (command: string): string => `{"command":"${command}","id":"${ID}","generation":"${GENERATION}"`;
  const cases: ReadonlyArray<[TControlCommand, Readonly<Record<string, string>> | undefined, string]> = [
    ['status', undefined, '}'],
    ['stop', undefined, '}'],
    ['lock', undefined, '}'],
    ['unlink-pr', undefined, '}'],
    ['events-list', undefined, '}'],
    ['connect', undefined, '}'],
    ['rename', { name: 'Evening review' }, ',"name":"Evening review"}'],
    ['link-pr', { url: 'https://github.com/team/repo/pull/1' }, ',"url":"https://github.com/team/repo/pull/1"}'],
    ['events-revoke', { grantId: 'grant-1' }, ',"grantId":"grant-1"}'],
  ];

  it.each(cases)('sends %s as one line with its fields after the generation', async (command, fields, tail) => {
    const endpoint = await endpointAnswering(statusOnly('ok'));
    await requestSupervisedControl(endpoint.directory, ID, GENERATION, command, { ...PATIENT, fields });
    expect(endpoint.lines).toEqual([`${head(command)}${tail}`]);
  });

  it('keeps the fields in the order the caller gave them', async () => {
    const endpoint = await endpointAnswering(statusOnly('ok'));
    await requestSupervisedControl(endpoint.directory, ID, GENERATION, 'rename', { ...PATIENT, fields: { z: '1', a: '2' } });
    expect(endpoint.lines).toEqual([`${head('rename')},"z":"1","a":"2"}`]);
  });

  it.each(['command', 'id', 'generation'])('refuses a field named %s before anything is written, so it never replaces the bound value', async (name) => {
    const endpoint = await endpointAnswering(statusOnly('ok'));
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'rename', { fields: { name: 'Evening review', [name]: 'other' } }))
      .rejects.toThrow(`field "${name}" is reserved`);
    expect(endpoint.lines).toEqual([]);
    // The refusal leaves the primitive usable, and the request that follows it is the only line the
    // endpoint ever received: nothing of the refused one was written after the refusal either.
    await requestSupervisedControl(endpoint.directory, ID, GENERATION, 'rename', { ...PATIENT, fields: { name: 'Evening review' } });
    expect(endpoint.lines).toEqual([`${head('rename')},"name":"Evening review"}`]);
  });

  it('sends lock and attach as the same request lines', async () => {
    const endpoint = await endpointAnswering((request, context) => replyOf(context.id, context.generation,
      request['command'] === 'lock' ? { status: 'locked' } : { status: 'attached', driverId: 'attach:1' }));
    await lockSupervisedSession(ID, root, GENERATION, PATIENT);
    const attached = await openSupervisedAttachSocket(ID, 'observe', root, GENERATION, PATIENT);
    attached.socket.destroy();
    expect(attached.driverId).toBe('attach:1');
    expect(endpoint.lines).toEqual([head('lock') + '}', `${head('attach')},"mode":"observe","protocol":1}`]);
  });
});

describe('control request replies', () => {
  it.each<[string, TControlAnswer]>([
    ['no generation', { id: ID, status: 'ok' }],
    ['another generation', { id: ID, status: 'ok', generation: 'B'.repeat(22) }],
    ['another id', { id: '9bf9bc27-d773-4e88-b88f-f7a43e9eb1f4', status: 'ok', generation: GENERATION }],
    ['no object', 'null\n'],
    ['text', '"text"\n'],
  ])('returns no reply that carries %s', async (_name, answer) => {
    const endpoint = await endpointAnswering(() => answer);
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', PATIENT))
      .rejects.toThrow(/changed since it was verified/i);
  });

  it('bounds a reply line, and lets only the status reply be longer', async () => {
    const long = `{"id":"${ID}","generation":"${GENERATION}","pad":"${'x'.repeat(4_200)}"}\n`;
    const endpoint = await endpointAnswering(() => long);
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'stop', PATIENT)).rejects.toThrow(/too large/i);
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', PATIENT)).resolves.toMatchObject({ id: ID });
  });

  it('reports a control that closes without replying, and one whose socket is gone', async () => {
    const endpoint = await endpointAnswering(() => undefined);
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', PATIENT))
      .rejects.toThrow(/closed before replying/i);
    await leaveOnlyTheRegistration(endpoint);
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', PATIENT)).rejects.toThrow();
  });

  it('destroys its connection when the caller aborts an unanswered request', async () => {
    const { endpoint, asked } = await silentEndpoint();
    const abort = new AbortController();
    const pending = requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', { ...PATIENT, signal: abort.signal });
    await asked;
    const closed = new Promise<void>((resolve) => endpoint.connections[0]!.once('close', () => resolve()));
    abort.abort();
    await expect(pending).rejects.toThrow();
    await closed;
  });
});

describe('the deadline of a control request', () => {
  it('ends an unanswered request as one that ran out of time, and closes its connection', async () => {
    const { endpoint, asked } = await silentEndpoint();
    const deadline = new AbortController();
    const pending = requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', { deadline: deadline.signal });
    await asked;
    const closed = once(endpoint.connections[0]!, 'close');
    deadline.abort();
    await expect(pending).rejects.toThrow(SupervisedControlTimeoutError);
    await closed;
    await expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'stop', { deadline: deadline.signal }))
      .rejects.toThrow(SupervisedControlTimeoutError);
    expect(endpoint.lines).toHaveLength(1);
  });

  it('does not take a control that hung up, or one that is gone, for one that ran out of time', async () => {
    const endpoint = await endpointAnswering(() => undefined);
    const failure = (): Promise<unknown> =>
      requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', PATIENT).catch((error: unknown) => error);
    expect(await failure()).not.toBeInstanceOf(SupervisedControlTimeoutError);
    await leaveOnlyTheRegistration(endpoint);
    expect(await failure()).not.toBeInstanceOf(SupervisedControlTimeoutError);
  });

  it('is two seconds, unless the caller brought its own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const release = Promise.withResolvers<void>();
      const bothAsked = Promise.withResolvers<void>();
      const endpoint = await endpointAnswering(async (_request, context) => {
        if (endpoint.lines.length === 2) bothAsked.resolve();
        await release.promise;
        return replyOf(context.id, context.generation, { status: 'running' });
      });
      const patient = requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', PATIENT);
      const timedOut = expect(requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status'))
        .rejects.toThrow(SupervisedControlTimeoutError);
      await bothAsked.promise;
      vi.advanceTimersByTime(1_999);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(1);
      await timedOut;
      release.resolve();
      await expect(patient).resolves.toMatchObject({ status: 'running' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a request that cleans up its two seconds, although the deadline has passed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { endpoint, asked } = await silentEndpoint();
      const ended = vi.fn();
      const outcome = requestSupervisedControl(endpoint.directory, ID, GENERATION, 'stop', { deadline: AbortSignal.abort(), cleanup: true })
        .catch((error: unknown) => { ended(); return error; });
      await asked;
      await vi.advanceTimersByTimeAsync(1_999);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toBeInstanceOf(SupervisedControlTimeoutError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is judged only after what has already arrived was read', async () => {
    const { endpoint, asked } = await silentEndpoint();
    const deadline = new AbortController();
    const pending = requestSupervisedControl(endpoint.directory, ID, GENERATION, 'status', { deadline: deadline.signal });
    await asked;
    // A turn of the event loop later the client has looked for its answer, which then comes behind that look.
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    endpoint.connections[0]!.end(`${JSON.stringify(replyOf(ID, GENERATION, { status: 'running' }))}\n`);
    deadline.abort();
    await expect(pending).resolves.toMatchObject({ status: 'running' });
  });

  it('has a channel that looks at its I/O at times of its own look once more before it is judged', async () => {
    const channel: IControlChannel = Object.assign(new Duplex({ read: () => undefined }), {
      setTimeout: () => channel,
      // Nothing but this look delivers what has arrived.
      readArrived: () => { channel.push('in time'); },
    });
    const outcome = new Promise<string>((resolve) => {
      const unwatch = watchControlDeadline(channel, { deadline: AbortSignal.abort() }, () => resolve('out of time'));
      channel.once('data', (chunk: Buffer) => {
        unwatch();
        resolve(chunk.toString('utf8'));
      });
    });
    expect(await outcome).toBe('in time');
    channel.destroy();
  });
});

describe('lock', () => {
  it('asks the live owner to lock it', async () => {
    const endpoint = await endpointAnswering(statusOnly('locked'));
    await lockSupervisedSession(ID, root, GENERATION, PATIENT);
    expect(endpoint.lines).toEqual([`{"command":"lock","id":"${ID}","generation":"${GENERATION}"}`]);
  });

  it('reports an endpoint that cannot confirm it, and a registration that changed since it was listed', async () => {
    const endpoint = await endpointAnswering(statusOnly('refused'));
    await expect(lockSupervisedSession(ID, root, GENERATION, PATIENT)).rejects.toThrow(/confirm locking/i);
    await expect(lockSupervisedSession(ID, root, 'B'.repeat(22))).rejects.toThrow(/changed/i);
    expect(endpoint.lines).toHaveLength(1);
  });
});

/** Windows takes a pipe only from the registered process itself; this endpoint answers for a child. */
const itAnswersForAChild = it.skipIf(process.platform === 'win32');

describe('stop', () => {
  itAnswersForAChild('returns only once the registration is gone and the registered process has exited', async () => {
    const { endpoint, clock } = await stoppingRuntime({ id: ID, status: 'stopping', generation: GENERATION });
    await stopSupervisedSession(ID, root, GENERATION, { ...PATIENT, clock });
    expect(clock.pauses).toBe(2);
    expect(existsSync(join(root, ID))).toBe(false);
    expect(endpoint.lines).toEqual([`{"command":"stop","id":"${ID}","generation":"${GENERATION}"}`]);
  });

  it('refuses an endpoint that does not confirm the shutdown', async () => {
    const endpoint = await endpointAnswering(statusOnly('refused'));
    await expect(stopSupervisedSession(ID, root, GENERATION, PATIENT)).rejects.toThrow(/confirm shutdown/i);
    expect(endpoint.lines).toHaveLength(1);
  });

  it('refuses an id outside the registry and a registration that changed since it was listed, asking nothing', async () => {
    const endpoint = await endpointAnswering(statusOnly('stopping'));
    await expect(stopSupervisedSession('../escape', root)).rejects.toThrow(/invalid/i);
    await expect(stopSupervisedSession(ID, root, 'B'.repeat(22))).rejects.toThrow(/changed/i);
    expect(endpoint.lines).toEqual([]);
  });

  it('refuses a registration whose process start no longer matches, asking nothing', async () => {
    const endpoint = await endpointAnswering(statusOnly('stopping'), { startedAt: 'a process that has since ended' });
    await expect(stopSupervisedSession(ID, root)).rejects.toThrow(/not proven alive/i);
    expect(endpoint.lines).toEqual([]);
  });
});

describe('stop of a runtime this process started', () => {
  itAnswersForAChild.each<[string, TControlAnswer]>([
    ['hangs up without answering', undefined],
    ['refuses the stop', { id: ID, status: 'refused' }],
    ['confirms the stop', { id: ID, status: 'stopping', generation: GENERATION }],
  ])('goes on to wait for the exit when the runtime %s', async (_name, answer) => {
    const { endpoint, clock } = await stoppingRuntime(answer);
    await stopStartedSupervisedSession(ID, root, GENERATION, { ...PATIENT, clock });
    expect(clock.pauses).toBe(2);
    expect(endpoint.lines).toEqual([`{"command":"stop","id":"${ID}","generation":"${GENERATION}"}`]);
  });

  it('still refuses a registration that changed since it was started', async () => {
    const endpoint = await endpointAnswering(statusOnly('stopping'));
    await expect(stopStartedSupervisedSession(ID, root, 'B'.repeat(22))).rejects.toThrow(/changed/i);
    expect(endpoint.lines).toEqual([]);
  });
});

describe('a stop that cleans up', () => {
  itAnswersForAChild.each([
    ['a listed runtime', stopSupervisedSession],
    ['a runtime this process started', stopStartedSupervisedSession],
  ])('still asks %s and waits for its exit after the deadline has passed', async (_name, stop) => {
    // The two seconds the request has of its own never pass on a clock that stands still.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { endpoint, clock } = await stoppingRuntime({ id: ID, status: 'stopping', generation: GENERATION });
      await stop(ID, root, GENERATION, { deadline: AbortSignal.abort(), cleanup: true, clock });
      expect(clock.pauses).toBe(2);
      expect(endpoint.lines).toEqual([`{"command":"stop","id":"${ID}","generation":"${GENERATION}"}`]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('attach', () => {
  it.each<[string, string]>([
    ['attach-limit', 'Too many terminals are already attached to this supervised session.'],
    ['stale-generation', 'Supervised session changed since it was listed.'],
    ['declined', 'This supervised session declined the attach.'],
    ['anything else', 'Supervised session refused the attach.'],
  ])('reports a refusal for %s in the words a person reads', async (reason, message) => {
    await endpointAnswering(() => ({ id: ID, status: 'refused', reason }));
    await expect(openSupervisedAttachSocket(ID, 'drive', root, GENERATION, PATIENT)).rejects.toThrow(message);
  });

  it('hands over the bytes that arrived with the reply, with the socket paused', async () => {
    await endpointAnswering(() => `{"id":"${ID}","status":"attached","driverId":"attach:7","generation":"${GENERATION}"}\nprotocol bytes`);
    const attached = await openSupervisedAttachSocket(ID, 'drive', root, GENERATION, PATIENT);
    try {
      expect(attached.driverId).toBe('attach:7');
      expect(attached.rest).toBe('protocol bytes');
      expect(attached.socket.isPaused()).toBe(true);
    } finally {
      attached.socket.destroy();
    }
  });

  it.each<[string, TControlAnswer]>([
    ['another generation', { id: ID, status: 'attached', driverId: 'attach:1', generation: 'B'.repeat(22) }],
    ['a driver id that is not one', { id: ID, status: 'attached', driverId: 'attach:0', generation: GENERATION }],
    ['another id', { id: '9bf9bc27-d773-4e88-b88f-f7a43e9eb1f4', status: 'attached', driverId: 'attach:1', generation: GENERATION }],
  ])('does not take a reply with %s as an attach', async (_name, answer) => {
    await endpointAnswering(() => answer);
    await expect(openSupervisedAttachSocket(ID, 'drive', root, GENERATION, PATIENT)).rejects.toThrow(/did not confirm the attach/i);
  });
});
