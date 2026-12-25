/**
 * Once a stop has flushed the state, nothing but the stop's own writes may change it: a chat renamed,
 * deleted, opened or resumed through the WebSocket, a record saved, an API read that would write, a
 * sign-in finished and a token refreshed are all refused, and the same attempts before the flush are
 * made and flushed. A write that was already in flight is counted instead, so the stop's last look
 * sees it.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { createConsentBroker } from '../connectors/node/consent.js';
import { createMaintenanceController } from '../base/unit/maintenance-control.js';
import { createOwedRedactions } from '../base/sessions/owed-redactions.js';
import { createPersonalSessionStore } from '../base/sessions/session-stores.js';
import { UNIT_SEALED_MESSAGE } from '../base/unit/activity.js';
import { createFixtureWebRoot, loginClient, startHarness } from '../testing/harness.js';
import { followFrames } from '../testing/socket-frames.js';
import { testUnit } from '../testing/unit-kit.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-framework';
import type { IHarness } from '../testing/harness.js';

let harness: IHarness | undefined;
let socket: WebSocket | undefined;
const scratch: string[] = [];
afterEach(async () => {
  socket?.close();
  socket = undefined;
  await harness?.close();
  harness = undefined;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface IReply {
  readonly type: string;
  readonly requestId?: string;
  readonly [key: string]: unknown;
}

/** One WebSocket client of the agent, as the page is: it asks and waits for the answer to its request. */
async function connect(url: string) {
  const client = new WebSocket(url);
  socket = client;
  const received = followFrames(client, (message) => message as IReply);
  await new Promise<void>((resolve, reject) => {
    client.once('open', () => resolve());
    client.once('error', reject);
  });
  let counter = 0;
  return {
    async ask(message: Record<string, unknown>): Promise<IReply> {
      counter += 1;
      const requestId = `request-${counter}`;
      client.send(JSON.stringify({ ...message, requestId }));
      return received.next(
        `the answer to ${String(message['type'])}`,
        (entry): entry is IReply => entry.requestId === requestId && entry.type !== 'sessions',
      );
    },
  };
}

function savedCopy(
  harnessed: IHarness,
  id: string,
): { store: IHarness['local']['agent']['runtime']['sessionStore'] } {
  const store = harnessed.local.agent.runtime.sessionStore!;
  const outcome = store.load(harnessed.local.primary.sessionId);
  if (outcome.status !== 'valid') throw new Error('the primary chat has no record yet');
  const copy: IInteractiveSessionRecord = { ...outcome.record, id, name: `Chat ${id}` };
  store.save(copy);
  return { store };
}

describe('a unit that has flushed its state', () => {
  it('has made, and flushed, what was asked before the flush, and refuses every writer after it', async () => {
    const unit = testUnit();
    harness = await startHarness({
      gui: true,
      webRoot: createFixtureWebRoot(),
      activity: unit.activity,
    });
    harness.model.script({ text: 'Noted.' });
    await harness.submit('Remember the trip');
    const { store } = savedCopy(harness, 'chat-rename');
    savedCopy(harness, 'chat-delete');
    savedCopy(harness, 'chat-stays');
    savedCopy(harness, 'chat-kept');
    savedCopy(harness, 'chat-resumed');
    const page = await connect(harness.local.wsUrl);
    const api = await loginClient(harness);

    // Before the flush a quiesce alone refuses none of these: they are made.
    expect(unit.activity.quiesce('op-1', 60_000)).toBe('quiesced');
    expect(
      await page.ask({ type: 'rename-session', sessionId: 'chat-rename', name: 'Renamed' }),
    ).toMatchObject({ type: 'session_renamed_in_list' });
    expect(store!.load('chat-rename')).toMatchObject({
      status: 'valid',
      record: { name: 'Renamed' },
    });
    expect(await page.ask({ type: 'delete-session', sessionId: 'chat-delete' })).toMatchObject({
      type: 'session_deleted',
    });
    expect(store!.load('chat-delete').status).toBe('missing');
    // Resuming a saved chat builds a session, which a quiesce alone does not refuse.
    expect(
      await page.ask({ type: 'switch-session', sessionId: 'chat-resumed', acknowledge: true }),
    ).toMatchObject({ type: 'session_change_succeeded' });
    expect((await api.send('GET', 'connectors')).status).toBe(200);
    expect((await api.send('GET', 'cases/reactions')).status).toBe(200);
    // Approving settles admitted work, and a quiesce alone lets it through to be answered.
    expect((await api.send('POST', 'feed/nothing/approve')).status).not.toBe(503);

    const controller = createMaintenanceController({
      activity: unit.activity,
      stateDir: harness.stateDir,
      closeBrowser: () => harness!.capabilities.browser.close(),
      checkpointSessions: () => harness!.local.checkpoint(),
      clearProcesses: async () => ({ status: 'cleared', killed: 0 }),
    });
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(unit.activity.sealed).toBe(true);

    // After it, nothing is written: not a rename, a delete, a new chat or a resumed one through the
    // page, not a record, not an API request of any kind.
    const renamed = await page.ask({
      type: 'rename-session',
      sessionId: 'chat-stays',
      name: 'Too late',
    });
    expect(renamed).toMatchObject({ type: 'session_rename_failed' });
    expect(String(renamed['message'])).toContain(UNIT_SEALED_MESSAGE);
    expect(store!.load('chat-stays')).toMatchObject({
      status: 'valid',
      record: { name: 'Chat chat-stays' },
    });
    const deleted = await page.ask({ type: 'delete-session', sessionId: 'chat-stays' });
    expect(deleted).toMatchObject({ type: 'session_delete_failed' });
    expect(store!.load('chat-stays').status).toBe('valid');
    // Resuming a saved chat builds a session, and that is refused too.
    expect(
      await page.ask({ type: 'switch-session', sessionId: 'chat-kept', acknowledge: true }),
    ).toMatchObject({ type: 'session_change_failed' });
    expect(() => store!.save({ ...savedRecord(store!, 'chat-kept'), name: 'Late' })).toThrow(
      UNIT_SEALED_MESSAGE,
    );
    expect(store!.load('chat-kept')).toMatchObject({
      status: 'valid',
      record: { name: 'Chat chat-kept' },
    });
    // The feed, the connectors and the cases are reached only through the API, which is shut.
    for (const [method, path] of [
      ['GET', 'feed'],
      ['GET', 'connectors'],
      ['GET', 'cases'],
      ['GET', 'cases/reactions'],
      ['POST', 'feed/nothing/approve'],
      ['POST', 'feed/nothing/answer'],
      ['POST', 'goals'],
    ] as const) {
      expect(await api.send(method, path, method === 'POST' ? {} : undefined)).toEqual({
        status: 503,
        body: { error: UNIT_SEALED_MESSAGE },
      });
    }
  });

  it('counts a read still in flight, so the last look finds the unit busy and the seal is lifted', async () => {
    const unit = testUnit();
    harness = await startHarness({
      gui: true,
      webRoot: createFixtureWebRoot(),
      activity: unit.activity,
    });
    const api = await loginClient(harness);
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    const goals = harness.capabilities.goals;
    const list = goals.list.bind(goals);
    const reached = new Promise<void>((resolve) => {
      goals.list = async () => {
        resolve();
        await held;
        return list();
      };
    });
    const reading = api.send('GET', 'goals');
    await Promise.race([
      reached,
      reading.then(() => {
        throw new Error('The read was answered without the goals');
      }),
    ]);
    expect(unit.activity.stats().permits).toBe(1);

    unit.activity.quiesce('op-1', 60_000);
    const controller = createMaintenanceController({
      activity: unit.activity,
      stateDir: harness.stateDir,
      closeBrowser: async () => undefined,
      checkpointSessions: () => undefined,
      clearProcesses: async () => ({ status: 'cleared', killed: 0 }),
    });
    // The read began before the lease: the first look already finds it, and nothing is touched.
    expect(await controller.stop('op-1')).toEqual({ status: 'busy' });
    expect(unit.activity.sealed).toBe(false);
    finish();
    expect((await reading).status).toBe(200);
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
  });
});

function savedRecord(
  store: NonNullable<IHarness['local']['agent']['runtime']['sessionStore']>,
  id: string,
): IInteractiveSessionRecord {
  const outcome = store.load(id);
  if (outcome.status !== 'valid') throw new Error(`no record ${id}`);
  return outcome.record;
}

describe('the stores of a sealed unit', () => {
  it('write, replace and delete records until the seal and refuse every one after it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'unit-seal-'));
    scratch.push(dir);
    const unit = testUnit();
    unit.activity.quiesce('op-1', 60_000);
    const store = createPersonalSessionStore(dir, createOwedRedactions(), unit.activity);
    const record: IInteractiveSessionRecord = {
      id: 'chat-1',
      cwd: dir,
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
      messages: [],
    };
    const file = join(dir, 'sessions', 'chat-1.json');
    store.save(record);
    store.saveDurable?.({ ...record, name: 'Before' });
    expect(readFileSync(file, 'utf8')).toContain('Before');

    const hold = unit.activity.beginStop('op-1')!;
    hold.seal();
    expect(() => store.save({ ...record, name: 'After' })).toThrow(UNIT_SEALED_MESSAGE);
    expect(() => store.saveDurable?.({ ...record, name: 'After' })).toThrow(UNIT_SEALED_MESSAGE);
    expect(() => store.delete('chat-1')).toThrow(UNIT_SEALED_MESSAGE);
    expect(readFileSync(file, 'utf8')).toContain('Before');
    // Reads are the store's own.
    expect(store.load('chat-1').status).toBe('valid');
    expect(store.list()).toHaveLength(1);

    hold.abort();
    store.save({ ...record, name: 'Again' });
    expect(readFileSync(file, 'utf8')).toContain('Again');
    store.delete('chat-1');
    expect(store.load('chat-1').status).toBe('missing');
  });
});

describe('a sign-in that returns to a sealed unit', () => {
  it('is turned away without finishing, and finishes once the seal is lifted', async () => {
    const unit = testUnit();
    const broker = createConsentBroker(unit.activity);
    const server = await broker
      .listenerFor('http://127.0.0.1:1')
      .listen({ expectedState: 'state-1', timeoutMs: 60_000 });
    const returned = new URLSearchParams({ state: 'state-1', code: 'a-code' });
    expect(unit.activity.stats().pending).toMatchObject({ 'consent flows': 1 });

    unit.activity.quiesce('op-1', 60_000);
    const hold = unit.activity.beginStop('op-1')!;
    hold.seal();
    expect((await broker.land(returned)).status).toBe(503);
    // It is still waiting: nothing was settled or written.
    expect(unit.activity.stats().pending).toMatchObject({ 'consent flows': 1 });

    hold.abort();
    const landed = await broker.land(returned);
    expect(landed.status).toBe(200);
    expect(unit.activity.stats().pending).toMatchObject({ 'consent flows': 0 });
    await server.close();
  });
});
