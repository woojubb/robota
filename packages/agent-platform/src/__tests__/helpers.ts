import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type {
  ICapabilityBinding,
  IDirectoryOptions,
  IMail,
  IMailer,
  IRecordStorage,
  TDefer,
  TReportError,
} from '../application/ports.js';
import type { IMemberCeilings } from '../application/members.js';
import type { IConnectionKind } from '../domain/capability.js';
import { PlatformClient } from '../client/client.js';
import { createStandaloneHost } from '../hosts/standalone.js';
import type { TClock } from '../kernel/clock.js';
import { serveFetch } from '../node/serve.js';
import { textEchoBinding } from './toy.js';

export const OPERATOR = 'operator-token-for-tests';
export const SESSION_SECRET = 'session-secret-for-tests-0123456789abcdef';
/** A keyring of two fixed 32-byte keys, for tests only; `k2` seals. */
export const TEST_KEYRING = `k1:${btoa('a'.repeat(32))},k2:${btoa('b'.repeat(32))}`;

export interface IHarness {
  client: PlatformClient;
  baseUrl: string;
  host: ReturnType<typeof createStandaloneHost>;
  close(): Promise<void>;
}

export async function startHarness(
  options: {
    capabilities?: ICapabilityBinding[];
    connectionKinds?: IConnectionKind[];
    directory?: IDirectoryOptions;
    /** Defaults to the test keyring; `null` leaves the host without one. */
    connectionKeys?: string | null;
    webhookFetch?: typeof fetch;
    resources?: import('../application/resource-usage.js').IResourcePolicy;
    storage?: IRecordStorage;
    clock?: TClock;
    heartbeatMs?: number;
    signUp?: boolean;
    accountMail?: { mailer: IMailer; publicUrl: string };
    clientName?: string;
    assets?: import('../adapters/transport/assets.js').TAssets;
    defer?: TDefer;
    report?: TReportError;
    runRetentionDays?: number;
    memberCeilings?: IMemberCeilings;
  } = {},
): Promise<IHarness> {
  const host = createStandaloneHost({
    capabilities: options.capabilities ?? [textEchoBinding()],
    ...(options.directory ? { directory: options.directory } : {}),
    ...(options.connectionKinds ? { connectionKinds: options.connectionKinds } : {}),
    ...(options.connectionKeys === null
      ? {}
      : { connectionKeys: options.connectionKeys ?? TEST_KEYRING }),
    ...(options.webhookFetch ? { webhookFetch: options.webhookFetch } : {}),
    operatorTokens: [OPERATOR],
    sessionSecret: SESSION_SECRET,
    ...(options.accountMail ? { accountMail: options.accountMail } : {}),
    ...(options.assets ? { assets: options.assets } : {}),
    ...(options.clientName ? { clientName: options.clientName } : {}),
    ...(options.defer ? { defer: options.defer } : {}),
    ...(options.report ? { report: options.report } : {}),
    ...(options.runRetentionDays ? { runRetentionDays: options.runRetentionDays } : {}),
    ...(options.memberCeilings ? { memberCeilings: options.memberCeilings } : {}),
    ...(options.signUp === false ? { accounts: { signUp: false } } : {}),
    ...(options.resources ? { resources: options.resources } : {}),
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.heartbeatMs ? { heartbeatMs: options.heartbeatMs } : {}),
  });
  const server: Server = await serveFetch((req) => host.fetch(req), {
    port: 0,
    bind: '127.0.0.1',
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    client: new PlatformClient({ baseUrl, token: OPERATOR }),
    baseUrl,
    host,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** The work a host hands on through `defer`; `settled` waits for it, and for what it starts in turn. */
export function deferredWork(): { defer: TDefer; settled: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    defer: (work) => void pending.push(work),
    settled: async () => {
      while (pending.length > 0) await Promise.all(pending.splice(0));
    },
  };
}

export const CONSOLE_URL = 'https://console.example';

/** A mailer that keeps what it was given, for tests that read the links. */
export function capturingMailer(): { mailer: IMailer; sent: IMail[] } {
  const sent: IMail[] = [];
  return { sent, mailer: { send: async (mail) => void sent.push(mail) } };
}

/** The token in the last link a mail carries, and which kind of link it is. */
export function linkIn(mail: IMail | undefined): { kind: string; token: string } {
  const found = /#\/(confirm|reset)\/(\S+)/.exec(mail?.text ?? '');
  if (!found) throw new Error('The mail carries no link');
  return { kind: found[1] ?? '', token: found[2] ?? '' };
}
