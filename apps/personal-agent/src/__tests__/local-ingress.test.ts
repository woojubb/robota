/**
 * Closing what the agent listens on, for a managed unit that is about to flush its state and exit: the
 * web UI, the WebSocket and the HTTP API stop taking connections and the open ones are dropped, while
 * the sessions behind them stay alive to be checkpointed.
 */
import { connect } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { createFixtureWebRoot, startHarness } from '../testing/harness.js';

import type { IHarness } from '../testing/harness.js';

let harness: IHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

function portOf(url: string): number {
  return Number(new URL(url).port);
}

/** The code a new connection to the port fails with, or `connected` when something still answers. */
function reach(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
  });
}

function held(port: number): Promise<{ gone: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.on('error', () => undefined);
      resolve({ gone: new Promise<void>((done) => socket.once('close', () => done())) });
    });
  });
}

describe('closing the ingress of a running agent', () => {
  it('refuses new connections on every listener and drops the open ones', async () => {
    harness = await startHarness({ gui: true, webRoot: createFixtureWebRoot() });
    const { local } = harness;
    const ports = [portOf(local.gui!.url), portOf(local.wsUrl), portOf(local.httpUrl)];
    for (const port of ports) expect(await reach(port)).toBe('connected');

    const socket = new WebSocket(local.wsUrl);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const wsClosed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    const open = await Promise.all([held(ports[0]!), held(ports[2]!)]);

    await local.closeIngress();

    await wsClosed;
    await Promise.all(open.map((connection) => connection.gone));
    for (const port of ports) expect(await reach(port)).toBe('ECONNREFUSED');
  });

  it('leaves the sessions running, so they can still be checkpointed', async () => {
    harness = await startHarness({ gui: true, webRoot: createFixtureWebRoot() });
    harness.model.script({ text: 'Kept' });
    await harness.submit('Remember this');
    await harness.local.closeIngress();
    expect(() => harness!.local.checkpoint()).not.toThrow();
  });

  it('can be asked again, and a later stop closes nothing twice', async () => {
    harness = await startHarness({ gui: true, webRoot: createFixtureWebRoot() });
    await harness.local.closeIngress();
    await harness.local.closeIngress();
    await expect(harness.local.stop()).resolves.toBeUndefined();
  });

  it('closes the listeners that exist when the web UI is off', async () => {
    harness = await startHarness();
    const ports = [portOf(harness.local.wsUrl), portOf(harness.local.httpUrl)];
    await harness.local.closeIngress();
    for (const port of ports) expect(await reach(port)).toBe('ECONNREFUSED');
  });
});
