/**
 * Test doubles for what this package provides: a keyring made once per test file, an in-memory
 * store that follows the file store's write rules, a workspace-root broker run in a child process,
 * a directory short enough for supervised runtimes to register in, and a control endpoint that answers
 * as the test says. A host that seals with this package, asks its broker or runs its runtimes tests
 * against the same doubles instead of keeping its own copy.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';

import { createKeyring, serializeKeyring, type IKeyring } from '@robota-sdk/agent-keyring';

import { KeyringStoreError } from './keyring-store.js';
import { claimWorkspaceRootBroker } from './workspace-root-broker-process.js';
import { requestWorkspaceRootBroker } from './workspace-root-broker.js';

import type { IKeyringFileState, IKeyringStore, TKeyringLoadResult } from './keyring-store.js';
import type {
  IWorkspaceRootBrokerStart,
  TWorkspaceRootBrokerLauncher,
} from './workspace-root-broker-process.js';
import type {
  TWorkspaceRootBrokerRequest,
  TWorkspaceRootBrokerResponse,
} from './workspace-root-broker.js';

export { replyOf, startControlEndpoint, writeRegistration } from './testing/control-endpoint.js';
export type {
  IControlEndpoint,
  IControlEndpointOptions,
  TControlAnswer,
} from './testing/control-endpoint.js';
export { createSupervisedTestRoot } from './testing-supervised-root.js';
export type { ISupervisedTestRoot } from './testing-supervised-root.js';

export const FIXTURE_PASSPHRASE = 'correct horse battery staple';
export const OTHER_PASSPHRASE = 'a different long passphrase';

export interface IFixtureKeyring {
  readonly keyring: IKeyring;
  readonly recoveryKey: string;
}

let fixture: Promise<IFixtureKeyring> | undefined;

/** One keyring per test file: key derivation costs ~150 ms, and nothing here mutates it. */
export function fixtureKeyring(): Promise<IFixtureKeyring> {
  fixture ??= createKeyring({ passphrase: FIXTURE_PASSPHRASE }).then(
    ({ keyring, recoveryKey, unlocked }) => {
      unlocked.lock();
      return { keyring, recoveryKey };
    },
  );
  return fixture;
}

export interface IMemoryKeyringStore extends IKeyringStore {
  readonly saves: IKeyring[];
  current(): IKeyring | undefined;
  /** Replace what is "on disk" without going through `save`, as an attacker with write access would. */
  tamper(keyring: IKeyring): void;
  failSaves(error: Error): void;
}

/** The file store's write rules in memory: `create` only where there is none, `save` only over `expected`. */
export function createMemoryKeyringStore(initial?: IKeyring): IMemoryKeyringStore {
  const path = '/memory/secure/keyring.json';
  let stored = initial;
  let failure: Error | undefined;
  const saves: IKeyring[] = [];
  const write = (keyring: IKeyring): void => {
    if (failure !== undefined) throw failure;
    stored = keyring;
    saves.push(keyring);
  };
  return {
    path,
    saves,
    current: () => stored,
    tamper: (keyring) => {
      stored = keyring;
    },
    failSaves: (error) => {
      failure = error;
    },
    load: (): TKeyringLoadResult =>
      stored === undefined ? { status: 'missing' } : { status: 'present', keyring: stored },
    create: (keyring) => {
      if (stored !== undefined) throw new KeyringStoreError('exists', path);
      write(keyring);
    },
    save: (keyring, expected) => {
      if (stored === undefined || serializeKeyring(stored) !== serializeKeyring(expected)) {
        throw new KeyringStoreError('changed', path);
      }
      write(keyring);
    },
    inspect: (): IKeyringFileState => ({ exists: stored !== undefined }),
  };
}

/** The keyring with its stored sealing public key swapped for another keyring's, as a file writer could. */
export function withSwappedSealingKey(keyring: IKeyring, other: IKeyring): IKeyring {
  return { ...keyring, sealingPublicKey: other.sealingPublicKey };
}

/**
 * How long a broker may stay silent on a test's own requests. A synchronous one blocks the thread the
 * test runs on, so the runner's bound on a hang cannot end it: this is that bound, and no allowance
 * for a slow broker.
 */
export const TEST_BROKER_TIMEOUT_MS = 120_000;

/** What a test asks a broker itself, under that limit. */
export const askTestBroker = (
  endpoint: string,
  request: TWorkspaceRootBrokerRequest,
): Promise<TWorkspaceRootBrokerResponse> =>
  requestWorkspaceRootBroker(endpoint, request, undefined, { timeoutMs: TEST_BROKER_TIMEOUT_MS });

export interface ITestBrokerProcess {
  /** Ends the process; settles once it is gone. */
  close(): Promise<void>;
  /** Settles once the process is gone, whoever ended it. */
  readonly exited: Promise<void>;
}

/**
 * Runs a workspace-root broker in another process, so a synchronous project operation, which blocks
 * the event loop of the process that asks, can reach it. `argv` is everything after the Node
 * executable: the program that starts the broker and sends `ready` over its IPC channel. The host
 * names its own launcher, so this package never knows a product entry point. A start has no time
 * bound of its own: it follows the child's `ready` or its end.
 */
export async function startTestBrokerProcess(argv: readonly string[]): Promise<ITestBrokerProcess> {
  const child = spawn(process.execPath, [...argv], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  // `close` rather than `exit`: by then everything the broker said about its end has been read.
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const close = (): Promise<void> => {
    child.kill('SIGTERM');
    return exited;
  };
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('message', (message) =>
        message === 'ready' ? resolve() : reject(new Error(`Broker did not start: ${stderr}`)),
      );
      child.once('error', reject);
      void exited.then(() => reject(new Error(`Broker exited: ${stderr}`)));
    });
  } catch (error) {
    if (child.pid !== undefined) await close();
    throw error;
  }
  return { exited, close };
}

/**
 * Runs the broker of a product state before the product needs it, so the product's own start attaches
 * to it instead of launching a detached one that nobody follows. `close` also removes the broker's
 * directory.
 */
export async function startTestWorkspaceRootBroker(
  start: IWorkspaceRootBrokerStart,
  launcher: TWorkspaceRootBrokerLauncher,
): Promise<ITestBrokerProcess> {
  const serve = claimWorkspaceRootBroker(start);
  const { exited, close } = await startTestBrokerProcess(launcher(serve).args);
  return {
    exited,
    close: async () => {
      await close();
      rmSync(serve.lockDirectory, { recursive: true, force: true });
    },
  };
}
