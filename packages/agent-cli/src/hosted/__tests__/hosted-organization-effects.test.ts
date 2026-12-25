import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { organizationGatewayFixture } from './organization-gateway-fixture.js';

function worker(origin: string, token: string) {
  const child = spawn(process.execPath, ['-e', `
process.on('message', async ({ origin, token, key }) => {
  try {
    const response = await fetch(origin + '/v1/chat/completions', { method: 'POST', headers: {
      authorization: 'Bearer ' + token, 'content-type': 'application/json', 'idempotency-key': key,
    }, body: JSON.stringify({ model: 'pinned-model', stream: false, messages: [{ role: 'user', content: 'same effect' }] }) });
    process.send({ status: response.status, body: await response.text() });
  } catch { process.send({ status: 0, body: 'connection withdrawn' }); }
});
process.send({ ready: true });
`], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  onTestFinished(() => stop(child));
  const ready = new Promise<void>((resolve) => child.once('message', () => resolve()));
  return { child, async call(key = 'duplicate') {
    await ready;
    const result = new Promise<{ status: number; body: string }>((resolve) => child.once('message', (message) => resolve(message as { status: number; body: string })));
    child.send({ origin, token, key }); return result;
  } };
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => child.once('exit', () => resolve())); child.kill('SIGKILL'); await stopped;
}

function workerProbe(
  fixture: Awaited<ReturnType<typeof organizationGatewayFixture>>,
  signal?: AbortSignal,
) {
  return fetch(`${fixture.origin}/worker`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal,
    body: JSON.stringify({
      version: 3,
      identity: fixture.config.identity,
      role: 'worker',
      resource: fixture.config.worker.resource,
      nonce: 'worker-probe',
      epoch: fixture.config.epoch,
      snapshot: fixture.config.snapshot,
      limits: fixture.config.limits,
    }),
  });
}

// The owner stores of hosted execution are proven from the POSIX owner and mode; Windows has neither.
const hostedIt = it.skipIf(process.platform === 'win32');

hostedIt('rejects malformed model requests before consulting hosted inventory', async () => {
  const f = await organizationGatewayFixture();
  try {
    const response = await fetch(`${f.origin}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${f.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'pinned-model', messages: [] }),
    });
    expect(response.status).toBe(403);
    expect(f.inventoryListCount()).toBe(0);
    expect(f.upstreamCalls).toHaveLength(0);
  } finally { await f.close(); }
});

hostedIt('sweeps once in each policy interval until it is closed', async () => {
  const f = await organizationGatewayFixture();
  const sweep = vi.spyOn(f.control, 'sweep');
  try {
    f.advance(99); expect(sweep).not.toHaveBeenCalled();
    f.advance(1); expect(sweep).toHaveBeenCalledTimes(1);
    f.advance(200); expect(sweep).toHaveBeenCalledTimes(3);
  } finally { await f.close(); }
  sweep.mockClear();
  f.advance(1000); expect(sweep).not.toHaveBeenCalled();
});

hostedIt('gives a provider ten seconds to list its workers', async () => {
  const f = await organizationGatewayFixture({ blockInventory: true });
  try {
    const admission = f.control.admit({ resource: f.config.worker.resource, grantId: f.owner.grant.id, identity: f.config.identity, epoch: f.config.epoch });
    let ended = false;
    const refused = expect(admission.finally(() => { ended = true; })).rejects.toThrow('timed out');
    await f.inventoryStart;
    f.advance(9_999); await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    f.advance(1); await refused;
  } finally { f.releaseInventory(); await f.close(); }
});

hostedIt('drops a request whose body does not arrive in thirty seconds', async () => {
  const f = await organizationGatewayFixture();
  try {
    const request = httpRequest(`${f.origin}/worker`, { method: 'POST', headers: { 'content-type': 'application/json', expect: '100-continue' } });
    request.flushHeaders();
    // The gateway holds the request by the time its server says to go on.
    await once(request, 'continue');
    const dropped = once(request, 'error');
    f.advance(30_000); await dropped;
  } finally { await f.close(); }
});

hostedIt('shares one hosted admission while concurrent requests wait on inventory', async () => {
  const f = await organizationGatewayFixture({ blockInventory: true });
  const admit = vi.spyOn(f.control, 'admit');
  try {
    const first = workerProbe(f);
    await f.inventoryStart;
    const second = workerProbe(f);
    await f.secondWorker;
    expect(admit).toHaveBeenCalledTimes(1);
    f.releaseInventory();
    const responses = await Promise.all([first, second]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(admit).toHaveBeenCalledTimes(1);
  } finally {
    f.releaseInventory();
    await f.close();
  }
});

hostedIt('keeps shared admission available when the first waiter disconnects', async () => {
  const f = await organizationGatewayFixture({ blockInventory: true });
  const admit = vi.spyOn(f.control, 'admit');
  const controller = new AbortController();
  try {
    const first = workerProbe(f, controller.signal);
    await f.inventoryStart;
    controller.abort();
    await expect(first).rejects.toThrow();
    const second = workerProbe(f);
    await f.secondWorker;
    expect(admit).toHaveBeenCalledTimes(1);
    f.releaseInventory();
    expect((await second).status).toBe(200);
    expect(admit).toHaveBeenCalledTimes(1);
  } finally {
    f.releaseInventory();
    await f.close();
  }
});

hostedIt('observes a rejected shared admission after every waiter disconnects', async () => {
  const f = await organizationGatewayFixture({ blockInventory: true, rejectAdmission: true });
  const controller = new AbortController();
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown): void => { unhandled.push(error); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const request = workerProbe(f, controller.signal);
    await f.inventoryStart;
    controller.abort();
    await expect(request).rejects.toThrow();
    f.releaseInventory();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
    f.releaseInventory();
    await f.close();
  }
});

hostedIt('two real worker processes race one company operation and retry its durable receipt without another upstream effect', async () => {
  const f = await organizationGatewayFixture(); f.setMode('pending');
  const first = worker(f.origin, f.token); const second = worker(f.origin, f.token);
  try {
    const pending = first.call(); await f.dispatch;
    const refused = await second.call();
    expect(refused.status).toBe(403); expect(refused.body).toContain('operation-pending');
    f.release(); const completed = await pending;
    expect(completed.status).toBe(200);
    const retried = await second.call();
    expect(retried).toEqual(completed);
    expect(f.upstreamCalls).toHaveLength(1);
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).spent.tokens).toBe(2);
  } finally { await Promise.all([stop(first.child), stop(second.child)]); await f.close(); }
});

hostedIt('an unsupported-idempotency provider losing acknowledgement keeps the hold and routes reconciliation to its owner', async () => {
  const f = await organizationGatewayFixture({ idempotency: false }); f.setMode('lost-ack');
  try {
    const first = await f.call(); expect(first.status).toBe(503); await first.body?.cancel();
    const retry = await f.call(); expect(retry.status).toBe(503); expect(await retry.text()).toContain('outcome-unknown');
    expect(f.upstreamCalls).toHaveLength(1); expect(f.upstreamCalls[0]!.key).toBeUndefined();
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).held.tokens).toBe(10);
    const incident = f.incidents.find((event) => event.kind === 'unknown-effect');
    expect(incident?.resources).toEqual(['model']); expect(incident?.operationDigest).toMatch(/^[a-f0-9]{64}$/u);
    const request = await f.payloads.operation(f.owner.grant.id, incident!.operationDigest!);
    await f.control.stopGrant(f.owner.grant.id);
    const confirmed = await f.control.reconcileExternalOperation(request, { confirm: async (digest) => {
      expect(digest).toBe(incident!.operationDigest);
      return { assetOwnerConfirmed: true };
    } });
    expect(confirmed.usage.tokens).toBe(10);
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).held.tokens).toBe(0);
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).spent.tokens).toBe(10);
    expect(() => f.owner.ledger.currentGrant(f.owner.grant.id)).toThrow(/revoked/u);
  } finally { await f.close(); }
});

hostedIt('worker crash after dispatch retains the reservation and another worker cannot retry the uncertain effect', async () => {
  const f = await organizationGatewayFixture(); f.setMode('pending');
  const first = worker(f.origin, f.token); const second = worker(f.origin, f.token);
  try {
    void first.call(); await f.dispatch; await stop(first.child);
    await f.unknown;
    const retry = await second.call(); expect(retry.status).toBe(503); expect(retry.body).toContain('outcome-unknown');
    expect(f.upstreamCalls).toHaveLength(1);
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).held.tokens).toBe(10);
  } finally { await Promise.all([stop(first.child), stop(second.child)]); await f.close(); }
});

hostedIt('owner withdrawal destroys the active client connection and withholds later admission', async () => {
  const f = await organizationGatewayFixture(); f.setMode('pending');
  const active = worker(f.origin, f.token);
  try {
    const pending = active.call(); await f.dispatch;
    await f.control.stopGrant(f.owner.grant.id);
    expect((await pending).status).toBe(0);
    expect(f.terminations).toEqual([f.config.worker.resource]);
    const refused = await f.call('after-stop'); expect(refused.status).toBe(403); await refused.body?.cancel();
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).held.tokens).toBe(10);
  } finally { await stop(active.child); await f.close(); }
});

hostedIt('input plus maximum output exceeding the reserved budget refuses before provider generation', async () => {
  const f = await organizationGatewayFixture(); f.setInputTokens(9);
  try {
    const response = await f.call(); expect(response.status).toBe(403); expect(await response.text()).toContain('budget-exhausted');
    expect(f.upstreamCalls).toHaveLength(0);
    expect(f.owner.ledger.budgetState('grant', f.owner.grant.id).held.tokens).toBe(0);
    expect(f.a.entries.map((entry) => entry.event.phase)).toEqual(['dispatch', 'refused']);
  } finally { await f.close(); }
});
