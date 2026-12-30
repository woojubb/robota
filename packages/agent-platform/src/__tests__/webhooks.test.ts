import { afterEach, describe, expect, it } from 'vitest';

import { Webhooks, WEBHOOK_SIGNATURE_HEADER } from '../adapters/http/webhooks.js';
import { Directory } from '../application/directory.js';
import type { ISignedWebhook } from '../application/ports.js';
import { WebhookService } from '../application/webhooks.js';
import { PlatformApiError } from '../client/client.js';
import { verifyWebhookSignature } from '../client/webhook.js';
import type { IRunEvent } from '../contracts/index.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { deferredWork, startHarness, TEST_KEYRING, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { CONFIRMED_ADD, TEXT_ECHO, confirmedAddBinding } from './toy.js';

interface IDelivery {
  url: string;
  signature: string | null;
  body: string;
  parsed: { projectId: string; events: IRunEvent[] };
}

/** A receiver behind `fetch` that records every delivery and answers with the status it is given. */
function receiver() {
  const deliveries: IDelivery[] = [];
  let status = 200;
  const send: typeof fetch = async (input, init) => {
    const body = String(init?.body ?? '');
    deliveries.push({
      url: String(input),
      signature: new Headers(init?.headers).get(WEBHOOK_SIGNATURE_HEADER),
      body,
      parsed: JSON.parse(body) as IDelivery['parsed'],
    });
    return new Response(null, { status });
  };
  return {
    deliveries,
    send,
    answer: (next: number) => (status = next),
    events: () => deliveries.flatMap((delivery) => delivery.parsed.events),
  };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlatformApiError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('project webhooks through the gateway', () => {
  let h: IHarness;
  afterEach(() => h?.close());

  it('issues the secret once, hides it after, and rotates it on request', async () => {
    const hook = receiver();
    h = await startHarness({ webhookFetch: hook.send });
    const project = await h.client.createProject('hooked');
    const created = await h.client.putWebhook(project.id, { url: 'https://receiver.test/a' });
    expect(created).toMatchObject({
      url: 'https://receiver.test/a',
      events: ['run.waiting', 'run.finished'],
      failures: 0,
    });
    expect(created.secret).toMatch(/^whsec_/);
    expect(JSON.stringify(await h.client.getWebhook(project.id))).not.toContain('whsec_');
    const moved = await h.client.putWebhook(project.id, { url: 'https://receiver.test/b' });
    expect(moved.secret).toBeUndefined();
    const rotated = await h.client.putWebhook(project.id, {
      url: 'https://receiver.test/b',
      rotateSecret: true,
    });
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(created.secret);
    await h.client.deleteWebhook(project.id);
    expect(await code(h.client.getWebhook(project.id))).toBe('not_found');
  });

  it('posts a run that waits and then finishes, signed, in order, and nothing else by default', async () => {
    const hook = receiver();
    const work = deferredWork();
    const now = () => new Date('2026-12-07T00:00:00.000Z');
    h = await startHarness({
      capabilities: [confirmedAddBinding()],
      webhookFetch: hook.send,
      defer: work.defer,
      clock: now,
    });
    const project = await h.client.createProject('hooked');
    const { secret } = await h.client.putWebhook(project.id, { url: 'https://receiver.test/in' });
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    const asked = await runner.runToCompletion('run-hook-wait', {
      capability: CONFIRMED_ADD,
      request: { add: 2 },
    });
    await work.settled();
    expect(hook.events().map((event) => event.type)).toEqual(['run.waiting']);
    await runner.answerRun('run-hook-wait', {
      actionId: asked.action?.id ?? '',
      answer: { ok: true },
    });
    await runner.waitForRun('run-hook-wait');
    await work.settled();
    expect(hook.events().map((event) => [event.type, event.runId])).toEqual([
      ['run.waiting', 'run-hook-wait'],
      ['run.finished', 'run-hook-wait'],
    ]);
    const seqs = hook.events().map((event) => event.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    for (const delivery of hook.deliveries) {
      expect(delivery.url).toBe('https://receiver.test/in');
      expect(delivery.parsed.projectId).toBe(project.id);
      const verify = (key: string, at: () => Date) =>
        verifyWebhookSignature(key, delivery.signature, delivery.body, { now: at });
      expect(await verify(secret!, now)).toBe(true);
      expect(await verify('whsec_other', now)).toBe(false);
      expect(await verify(secret!, () => new Date(now().getTime() + 600_000))).toBe(false);
    }
  });

  it('refuses insecure addresses, unknown events, project keys, and deployments that cannot deliver', async () => {
    const hook = receiver();
    h = await startHarness({ webhookFetch: hook.send });
    const project = await h.client.createProject('hooked');
    expect(await code(h.client.putWebhook(project.id, { url: 'http://receiver.test/' }))).toBe(
      'invalid_request',
    );
    expect(
      await code(
        h.client.putWebhook(project.id, { url: 'https://receiver.test/', events: ['run.lost'] }),
      ),
    ).toBe('invalid_request');
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    expect(await code(runner.putWebhook(project.id, { url: 'https://receiver.test/' }))).not.toBe(
      'ok',
    );
    await h.close();
    for (const options of [{}, { webhookFetch: hook.send, connectionKeys: null }]) {
      h = await startHarness(options);
      const other = await h.client.createProject('unhooked');
      expect(await code(h.client.putWebhook(other.id, { url: 'https://receiver.test/' }))).toBe(
        'invalid_request',
      );
      await h.close();
    }
    h = await startHarness();
  });
});

describe.each(STORAGES)('webhook delivery over %s storage', (_name, make) => {
  function setup() {
    let now = new Date('2026-12-07T00:00:00.000Z');
    const clock = () => now;
    const storage = make();
    const hook = receiver();
    const webhooks = new Webhooks(storage, {
      secretBox: createSecretBox(TEST_KEYRING),
      send: hook.send,
      clock,
    });
    const directory = new Directory(storage, clock);
    const log = (projectId: string, type: IRunEvent['type'], runId: string) =>
      storage.transaction((tx) =>
        tx.appendEvent({
          at: now.toISOString(),
          type,
          projectId,
          runId,
          capability: TEXT_ECHO,
          status: type === 'run.finished' ? 'succeeded' : 'running',
        }),
      );
    return {
      webhooks,
      directory,
      hook,
      log,
      storage,
      clock,
      advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    };
  }

  it('hands only a signed batch to a delivery port and retries without disclosing its failure', async () => {
    const { directory, log, storage, advance, clock } = setup();
    const project = await directory.createProject('p');
    const deliveries: ISignedWebhook[] = [];
    const service = new WebhookService(
      storage,
      { secretBox: createSecretBox(TEST_KEYRING), clock },
      async (delivery) => {
        deliveries.push(delivery);
        if (deliveries.length === 1) throw new Error('private transport detail');
        return undefined;
      },
    );
    const url = 'https://receiver.test/';
    const { secret } = await service.putWebhook(project.id, { url });
    await log(project.id, 'run.finished', 'r1');
    expect(await service.deliverDue()).toBe(0);
    expect((await service.getWebhook(project.id)).lastError).toBe(
      'The receiver could not be reached',
    );
    expect(deliveries).toEqual([
      {
        url,
        body: expect.stringContaining('r1'),
        timestamp: clock().getTime() / 1000,
        signature: expect.any(String),
      },
    ]);
    expect(JSON.stringify(deliveries)).not.toContain(secret!);
    advance(10_000);
    expect(await service.deliverDue()).toBe(1);
    expect(deliveries[1]?.body).toBe(deliveries[0]?.body);
    expect(deliveries[1]?.signature).not.toBe(deliveries[0]?.signature);
    expect(await service.deliverDue()).toBe(0);
  });

  it('starts from when it was added, retries a failing receiver with growing pauses and loses nothing', async () => {
    const { webhooks, directory, hook, log, advance } = setup();
    const project = await directory.createProject('p');
    await log(project.id, 'run.finished', 'before');
    await webhooks.putWebhook(project.id, { url: 'https://receiver.test/' });
    await log(project.id, 'run.finished', 'r1');
    hook.answer(500);
    expect(await webhooks.deliverDue()).toBe(0);
    expect(await webhooks.getWebhook(project.id)).toMatchObject({
      failures: 1,
      lastError: 'HTTP 500',
      nextAttemptAt: '2026-12-07T00:00:10.000Z',
    });
    // Pausing: nothing is sent before the next attempt is due.
    expect(await webhooks.deliverDue()).toBe(0);
    expect(hook.deliveries).toHaveLength(1);
    advance(10_000);
    expect(await webhooks.deliverDue()).toBe(0);
    expect((await webhooks.getWebhook(project.id)).nextAttemptAt).toBe('2026-12-07T00:00:30.000Z');
    advance(20_000);
    hook.answer(204);
    await log(project.id, 'run.finished', 'r2');
    expect(await webhooks.deliverDue()).toBe(2);
    expect(await webhooks.getWebhook(project.id)).toMatchObject({ failures: 0 });
    expect((await webhooks.getWebhook(project.id)).lastError).toBeUndefined();
    expect(hook.deliveries.at(-1)?.parsed.events.map((event) => event.runId)).toEqual(['r1', 'r2']);
    expect(hook.events().some((event) => event.runId === 'before')).toBe(false);
    expect(await webhooks.deliverDue()).toBe(0);
  });

  it('skips the event types it was not asked for, other projects and redirects', async () => {
    const { webhooks, directory, hook, log } = setup();
    const project = await directory.createProject('p');
    const other = await directory.createProject('q');
    await webhooks.putWebhook(project.id, {
      url: 'https://receiver.test/',
      events: ['run.finished'],
    });
    await log(project.id, 'run.waiting', 'r1');
    await log(other.id, 'run.finished', 'elsewhere');
    expect(await webhooks.deliverDue()).toBe(0);
    expect(hook.deliveries).toHaveLength(0);
    await log(project.id, 'run.finished', 'r1');
    hook.answer(302);
    expect(await webhooks.deliverDue()).toBe(0);
    expect(await webhooks.getWebhook(project.id)).toMatchObject({ lastError: 'HTTP 302' });
    expect(hook.events().map((event) => [event.type, event.runId])).toEqual([
      ['run.finished', 'r1'],
    ]);
  });

  it('stops for a deleted webhook and keeps its place across a change of address', async () => {
    const { webhooks, directory, hook, log } = setup();
    const project = await directory.createProject('p');
    await webhooks.putWebhook(project.id, { url: 'https://receiver.test/a' });
    await log(project.id, 'run.finished', 'r1');
    await webhooks.deliverDue();
    await webhooks.putWebhook(project.id, { url: 'https://receiver.test/b' });
    await log(project.id, 'run.finished', 'r2');
    await webhooks.deliverDue();
    expect(
      hook.deliveries.map((delivery) => [delivery.url, delivery.parsed.events[0]?.runId]),
    ).toEqual([
      ['https://receiver.test/a', 'r1'],
      ['https://receiver.test/b', 'r2'],
    ]);
    await webhooks.deleteWebhook(project.id);
    await log(project.id, 'run.finished', 'r3');
    expect(await webhooks.deliverDue()).toBe(0);
    expect(hook.deliveries).toHaveLength(2);
  });

  it('moves past other projects while its own is quiet, so it never rereads a busy log', async () => {
    const { webhooks, directory, log, storage } = setup();
    const quiet = await directory.createProject('quiet');
    const busy = await directory.createProject('busy');
    await webhooks.putWebhook(quiet.id, { url: 'https://receiver.test/' });
    for (let i = 0; i < 3; i += 1) await log(busy.id, 'run.finished', `b${i}`);
    expect(await webhooks.deliverDue()).toBe(0);
    const [stored, end] = await storage.transaction(async (tx) => [
      await tx.getWebhook(quiet.id),
      await tx.lastEventSeq(),
    ]);
    expect(stored?.after).toBe(end);
  });

  it('pauses, like a failing receiver, when its secret no longer opens', async () => {
    const { directory, hook, log, storage } = setup();
    const project = await directory.createProject('p');
    const sealedElsewhere = new Webhooks(storage, {
      secretBox: createSecretBox(`old:${btoa('o'.repeat(32))}`),
      send: hook.send,
    });
    await sealedElsewhere.putWebhook(project.id, { url: 'https://receiver.test/' });
    await log(project.id, 'run.finished', 'r1');
    const current = new Webhooks(storage, {
      secretBox: createSecretBox(TEST_KEYRING),
      send: hook.send,
    });
    expect(await current.deliverDue()).toBe(0);
    expect(hook.deliveries).toHaveLength(0);
    expect(await current.getWebhook(project.id)).toMatchObject({
      failures: 1,
      lastError: 'The signing secret could not be opened',
    });
  });
});

describe('webhooks in a single process', () => {
  it('posts a finished run without waiting for a sweep', async () => {
    const hook = receiver();
    const work = deferredWork();
    const h = await startHarness({ webhookFetch: hook.send, defer: work.defer });
    try {
      const project = await h.client.createProject('p');
      await h.client.putWebhook(project.id, { url: 'https://receiver.test/' });
      const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
      await runner.runToCompletion('run-hook-echo', {
        capability: TEXT_ECHO,
        request: { text: 'hi' },
      });
      await work.settled();
      expect(hook.events()).toMatchObject([{ type: 'run.finished', status: 'succeeded' }]);
    } finally {
      await h.close();
    }
  });
});
