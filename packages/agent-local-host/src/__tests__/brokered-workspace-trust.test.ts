// @runs-on win32 (and Linux): the broker is asked through a native pipe there and a socket elsewhere.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import {
  WorkspaceAuthorityRequiredError,
  getWorkspaceProjectReader,
  getWorkspaceProjectStateStorage,
} from '@robota-sdk/agent-framework';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BrokeredWorkspaceTrustService,
  brokeredAppend,
  brokeredDirectoryRemoval,
} from '../brokered-workspace-trust.js';
import { TEST_BROKER_TIMEOUT_MS, startTestWorkspaceRootBroker } from '../testing.js';
import { ensureWorkspaceRootBroker } from '../workspace-root-broker-process.js';
import { requestWorkspaceRootBroker } from '../workspace-root-broker.js';
import { fixtureBrokerLauncher, neverLaunch, testProductState } from './helpers/fixture-broker.js';

// The real function, with what each request was given on record.
vi.mock('../workspace-root-broker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-root-broker.js')>();
  return { ...actual, requestWorkspaceRootBroker: vi.fn(actual.requestWorkspaceRootBroker) };
});

const staleBrokerMessage = (operation: string): string =>
  `The stand-in broker is older than the host and cannot ${operation}.`;

/** The service over the broker a test started: no launch is needed, so launching is a failure. */
function createService(state: ReturnType<typeof testProductState>): Promise<BrokeredWorkspaceTrustService> {
  return BrokeredWorkspaceTrustService.create({
    projectStateDirectories: state.projectStateDirectories,
    ensureBroker: () => ensureWorkspaceRootBroker({ ...state, requestTimeoutMs: TEST_BROKER_TIMEOUT_MS }, neverLaunch),
    staleBrokerMessage,
    requestTimeoutMs: TEST_BROKER_TIMEOUT_MS,
  });
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('brokered CLI workspace trust', () => {
  it('rejects an invalid request limit before starting the broker', async () => {
    const ensureBroker = vi.fn(async () => 'unused');
    await expect(BrokeredWorkspaceTrustService.create({
      projectStateDirectories: testProductState('unused').projectStateDirectories,
      ensureBroker,
      staleBrokerMessage,
      requestTimeoutMs: NaN,
    })).rejects.toThrow('requestTimeoutMs');
    expect(ensureBroker).not.toHaveBeenCalled();
  });

  it('retains approval across clients, refuses a swapped root, and forgets live trust on restart', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'brokered-cli-trust-'));
    const home = join(parent, 'home');
    const root = join(parent, 'root');
    const outside = join(parent, 'outside');
    mkdirSync(home);
    mkdirSync(root);
    mkdirSync(outside);
    execFileSync('git', ['init', '--quiet', root]);
    writeFileSync(join(root, 'approved.txt'), 'A');
    writeFileSync(join(outside, 'outside.txt'), 'B');
    const product = testProductState(home);
    let broker = await startTestWorkspaceRootBroker(product, fixtureBrokerLauncher);
    cleanups.push(async () => {
      await broker.close();
      rmSync(parent, { recursive: true, force: true });
    });

    const first = await createService(product);
    expect(await first.inspect(root)).toMatchObject({ status: 'restricted', trustState: 'untrusted' });
    const candidate = await first.prepare(root);
    const access = await first.grant(root, candidate);
    expect(access.status).toBe('trusted');
    if (access.status !== 'trusted') return;
    const reader = getWorkspaceProjectReader(access.authority);
    expect(reader.readText('approved.txt', 'broker test')).toBe('A');
    const second = await createService(product);
    expect(await second.inspect(root)).toMatchObject({ status: 'trusted' });

    const parked = join(parent, 'parked');
    renameSync(root, parked);
    renameSync(outside, root);
    expect(() => reader.readText('outside.txt', 'broker test')).toThrow();
    expect(await second.inspect(root)).toMatchObject({ status: 'restricted' });
    renameSync(root, outside);
    renameSync(parked, root);
    expect(reader.readText('approved.txt', 'broker test')).toBe('A');

    await broker.close();
    broker = await startTestWorkspaceRootBroker(product, fixtureBrokerLauncher);
    expect(await (await createService(product)).inspect(root))
      .toMatchObject({ status: 'restricted', trustState: 'untrusted' });
    expect(() => reader.readText('approved.txt', 'broker test')).toThrow();
    first.close();
    second.close();
  });

  it('lets the broker be silent for as long as its caller says, whatever it asks', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'brokered-cli-limit-'));
    const home = join(parent, 'home');
    const root = join(parent, 'root');
    mkdirSync(home);
    execFileSync('git', ['init', '--quiet', root]);
    writeFileSync(join(root, 'approved.txt'), 'A');
    const product = testProductState(home);
    const broker = await startTestWorkspaceRootBroker(product, fixtureBrokerLauncher);
    cleanups.push(async () => {
      await broker.close();
      rmSync(parent, { recursive: true, force: true });
    });
    const asked = vi.mocked(requestWorkspaceRootBroker).mockClear().mock.calls;
    // What a synchronous project operation asks goes through the thread that waits for the answer.
    const askedSynchronously = vi.spyOn(Worker.prototype, 'postMessage').mock.calls;

    const service = await createService(product);
    await service.release(await service.prepare(root));
    const access = await service.grant(root, await service.prepare(root));
    if (access.status !== 'trusted') throw new Error('expected a trusted root');
    expect(getWorkspaceProjectReader(access.authority).readText('approved.txt', 'broker test')).toBe('A');
    await service.revoke(root);
    service.close();

    expect(new Set(asked.map(([, request]) => request.op)))
      .toEqual(new Set(['ping', 'prepare', 'release', 'inspect', 'approve', 'revoke']));
    expect(new Set(asked.map(([, , , options]) => options?.timeoutMs))).toEqual(new Set([TEST_BROKER_TIMEOUT_MS]));
    expect(new Set(askedSynchronously.map(([message]) => (message as { timeoutMs?: number }).timeoutMs)))
      .toEqual(new Set([TEST_BROKER_TIMEOUT_MS]));
  });
});

// Project state is written through a held directory object, which this host offers on Linux alone.
describe.skipIf(process.platform !== 'linux')('brokered CLI project state', () => {
  /** A project this product state approved through a live broker, and the state storage it was given. */
  async function approvedProject(prefix: string) {
    const parent = mkdtempSync(join(tmpdir(), prefix));
    const home = join(parent, 'home');
    const root = join(parent, 'root');
    mkdirSync(home);
    mkdirSync(root);
    execFileSync('git', ['init', '--quiet', root]);
    const product = testProductState(home);
    const broker = await startTestWorkspaceRootBroker(product, fixtureBrokerLauncher);
    const service = await createService(product);
    cleanups.push(async () => {
      service.close();
      await broker.close();
      rmSync(parent, { recursive: true, force: true });
    });
    const access = await service.grant(root, await service.prepare(root));
    if (access.status !== 'trusted') throw new Error('expected a trusted root');
    const state = getWorkspaceProjectStateStorage(access.authority, 'memory');
    return { parent, root, product, state };
  }

  it('writes state through the approved root only while its name still opens that same object', async () => {
    const { parent, root, state } = await approvedProject('brokered-cli-state-');
    state.writeText('probe.txt', 'retained', 'broker test');
    expect(state.readText('probe.txt', 'broker test')).toBe('retained');

    renameSync(root, join(parent, 'parked'));
    mkdirSync(root);
    writeFileSync(join(root, 'outside.txt'), 'B');
    expect(() => state.writeText('outside.txt', 'B', 'broker test')).toThrow();
  });

  it('hands the framework a writer lease and directory claims that the broker holds', async () => {
    const { state } = await approvedProject('brokered-cli-lease-');

    expect(state.claimDirectory?.('checkpoints/one', 'lease test')).toBe(true);
    expect(state.claimDirectory?.('checkpoints/one', 'lease test')).toBe(false);

    const lease = state.acquireWriter?.('session_1/.writer', 'lease test');
    expect(lease?.holds()).toBe(true);
    expect(state.acquireWriter?.('session_1/.writer', 'lease test')).toBeUndefined();
    expect(lease?.withGuard(() => 'ran')).toEqual({ status: 'ran', value: 'ran' });

    lease?.release();
    expect(lease?.holds()).toBe(false);
    expect(lease?.withGuard(() => 'never')).toEqual({ status: 'lost' });
    lease?.release();
    const again = state.acquireWriter?.('session_1/.writer', 'lease test');
    expect(again?.holds()).toBe(true);
    again?.release();
  });

  it('removes directories and appends without creating through the broker', async () => {
    const { root, product, state } = await approvedProject('brokered-cli-removal-');
    const onDisk = join(root, product.projectStateDirectories.memory);

    state.writeText('tree/one/file.txt', 'file', 'removal test');
    state.writeText('tree/two.txt', 'two', 'removal test');
    expect(state.removeDirectory?.('tree', 'removal test', { maxEntries: 1 })).toEqual({
      status: 'partial',
      reason: 'budget',
    });
    expect(state.removeDirectory?.('tree', 'removal test')).toEqual({ status: 'removed' });
    expect(existsSync(join(onDisk, 'tree'))).toBe(false);
    expect(state.removeDirectory?.('tree', 'removal test')).toEqual({ status: 'absent' });
    expect(() => state.removeDirectory?.('tree', 'removal test', { maxMs: 0.5 })).toThrow(
      /positive whole number/u,
    );

    expect(state.appendText('gone/run.jsonl', 'late\n', 'removal test', { create: false })).toBe(
      false,
    );
    expect(existsSync(join(onDisk, 'gone'))).toBe(false);
    expect(state.appendText('kept/run.jsonl', 'one\n', 'removal test')).toBe(true);
    expect(state.appendText('kept/run.jsonl', 'two\n', 'removal test', { create: false })).toBe(
      true,
    );
    expect(readFileSync(join(onDisk, 'kept', 'run.jsonl'), 'utf8')).toBe('one\ntwo\n');
  });
});

describe('brokered removal and append answers', () => {
  const removal = (response: Parameters<typeof brokeredDirectoryRemoval>[0]) =>
    brokeredDirectoryRemoval(response, staleBrokerMessage);
  const append = (response: Parameters<typeof brokeredAppend>[0], create: boolean) =>
    brokeredAppend(response, create, staleBrokerMessage);

  it('maps the broker answers and refuses anything else', () => {
    expect(removal({ status: 'mutation', value: 'removed' })).toEqual({
      status: 'removed',
    });
    expect(removal({ status: 'mutation', value: 'absent' })).toEqual({
      status: 'absent',
    });
    expect(removal({ status: 'mutation', value: 'partial-budget' })).toEqual({
      status: 'partial',
      reason: 'budget',
    });
    expect(removal({ status: 'mutation', value: 'partial-concurrent' })).toEqual({
      status: 'partial',
      reason: 'concurrent',
    });
    expect(() => removal({ status: 'mutation', value: true })).toThrow(
      /invalid removal/u,
    );
    expect(() => removal({ status: 'mutation' })).toThrow(/invalid removal/u);
    expect(() =>
      removal({ status: 'refused', reason: 'write-outcome-unknown' }),
    ).toThrow(/write-outcome-unknown/u);

    expect(append({ status: 'mutation', value: false }, false)).toBe(false);
    expect(append({ status: 'mutation', value: true }, false)).toBe(true);
    expect(() => append({ status: 'mutation' }, false)).toThrow(/invalid append/u);
    expect(append({ status: 'mutation', value: true }, true)).toBe(true);
    expect(append({ status: 'mutation' }, true)).toBe(true);
    expect(() => append({ status: 'mutation', value: false }, true)).toThrow(
      /invalid append/u,
    );
    expect(() => append({ status: 'refused', reason: 'unknown-lease' }, true)).toThrow(
      /unknown-lease/u,
    );
  });

  it('tells the person what the host says about a broker too old for the new operations', () => {
    const old = { status: 'refused', reason: 'malformed' } as const;
    expect(() => removal(old)).toThrow(WorkspaceAuthorityRequiredError);
    expect(() => removal(old)).toThrow(staleBrokerMessage('remove directories'));
    expect(() => append(old, false)).toThrow(staleBrokerMessage('append without creating'));
    expect(() => append(old, true)).toThrow(
      /^The live workspace broker refused the operation \(malformed\)\.$/u,
    );
  });
});
