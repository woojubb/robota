import { copyFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OrganizationAuditAppendConflict,
  OrganizationAudit,
  organizationAuditEvent,
  verifyOrganizationAudit,
} from '../index.js';
import type {
  IOrganizationAuditAnchor,
  IOrganizationAuditSink,
  IOrganizationScheduler,
} from '../index.js';
import { fixtureProcess, killFixtureProcesses } from './fixture-process.js';
import { fixture, reached } from './fixtures.js';
import { auditFixture } from './audit-fixtures.js';

const fixtures: ReturnType<typeof fixture>[] = [];
// A store that dies ends the request, and nothing else may.
const { signal: unlimited } = new AbortController();
async function post(url: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    signal,
    redirect: 'manual',
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    if (response.status === 409) throw new OrganizationAuditAppendConflict();
    throw new Error('Audit storage unavailable');
  }
  return response.json();
}
function ports(
  sinkUrl: string,
  anchorUrl: string,
): { sink: IOrganizationAuditSink; anchor: IOrganizationAuditAnchor } {
  return {
    sink: {
      read: async (after, signal) =>
        (await post(sinkUrl + '/read', after, signal)) as Awaited<
          ReturnType<IOrganizationAuditSink['read']>
        >,
      append: async (expected, event, signal) =>
        (await post(sinkUrl + '/append', { expected, event }, signal)) as Awaited<
          ReturnType<IOrganizationAuditSink['append']>
        >,
    },
    anchor: {
      load: async (signal) =>
        (await post(anchorUrl + '/load', {}, signal)) as Awaited<
          ReturnType<IOrganizationAuditAnchor['load']>
        >,
      compareAndSet: async (expected, next, signal) =>
        (await post(anchorUrl + '/cas', { expected, next }, signal)) as boolean,
    },
  };
}
function setup() {
  const f = fixture();
  fixtures.push(f);
  const a = auditFixture();
  const common = { stream: a.stream, publicKey: a.signer.publicKey, genesis: a.genesis };
  const sinkConfig = {
    ...common,
    path: join(f.directory, 'audit-sink.sqlite'),
    role: 'sink',
    privateKey: a.signer.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
  const anchorConfig = {
    ...common,
    path: join(f.directory, 'audit-anchor.sqlite'),
    role: 'anchor',
  };
  async function start(options: Record<string, unknown>) {
    const store = await fixtureProcess<{ kind: string; url?: string }>(
      './audit-store.mjs',
      f.directory,
    );
    const { url } = await store.ask({ kind: 'start', options }, 'listening');
    return { ...store, url: url! };
  }
  const makeAudit = (
    sinkUrl: string,
    anchorUrl: string,
    scheduler: IOrganizationScheduler = f.scheduler,
  ) =>
    new OrganizationAudit({
      stream: a.stream,
      publicKey: a.signer.publicKey,
      ...ports(sinkUrl, anchorUrl),
      timeoutMs: 1000,
      scheduler,
    });
  const execute = vi.fn(async () => {
    appendFileSync(join(f.directory, 'benign-effect.txt'), 'effect\n');
    return {
      value: { secret: 'SECRET_CANARY_RETURN' },
      usage: { tokens: 1, timeMs: 0, costMicros: 1 },
    };
  });
  const makeBroker = (audit: OrganizationAudit) =>
    f.broker(
      [
        {
          resource: 'asset',
          operation: 'read',
          roles: ['operator'],
          requiresApproval: false,
          reserve: () => ({ tokens: 10, timeMs: 5000, costMicros: 10 }),
          execute,
        },
      ],
      { audit },
    );
  return { f, a, start, sinkConfig, anchorConfig, makeAudit, makeBroker, execute };
}
afterEach(async () => {
  await killFixtureProcesses();
  for (const f of fixtures.splice(0)) f.cleanup();
});

describe('separate local audit sink and checkpoint processes', () => {
  it('keeps load read-only and refuses unsigned checkpoint updates on the CAS route', async () => {
    const s = setup();
    const anchor = await s.start({ ...s.anchorConfig, bootstrap: true });
    const next = s.a.signed({ ...s.a.genesis.claims, sequence: 1, hash: 'a'.repeat(64) });
    const change = { expected: s.a.genesis.claims, next };
    const send = (route: string, body: unknown) => post(anchor.url + route, body, unlimited);
    expect(await send('/load', change)).toEqual(s.a.genesis);
    await expect(
      send('/cas', { ...change, next: { ...next, signature: 'invalid-signature' } }),
    ).rejects.toThrow('Audit storage unavailable');
    expect(await send('/load', {})).toEqual(s.a.genesis);
    expect(await send('/cas', change)).toBe(true);
    expect(await send('/load', {})).toEqual(next);
  });

  it('gates real benign effects and retains verifiable secret-free metadata across process/disk reopen', async () => {
    const s = setup();
    let sink = await s.start({ ...s.sinkConfig, bootstrap: true });
    let anchor = await s.start({ ...s.anchorConfig, bootstrap: true });
    let audit = s.makeAudit(sink.url, anchor.url);
    let broker = s.makeBroker(audit);
    const request = s.f.request({
      operation: {
        ...s.f.request().operation,
        parameters: { password: 'SECRET_CANARY_PARAMETER' },
      },
    });
    await broker.apply(s.f.call(request));
    expect(s.execute).toHaveBeenCalledTimes(1);
    broker.close();
    await sink.stop();
    await anchor.stop();
    sink = await s.start(s.sinkConfig);
    anchor = await s.start(s.anchorConfig);
    audit = s.makeAudit(sink.url, anchor.url);
    broker = s.makeBroker(audit);
    await broker.apply(s.f.call(s.f.request()));
    expect(s.execute).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(s.f.directory, 'benign-effect.txt'), 'utf8')).toBe('effect\neffect\n');
    const p = ports(sink.url, anchor.url);
    const head = await p.anchor.load(unlimited);
    const page = await p.sink.read(s.a.genesis.claims, unlimited);
    expect(head.claims.sequence).toBe(4);
    verifyOrganizationAudit(page.entries, s.a.genesis, head, s.a.signer.publicKey, s.a.stream);
    expect(JSON.stringify(page)).not.toContain('SECRET_CANARY');
  });

  it('recovers an actual HTTP persistence/anchor gap without executing or releasing the held operation', async () => {
    const s = setup();
    let sink = await s.start({ ...s.sinkConfig, bootstrap: true });
    let anchor = await s.start({ ...s.anchorConfig, bootstrap: true });
    await anchor.ask({ kind: 'reject-cas' }, 'configured');
    // A record that finds an unconfirmed tail looks again until its own timeout.
    async function timeOut(run: Promise<unknown>) {
      await reached(s.f.scheduler.scheduled(5), run);
      s.f.scheduler.advance(1000);
    }
    let audit = s.makeAudit(sink.url, anchor.url);
    const broker = s.makeBroker(audit);
    const request = s.f.request();
    const applied = broker.apply(s.f.call(request));
    await timeOut(applied);
    await expect(applied).rejects.toThrow('outcome-unknown');
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.f.ledger.budgetState('global').held.tokens).toBe(10);
    broker.close();
    await sink.stop();
    await anchor.stop();
    sink = await s.start(s.sinkConfig);
    anchor = await s.start(s.anchorConfig);
    audit = s.makeAudit(sink.url, anchor.url);
    const recorded = audit.record(organizationAuditEvent(s.f.request(), 'dispatch'));
    await timeOut(recorded);
    await expect(recorded).rejects.toThrow('policy-unavailable');
    expect((await audit.recover()).sequence).toBe(1);
    const reopened = s.makeBroker(audit);
    await expect(reopened.apply(s.f.call({ ...request, nonce: 'fresh-proof' }))).rejects.toThrow(
      /outcome-unknown|operation-pending/,
    );
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.f.ledger.budgetState('global').held.tokens).toBe(10);
  });

  it('refuses a restored audit disk when the separate checkpoint disk retains newer history', async () => {
    const s = setup();
    let sink = await s.start({ ...s.sinkConfig, bootstrap: true });
    const anchor = await s.start({ ...s.anchorConfig, bootstrap: true });
    let audit = s.makeAudit(sink.url, anchor.url);
    await audit.record(organizationAuditEvent(s.f.request(), 'dispatch'));
    await sink.stop();
    const snapshot = join(s.f.directory, 'audit-earlier.sqlite');
    copyFileSync(s.sinkConfig.path, snapshot);
    sink = await s.start(s.sinkConfig);
    audit = s.makeAudit(sink.url, anchor.url);
    await audit.record(organizationAuditEvent(s.f.request(), 'complete'));
    await sink.stop();
    copyFileSync(snapshot, s.sinkConfig.path);
    sink = await s.start(s.sinkConfig);
    audit = s.makeAudit(sink.url, anchor.url);
    await expect(s.makeBroker(audit).apply(s.f.call(s.f.request()))).rejects.toThrow(
      'outcome-unknown',
    );
    expect(s.execute).not.toHaveBeenCalled();
    const p = ports(sink.url, anchor.url);
    expect((await p.anchor.load(unlimited)).claims.sequence).toBe(2);
    expect(s.f.ledger.budgetState('global').held.tokens).toBe(10);
  });

  it('permits two concurrent broker effects through the same separate audit services', async () => {
    const s = setup();
    const sink = await s.start({ ...s.sinkConfig, bootstrap: true });
    const anchor = await s.start({ ...s.anchorConfig, bootstrap: true });
    // How often a writer finds the other one unconfirmed is up to the stores. Each pause, at most 50 ms,
    // ends in the next turn without moving the clock, so no number of them reaches a deadline.
    const scheduler: IOrganizationScheduler = {
      ...s.f.scheduler,
      schedule: (callback, delayMs) => {
        if (delayMs > 50) return s.f.scheduler.schedule(callback, delayMs);
        const turn = setImmediate(callback);
        return () => clearImmediate(turn);
      },
    };
    const first = s.makeBroker(s.makeAudit(sink.url, anchor.url, scheduler));
    const second = s.makeBroker(s.makeAudit(sink.url, anchor.url, scheduler));
    await Promise.all([
      first.apply(s.f.call(s.f.request())),
      second.apply(s.f.call(s.f.request())),
    ]);
    expect(s.execute).toHaveBeenCalledTimes(2);
    expect(s.f.ledger.budgetState('global').held.tokens).toBe(0);
    const p = ports(sink.url, anchor.url);
    const retained = await p.anchor.load(unlimited);
    const history = await p.sink.read(s.a.genesis.claims, unlimited);
    expect(retained.claims.sequence).toBe(4);
    verifyOrganizationAudit(
      history.entries,
      s.a.genesis,
      retained,
      s.a.signer.publicKey,
      s.a.stream,
    );
  });
});
