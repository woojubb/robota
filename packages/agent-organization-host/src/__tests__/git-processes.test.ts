import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { OrganizationLedger } from '../index.js';
import type { IOrganizationRequest, TOrganizationJson } from '../index.js';
import { fixtureProcess, killFixtureProcesses } from './fixture-process.js';
import { reached } from './fixtures.js';
import { gitFixture } from './git-fixtures.js';

interface IMessage {
  readonly kind: string;
  readonly endpoint?: string;
  readonly status?: number;
  readonly request?: IOrganizationRequest;
  readonly body?: {
    readonly refused?: string;
    readonly receipt?: {
      readonly value: {
        readonly revision: number;
        readonly fence: number;
        readonly value: { readonly oid: string };
      };
    };
  };
}
const fixtures: ReturnType<typeof gitFixture>[] = [];
const reopened: OrganizationLedger[] = [];

async function launch(script: string, directory: string, options: object) {
  const child = await fixtureProcess<IMessage>(script, directory);
  return { child, initialized: await child.ask({ kind: 'initialize', ...options }, 'initialized') };
}
afterEach(async () => {
  await killFixtureProcesses();
  for (const ledger of reopened.splice(0)) ledger.close();
  for (const f of fixtures.splice(0)) f.cleanup();
});

async function setup(hold?: 'before' | 'after') {
  const f = gitFixture();
  fixtures.push(f);
  const { path, ref, gitPath } = f.assetOptions;
  const replica = { options: f.ledgerOptions, now: f.now(), asset: { path, ref, gitPath } };
  const replicas = await Promise.all([
    launch('./git-replica.mjs', f.directory, { ...replica, hold }),
    launch('./git-replica.mjs', f.directory, replica),
  ]);
  const workers = await Promise.all(
    f.actors.map((key, index) =>
      launch('./signed-worker.mjs', f.directory, {
        now: f.now(),
        grant: f.grants[index],
        workerKey: key.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      }),
    ),
  );
  function apply(
    actor: number,
    replica: number,
    operation: string,
    parameters: TOrganizationJson,
    idempotencyKey = randomUUID(),
  ) {
    const req = f.request(actor, operation, parameters);
    const approval =
      operation === 'git.publish'
        ? f.approval({ ...req, operation: { ...req.operation, idempotencyKey } })
        : null;
    return workers[actor]!.child.ask(
      {
        kind: 'apply',
        endpoint: replicas[replica]!.initialized.endpoint,
        operation,
        parameters,
        idempotencyKey,
        approval,
      },
      'result',
    );
  }
  return { ...f, replicas, workers, apply };
}

describe('real worker/broker Git races and cross-store crash recovery', () => {
  it('races two signed workers through independent brokers and prevents a stale actor from publishing over the winner', async () => {
    const f = await setup();
    const leases = await Promise.all([
      f.apply(0, 0, 'state.lease', { expectedRevision: 0, ttlMs: 5000 }),
      f.apply(1, 1, 'state.lease', { expectedRevision: 0, ttlMs: 5000 }),
    ]);
    expect(leases.map((r) => r.status).sort()).toEqual([200, 403]);
    const winner = leases[0]!.status === 200 ? 0 : 1;
    const loser = 1 - winner;
    const fence = leases[winner]!.body!.receipt!.value.fence;
    const parameters = {
      expectedRevision: 0,
      fence,
      expectedOid: f.initial,
      candidateOid: f.first,
    };
    const published = await f.apply(winner, winner, 'git.publish', parameters);
    expect(published.status, `refused: ${published.body?.refused ?? 'no reason'}`).toBe(200);
    const oid = published.body!.receipt!.value.value.oid;
    expect(
      (await f.apply(loser, loser, 'git.publish', { ...parameters, candidateOid: f.second }))
        .status,
    ).toBe(403);
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(oid);
    expect(f.ledger.budgetState('global').held.timeMs).toBe(0);
  });

  for (const point of ['before', 'after'] as const)
    it(`kills the broker ${point} Git CAS with SQLite transaction still open, reopens disk and never retries blindly`, async () => {
      const f = await setup(point);
      const lease = await f.apply(0, 0, 'state.lease', { expectedRevision: 0, ttlMs: 5000 });
      expect(lease.status).toBe(200);
      const fence = lease.body!.receipt!.value.fence;
      const parameters = {
        expectedRevision: 0,
        fence,
        expectedOid: f.initial,
        candidateOid: f.first,
      };
      const id = randomUUID();
      const replica = f.replicas[0]!.child;
      const held = replica.next('held');
      const pending = f.apply(0, 0, 'git.publish', parameters, id);
      await reached(held, pending);
      await replica.kill();
      const lost = await pending;
      expect(lost.status).toBe(503);
      f.ledger.close();
      const owner = new OrganizationLedger(f.ledgerOptions);
      reopened.push(owner);
      expect(owner.budgetState('global').held.timeMs).toBe(5000);
      expect((await f.apply(0, 1, 'git.publish', parameters, id)).body!.refused).toBe(
        'operation-pending',
      );
      const tip = f.git(['rev-parse', 'refs/heads/work']);
      if (point === 'before') {
        expect(tip).toBe(f.initial);
        expect(() => owner.reconcileGitPublication(lost.request!, f.asset)).toThrow(
          'outcome-unknown',
        );
        expect(owner.budgetState('global').held.timeMs).toBe(5000);
      } else {
        expect(tip).not.toBe(f.initial);
        owner.revokeGrant(lost.request!.grantId);
        owner.stopTask('company', 'task');
        const receipt = owner.reconcileGitPublication(lost.request!, f.asset);
        expect(receipt.value).toEqual({ revision: 1, value: { oid: tip } });
        expect(receipt.usage.timeMs).toBe(5000);
        expect(owner.reconcileGitPublication(lost.request!, f.asset)).toEqual(receipt);
        expect(owner.budgetState('global').held.timeMs).toBe(0);
        expect(() => owner.authenticate(f.call(lost.request!).request)).toThrow('revoked');
        expect(f.git(['rev-list', '--count', 'refs/heads/work'])).toBe('3');
      }
    });
});
