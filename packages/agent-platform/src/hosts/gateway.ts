import type { IConnectionKind } from '../domain/capability.js';
import type { TAssets } from '../adapters/transport/assets.js';
import { createGateway } from '../adapters/transport/gateway.js';
import { KeyAuthenticator } from '../application/authenticator.js';
import { CapabilityRegistry } from '../application/capabilities/registry.js';
import type {
  IAuthenticator,
  IAuthorizer,
  ISessions,
  ICapabilityOffer,
  IRunDispatcher,
  TDefer,
  TReportError,
} from '../application/ports.js';
import { RunService } from '../application/run-service.js';
import type {
  IAccounts,
  IBackup,
  IDirectory,
  IKeyring,
  IRunEvents,
  IRunIntake,
  IRunRecovery,
  IWebhooks,
} from '../application/services.js';
import { createSweeper, type ISweeper } from '../application/sweeper.js';
import type { TClock } from '../kernel/clock.js';
import { consoleAssets } from './console.js';

/** What every gateway composition shares. */
export interface IGatewayOptions {
  capabilities: ICapabilityOffer[];
  /** The kinds of connection projects may define, such as MCP servers; none when absent. */
  connectionKinds?: readonly IConnectionKind[];
  dispatcher: IRunDispatcher;
  /** For the default key authenticator; pass `authenticator` to bring your own sign-in instead. */
  operatorTokens?: readonly string[];
  /** Signs account sessions for the default authenticator (at least 32 characters); without it no one signs in. */
  sessionSecret?: string;
  authenticator?: IAuthenticator;
  /**
   * Browser sign-in for a custom authenticator, which must then accept the session cookie it names and
   * refuse a cookie-carried state change from another origin; the default authenticator does both.
   * `null` offers no sign-in, and the default authenticator then ignores session cookies: for a host
   * that serves machines only.
   */
  sessions?: ISessions | null;
  authorizer?: IAuthorizer;
  /** The embedded console by default; `null` serves none. */
  assets?: TAssets | null;
  consoleTitle?: string;
  /** Where the console's guides tell machines to call, when the API answers on another host. */
  consoleApiUrl?: string;
  basePath?: string;
  routes?: { management?: boolean; runs?: boolean };
  maxBodyBytes?: number;
  /** Sweep, rate-limited, on run traffic; turn it off where a timer or cron trigger sweeps. Default on. */
  sweepOnTraffic?: boolean;
  defer?: TDefer;
  report?: TReportError;
  clock?: TClock;
}

export interface IGatewayHost {
  fetch(req: Request): Promise<Response>;
  /** For a timer or cron trigger: dispatch lost runs again, settle abandoned ones and retry webhooks. */
  sweep: ISweeper['sweep'];
}

/** Assemble a gateway over services that may be local objects or command clients of a data host. */
export function assembleGateway(
  services: {
    directory: IDirectory;
    intake: IRunIntake;
    recovery: IRunRecovery;
    events: IRunEvents;
    accounts?: IAccounts;
    webhooks?: IWebhooks;
    keyring?: IKeyring;
    backup?: IBackup;
  },
  options: IGatewayOptions,
): IGatewayHost {
  const capabilities = new CapabilityRegistry(options.capabilities);
  const report = options.report;
  const sweeper = createSweeper({
    recovery: services.recovery,
    dispatcher: options.dispatcher,
    ...(services.webhooks ? { webhooks: services.webhooks } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.defer ? { defer: options.defer } : {}),
    ...(report ? { report } : {}),
  });
  const assets =
    options.assets === undefined
      ? consoleAssets({
          ...(options.consoleTitle ? { title: options.consoleTitle } : {}),
          ...(options.consoleApiUrl ? { apiUrl: options.consoleApiUrl } : {}),
        })
      : (options.assets ?? undefined);
  // The default authenticator also signs accounts in; a deployment's own sign-in brings its own.
  const signIn = options.sessions !== null;
  const keys = options.authenticator
    ? undefined
    : new KeyAuthenticator(services.directory, options.operatorTokens ?? [], {
        ...(signIn && services.accounts ? { accounts: services.accounts } : {}),
        ...(signIn && options.sessionSecret ? { sessionSecret: options.sessionSecret } : {}),
      });
  const authenticator = options.authenticator ?? (keys as KeyAuthenticator);
  const sessions = signIn ? (options.sessions ?? keys) : undefined;
  const fetch = createGateway({
    ...(services.accounts ? { accounts: services.accounts } : {}),
    ...(sessions ? { sessions } : {}),
    directory: services.directory,
    intake: services.intake,
    events: services.events,
    ...(services.webhooks ? { webhooks: services.webhooks } : {}),
    ...(services.keyring ? { keyring: services.keyring } : {}),
    ...(services.backup ? { backup: services.backup } : {}),
    runs: new RunService({
      intake: services.intake,
      connections: async (projectId) =>
        (await services.directory.listConnections(projectId)).map(({ name, kind }) => ({
          name,
          kind,
        })),
      capabilities,
      dispatcher: options.dispatcher,
      ...(options.defer ? { defer: options.defer } : {}),
      ...(report ? { report } : {}),
    }),
    capabilities,
    ...(options.connectionKinds ? { connectionKinds: options.connectionKinds } : {}),
    ...(signIn && options.sessionSecret ? { signInSecret: options.sessionSecret } : {}),
    ...(options.consoleTitle ? { clientName: options.consoleTitle } : {}),
    authenticator,
    ...(options.authorizer ? { authorizer: options.authorizer } : {}),
    ...(options.sweepOnTraffic === false ? {} : { sweeper }),
    // A read that touches the data host proves it answers.
    ready: async () => void (await services.events.readEvents(Number.MAX_SAFE_INTEGER, 1)),
    ...(assets ? { assets } : {}),
    ...(report ? { report } : {}),
    ...(options.basePath ? { basePath: options.basePath } : {}),
    ...(options.routes ? { routes: options.routes } : {}),
    ...(options.maxBodyBytes ? { maxBodyBytes: options.maxBodyBytes } : {}),
  });
  return { fetch, sweep: sweeper.sweep };
}
