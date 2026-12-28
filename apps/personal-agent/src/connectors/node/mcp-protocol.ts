/**
 * The Model Context Protocol as a connector protocol: the personal pack's port, implemented with
 * `@robota-sdk/agent-mcp` on this machine.
 *
 * - Credentials are the OAuth tokens that package's sign-in obtains, kept in owner-only files under
 *   the state directory (never in the configuration), refreshed once per credential across
 *   processes, and deleted before a revocation is asked for.
 * - The person signs in in their own browser: `signIn` returns the authorization address and the
 *   sign-in finishes when that browser returns through the consent broker.
 * - Every request goes through the shared egress policy, which refuses loopback, private and
 *   metadata destinations unless the owner named a host.
 * - A connection is opened when first used and kept while the connector is connected.
 */
import { join } from 'node:path';

import {
  MCPAuthenticationError,
  MCPConnectionSupervisor,
  MCPOAuthError,
  createOAuthAuthenticator,
  createStreamableHttpAdapter,
  httpStatusOfMcpFailure,
  isMCPToolVisibleToModel,
  oauthCredentialKey,
  openMcpSession,
  readMCPOAuthCredentialState,
  runMCPOAuthLogin,
  runMCPOAuthLogout,
} from '@robota-sdk/agent-mcp';
import {
  createFileOAuthCredentialStore,
  createFileOAuthRefreshLock,
  createNodeHttpEgress,
  createNodeOAuthNetwork,
} from '@robota-sdk/agent-mcp/node';

import { ConnectorRefusedError } from '../book.js';

import { assertUnsealed } from '../../base/unit/activity.js';

import type {
  IMCPBoundAuthenticator,
  IMCPClientAuthenticator,
  IMCPDiscoveredTool,
  IMCPOAuthAuthenticator,
  IMCPOAuthConfig,
  IMCPTimeouts,
} from '@robota-sdk/agent-mcp';
import type { TEgressLookup } from '@robota-sdk/agent-core/node';
import type { TToolParameters } from '@robota-sdk/agent-core';
import type {
  IConnector,
  IConnectorCallResult,
  IConnectorProtocol,
  IConnectorStatus,
  IConnectorToolInfo,
  IDisconnectOutcome,
  IReplaceTokenHooks,
  IReplaceTokenOutcome,
  ISignIn,
  TConnectorAuth,
  TRevocation,
} from '../types.js';
import type { IConsentBroker } from './consent.js';
import type { IUnitActivity } from '../../base/unit/activity.js';
import type { ITokenStore } from './token-store.js';
import { createFileTokenStore } from './token-store.js';

export interface IMcpConnectorProtocolOptions {
  readonly stateDir: string;
  readonly broker: IConsentBroker;
  /**
   * Once sealed, no credential is refreshed: a refresh that began before it is counted, so the stop's
   * last look sees it, and one that has not begun is refused before it asks the service for anything.
   */
  readonly activity: Pick<IUnitActivity, 'sealed' | 'track'>;
  /** Exact hostnames that may be reached although they are loopback or private; the owner names them. */
  readonly allowedHosts?: readonly string[];
  /** The `https` address of a client metadata document that names this agent, used instead of a registration where the service takes one. */
  readonly clientMetadataUrl?: string;
  /** Owner or test carrier and resolver: every request is still judged against the policy first. */
  readonly fetch?: typeof globalThis.fetch;
  readonly lookup?: TEgressLookup;
  readonly timeouts?: Partial<IMCPTimeouts>;
  /** The clock a credential's lifetime is read against; the machine's own when absent. */
  readonly now?: () => number;
}

const DIRECTORY = 'connector-credentials';
const TOKEN_DIRECTORY = 'connector-tokens';
const CLIENT_NAME = 'Robota personal agent';
const CLIENT_VERSION = '0.1.0';
const RESULT_BLOCK_LIMIT = 24_000;
/** HTTP refusals that say nothing about what was sent: no service at the address, or try again later. */
const NOT_A_REFUSAL: ReadonlySet<number> = new Set([404, 408, 429]);
/** Scope words as RFC 6749 allows them, space separated; anything else is the service's text and is not shown. */
const SCOPE_WORDS = /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/;
const MAX_SCOPE_LENGTH = 512;

const DEFAULT_TIMEOUTS: IMCPTimeouts = {
  startupMs: 15_000,
  perCallMs: 30_000,
  globalDefaultMs: 60_000,
  idleMs: 5 * 60_000,
  toolCallMs: 60_000,
};

interface IRuntime {
  /** The OAuth authenticator; only an `oauth` connector has one. */
  readonly authenticator?: IMCPOAuthAuthenticator;
  supervisor?: MCPConnectionSupervisor;
  signIn?: {
    readonly abort: AbortController;
    readonly announced: Promise<IConnectorStatus>;
    readonly ended: Promise<IConnectorStatus>;
    status: IConnectorStatus;
  };
  /** Why the last sign-in failed, as a fixed word, until the next one starts. */
  failure?: string;
  /** A request was refused for want of a sign-in. */
  needsSignIn: boolean;
}

function authOf(connector: IConnector): TConnectorAuth {
  return connector.auth ?? 'oauth';
}

function oauthConfig(connector: IConnector): IMCPOAuthConfig {
  return {
    ...(connector.oauth?.clientId !== undefined && { clientId: connector.oauth.clientId }),
    ...(connector.oauth?.scopes !== undefined && { scopes: connector.oauth.scopes }),
    ...(connector.oauth?.authorizationParams !== undefined && {
      authorizationParams: connector.oauth.authorizationParams,
    }),
  };
}

function modelTools(items: readonly IMCPDiscoveredTool[]): IConnectorToolInfo[] {
  return items.filter(isMCPToolVisibleToModel).map(mapTool);
}

function mapTool(tool: IMCPDiscoveredTool): IConnectorToolInfo {
  const hints = tool.annotations;
  return {
    name: tool.name,
    ...(tool.description !== undefined && { description: tool.description }),
    inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
    ...(hints !== undefined && {
      hints: {
        ...(hints.readOnlyHint !== undefined && { readOnly: hints.readOnlyHint }),
        ...(hints.destructiveHint !== undefined && { destructive: hints.destructiveHint }),
        ...(hints.idempotentHint !== undefined && { idempotent: hints.idempotentHint }),
        ...(hints.openWorldHint !== undefined && { openWorld: hints.openWorldHint }),
      },
    }),
  };
}

/** What a call returned, as text: the words, and a note for anything that is not words. */
function renderContent(content: readonly unknown[], structured: unknown): string {
  const parts: string[] = [];
  for (const block of content) {
    const record =
      typeof block === 'object' && block !== null ? (block as Record<string, unknown>) : {};
    if (record['type'] === 'text' && typeof record['text'] === 'string') parts.push(record['text']);
    else if (record['type'] === 'resource_link' && typeof record['uri'] === 'string')
      parts.push(`[link: ${record['uri']}]`);
    else parts.push(`[${typeof record['type'] === 'string' ? record['type'] : 'content'} omitted]`);
  }
  if (parts.length === 0 && structured !== undefined) parts.push(JSON.stringify(structured));
  const text = parts.join('\n');
  return text.length > RESULT_BLOCK_LIMIT ? text.slice(0, RESULT_BLOCK_LIMIT) : text;
}

const REVOCATION: Readonly<Record<string, TRevocation>> = {
  revoked: 'revoked',
  partial: 'partial',
  unsupported: 'unsupported',
  failed: 'failed',
  'not-attempted': 'not-attempted',
};

type TConnectorProbe =
  | { readonly ok: true; readonly tools: readonly IConnectorToolInfo[] }
  | { readonly ok: false; readonly reason: 'rejected' | 'unreachable' };

export interface IMcpConnectorProtocol extends IConnectorProtocol {
  /** Discover tools with a temporary credential and leave the live connection untouched. */
  probe(connector: IConnector, token: string | undefined): Promise<TConnectorProbe>;
  /** Called inside the shared settings lock before publishing a new, verified connector. */
  keepProvisionedToken(id: string, token: string): void;
  /** Clear a credential left by an interrupted publication of a still-invisible connector. */
  dropProvisionedToken(id: string): void;
}

export function createMcpConnectorProtocol(
  options: IMcpConnectorProtocolOptions,
): IMcpConnectorProtocol {
  const directory = join(options.stateDir, DIRECTORY);
  const store = createFileOAuthCredentialStore(directory);
  const tokens: ITokenStore = createFileTokenStore(join(options.stateDir, TOKEN_DIRECTORY));
  const refreshLock = createFileOAuthRefreshLock(directory);
  const { activity } = options;
  /**
   * A refresh asks the service for a new token, which replaces the old one for good: it is never
   * begun once the state is sealed, since the credential it wrote could not be flushed, and never
   * cut short either, since a token the service replaced and the agent did not keep is lost.
   */
  const lock: typeof refreshLock = {
    withLock: (key, critical, signal) => {
      assertUnsealed(activity);
      return refreshLock.withLock(key, () => activity.track(critical()), signal);
    },
  };
  const policy =
    options.allowedHosts === undefined ? undefined : { allowedHosts: options.allowedHosts };
  const carrier = {
    ...(policy !== undefined && { policy }),
    ...(options.fetch !== undefined && { fetch: options.fetch }),
    ...(options.lookup !== undefined && { lookup: options.lookup }),
  };
  const network = createNodeOAuthNetwork(carrier);
  const egress = createNodeHttpEgress(carrier);
  const timeouts: IMCPTimeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
  const runtimes = new Map<string, IRuntime>();

  /**
   * Work that changes what a connector holds (a token being tried, a disconnect, a removal) runs one
   * piece at a time per connector, in the order it was asked, so a later piece never undoes an earlier
   * one half-way: a disconnect during a refused connect still ends with no token.
   */
  const chains = new Map<string, Promise<void>>();
  const exclusively = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const run = (chains.get(id) ?? Promise.resolve()).then(work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    chains.set(id, settled);
    void settled.then(() => {
      if (chains.get(id) === settled) chains.delete(id);
    });
    return run;
  };

  const identity = (connector: IConnector): string => `personal-connector:${connector.id}`;

  const runtimeOf = (connector: IConnector): IRuntime => {
    const existing = runtimes.get(connector.id);
    if (existing !== undefined) return existing;
    const runtime: IRuntime = {
      needsSignIn: false,
      ...(authOf(connector) === 'oauth' && {
        authenticator: createOAuthAuthenticator({
          serverId: connector.id,
          securityIdentity: identity(connector),
          serverUrl: connector.endpoint,
          config: oauthConfig(connector),
          store,
          lock,
          network,
          now: options.now,
          notify: (notice) => {
            if (notice.kind === 'login-required') runtime.needsSignIn = true;
          },
        }),
      }),
    };
    runtimes.set(connector.id, runtime);
    return runtime;
  };

  /** The header carrying a token: the standard bearer one, or the header the person named, raw. */
  const tokenHeaders = (connector: IConnector, token: string): Record<string, string> =>
    connector.tokenHeader === undefined
      ? { authorization: `Bearer ${token}` }
      : { [connector.tokenHeader.toLowerCase()]: token };

  /** What signs a request to a `token` connector: the stored token, read each time, never refreshed. */
  const tokenAuthenticator = (
    connector: IConnector,
    runtime: IRuntime,
  ): IMCPClientAuthenticator => ({
    async authorize() {
      const token = tokens.get(connector.id);
      if (token === undefined) throw new MCPAuthenticationError('authorize-failed');
      return tokenHeaders(connector, token);
    },
    async onRejected() {
      runtime.needsSignIn = true;
      return 'fail';
    },
  });

  /** What signs requests to this connector, when anything does. */
  const authenticationOf = (
    connector: IConnector,
    runtime: IRuntime,
  ): IMCPBoundAuthenticator | undefined => {
    const mode = authOf(connector);
    if (mode === 'none') return undefined;
    const authenticator =
      mode === 'oauth' ? runtime.authenticator : tokenAuthenticator(connector, runtime);
    return authenticator === undefined
      ? undefined
      : { serverId: connector.id, securityIdentity: identity(connector), authenticator };
  };

  const stopConnection = async (runtime: IRuntime): Promise<void> => {
    const supervisor = runtime.supervisor;
    runtime.supervisor = undefined;
    await supervisor?.shutdown().catch(() => undefined);
  };

  /** A connection to the service that signs its requests with this authentication, not yet kept anywhere. */
  const openSupervisor = async (
    connector: IConnector,
    authentication: IMCPBoundAuthenticator | undefined,
  ): Promise<MCPConnectionSupervisor> => {
    const adapter = createStreamableHttpAdapter({ egress });
    const admission = await adapter.admit({
      url: connector.endpoint,
      ...(authentication !== undefined && { authenticationRequired: true, authentication }),
    });
    if (!admission.ok) throw new Error(`The endpoint was refused (${admission.reason})`);
    return new MCPConnectionSupervisor({
      serverId: connector.id,
      openSession: (signal) =>
        openMcpSession({
          serverId: connector.id,
          transport: adapter.construct(admission.admitted),
          clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
          timeouts: { startupMs: timeouts.startupMs, perCallMs: timeouts.perCallMs },
          signal,
        }),
      timeouts,
    });
  };

  /** The connection the connector is used through: opened when first needed and kept. */
  const connectionOf = async (connector: IConnector): Promise<MCPConnectionSupervisor> => {
    const runtime = runtimeOf(connector);
    if (runtime.supervisor !== undefined) return runtime.supervisor;
    const supervisor = await openSupervisor(connector, authenticationOf(connector, runtime));
    runtime.supervisor = supervisor;
    return supervisor;
  };

  /**
   * Why a connection failed, as the fixed word the page shows. A service that answered with a refusal
   * was reached, so what it refused is what was sent, such as a token; `unreachable` stays for no
   * answer and for a service failing on its own side.
   */
  const failureOf = (error: unknown): 'rejected' | 'unreachable' => {
    if (
      error instanceof MCPAuthenticationError ||
      (error as { classification?: string }).classification === 'auth'
    )
      return 'rejected';
    const status = httpStatusOfMcpFailure(error);
    return status !== undefined && status >= 400 && status < 500 && !NOT_A_REFUSAL.has(status)
      ? 'rejected'
      : 'unreachable';
  };

  /** The scopes the service says it granted, kept only when they are plain scope words. */
  const grantedScope = async (connector: IConnector): Promise<string | undefined> => {
    try {
      const credential = await store.get(
        oauthCredentialKey(identity(connector), connector.endpoint),
      );
      const scope = credential?.scope;
      return scope !== undefined && scope.length <= MAX_SCOPE_LENGTH && SCOPE_WORDS.test(scope)
        ? scope
        : undefined;
    } catch {
      // allow-fallback: an unreadable credential file shows no scope; the state itself says what is wrong.
      return undefined;
    }
  };

  /**
   * Keep the typed token only if the service accepts it: it is stored, one connection is made and the
   * tools are listed. A token that fails leaves nothing behind and a token that worked before stays.
   */
  const connectWithToken = (
    connector: IConnector,
    token: string | undefined,
  ): Promise<IConnectorStatus> =>
    exclusively(connector.id, async () => {
      if (token === undefined) return { state: 'failed', reason: 'no-token' };
      const runtime = runtimeOf(connector);
      const previous = tokens.get(connector.id);
      // A token the service had stopped honouring is still that token if the new one is refused.
      const wasStale = runtime.needsSignIn;
      runtime.failure = undefined;
      runtime.needsSignIn = false;
      tokens.set(connector.id, token);
      await stopConnection(runtime);
      try {
        await (await connectionOf(connector)).discover();
        return { state: 'connected' };
      } catch (error) {
        if (previous === undefined) tokens.delete(connector.id);
        else tokens.set(connector.id, previous);
        await stopConnection(runtime);
        runtime.needsSignIn = previous !== undefined && wasStale;
        runtime.failure = failureOf(error);
        return { state: 'failed', reason: runtime.failure };
      }
    });

  const probeConnection = async (
    connector: IConnector,
    token: string | undefined,
  ): Promise<TConnectorProbe> => {
    let probe: MCPConnectionSupervisor | undefined;
    try {
      probe = await openSupervisor(
        connector,
        token === undefined
          ? undefined
          : {
              serverId: connector.id,
              securityIdentity: identity(connector),
              authenticator: {
                authorize: async () => tokenHeaders(connector, token),
                onRejected: async () => 'fail',
              },
            },
      );
      const discovery = await probe.discover();
      return { ok: true, tools: modelTools(discovery.tools.items) };
    } catch (error) {
      return { ok: false, reason: failureOf(error) };
    } finally {
      await probe?.shutdown().catch(() => undefined);
    }
  };

  /**
   * Try a typed token apart from the one in use, and put it in its place only when the service
   * accepts it. The candidate is held by a temporary connection of its own, which a refusal never
   * reports as the connector's failure and never marks for sign-in, and which is shut down whatever
   * the answer; the token file, the connection in use and the status stay as they were until the
   * moment of the swap.
   */
  const replaceToken = (
    connector: IConnector,
    token: string,
    hooks: IReplaceTokenHooks,
  ): Promise<IReplaceTokenOutcome> =>
    exclusively(connector.id, async () => {
      if (authOf(connector) !== 'token') {
        throw new ConnectorRefusedError('This service does not sign in with a token');
      }
      if (!tokens.has(connector.id)) throw new ConnectorRefusedError('Connect this service first');
      const runtime = runtimeOf(connector);
      const checked = await probeConnection(connector, token);
      if (!checked.ok) {
        return {
          replaced: false,
          reason: checked.reason,
          status: await protocol.status(connector),
        };
      }
      // The caller closes what a swap changes first; if it cannot, nothing is swapped.
      hooks.beforeSwap();
      tokens.set(connector.id, token);
      await stopConnection(runtime);
      runtime.failure = undefined;
      runtime.needsSignIn = false;
      return { replaced: true, status: { state: 'connected' } };
    });

  const protocol: IMcpConnectorProtocol = {
    id: 'mcp',
    admitsToolDispatch: true,
    credentialVersion(connector) {
      const mode = authOf(connector);
      if (mode === 'none') return 'no-credential';
      return mode === 'token' ? tokens.version(connector.id) : undefined;
    },
    probe: probeConnection,
    keepProvisionedToken: (id, token) => tokens.set(id, token),
    dropProvisionedToken: (id) => {
      tokens.delete(id, { recoverPendingInstall: true });
    },
    replaceToken,

    async status(connector): Promise<IConnectorStatus> {
      const runtime = runtimes.get(connector.id);
      // A service that needs no sign-in has nothing to be connected to.
      if (authOf(connector) === 'none') return { state: 'connected' };
      if (authOf(connector) === 'token') {
        if (!tokens.has(connector.id)) {
          return runtime?.failure !== undefined
            ? { state: 'failed', reason: runtime.failure }
            : { state: 'not-connected' };
        }
        return runtime?.needsSignIn === true ? { state: 'needs-sign-in' } : { state: 'connected' };
      }
      // A sign-in under way is what the person has to act on, even for a connector that is connected.
      if (runtime?.signIn !== undefined) return runtime.signIn.status;
      const stored = await readMCPOAuthCredentialState({
        securityIdentity: identity(connector),
        serverUrl: connector.endpoint,
        store,
        now: options.now,
      });
      // A sign-in that failed or was abandoned leaves a working credential working.
      if (stored === 'signed-in' || stored === 'expired-refreshable') {
        const scope = await grantedScope(connector);
        return { state: 'connected', ...(scope !== undefined && { scope }) };
      }
      if (runtime?.failure !== undefined) return { state: 'failed', reason: runtime.failure };
      if (stored === 'sign-in-required' || runtime?.needsSignIn === true) {
        return { state: 'needs-sign-in' };
      }
      return { state: 'not-connected' };
    },

    async signIn(connector, context): Promise<ISignIn> {
      const over = (status: IConnectorStatus): ISignIn => ({
        status,
        ended: Promise.resolve(status),
      });
      const mode = authOf(connector);
      if (mode === 'none') return over({ state: 'connected' });
      if (mode === 'token') return over(await connectWithToken(connector, context.token));
      if (context.origin === undefined) return over({ state: 'failed', reason: 'no-origin' });
      const runtime = runtimeOf(connector);
      const waiting = runtime.signIn;
      if (waiting !== undefined) return { status: await waiting.announced, ended: waiting.ended };
      runtime.failure = undefined;
      const abort = new AbortController();
      let announce!: (status: IConnectorStatus) => void;
      const announced = new Promise<IConnectorStatus>((resolve) => {
        announce = resolve;
      });
      let end!: (status: IConnectorStatus) => void;
      const ended = new Promise<IConnectorStatus>((resolve) => {
        end = resolve;
      });
      const attempt = {
        abort,
        announced,
        ended,
        status: { state: 'connecting' } as IConnectorStatus,
      };
      runtime.signIn = attempt;
      const finish = (status: IConnectorStatus): void => {
        if (runtime.signIn === attempt) runtime.signIn = undefined;
        announce(status);
        end(status);
      };
      // Cut short (disconnect, removal, the agent stopping), it is over now and not when the login has
      // noticed. A login that was keeping its credential just then holds the refresh lock, which a
      // sign-out takes to delete the credential, so none is left behind by that.
      abort.signal.addEventListener('abort', () => finish({ state: 'not-connected' }), {
        once: true,
      });
      runMCPOAuthLogin({
        clientName: CLIENT_NAME,
        securityIdentity: identity(connector),
        serverUrl: connector.endpoint,
        config: oauthConfig(connector),
        store,
        lock,
        network,
        now: options.now,
        callbackListener: options.broker.listenerFor(context.origin),
        // Held for this sign-in only; the login keeps it with the owner-only credential.
        ...(context.clientSecret !== undefined && { clientSecret: context.clientSecret }),
        ...(options.clientMetadataUrl !== undefined && {
          clientMetadataUrl: options.clientMetadataUrl,
        }),
        signal: abort.signal,
        // The person's own browser opens this address; nothing on this machine does.
        openBrowser: async (url, redirectUri) => {
          attempt.status = {
            state: 'connecting',
            authorizationUrl: url.href,
            redirectUri,
          };
          announce(attempt.status);
        },
      }).then(
        () => {
          if (abort.signal.aborted) return;
          runtime.needsSignIn = false;
          runtime.authenticator?.forget();
          // The next request opens a connection with the new credential; closing the old one holds up nothing.
          void stopConnection(runtime);
          finish({ state: 'connected' });
        },
        (error: unknown) => {
          // A sign-in the person cut short is not a failure to report.
          if (abort.signal.aborted) return;
          runtime.failure = error instanceof MCPOAuthError ? error.reason : 'sign-in-failed';
          finish({ state: 'failed', reason: runtime.failure });
        },
      );
      return { status: await announced, ended };
    },

    async signOut(connector): Promise<IDisconnectOutcome> {
      if (authOf(connector) !== 'oauth') {
        // A token is deleted; the service is not asked to revoke what it never issued to this agent.
        return exclusively(connector.id, async () => {
          const runtime = runtimes.get(connector.id);
          if (runtime !== undefined) {
            runtime.failure = undefined;
            runtime.needsSignIn = false;
            await stopConnection(runtime);
          }
          const removed = tokens.delete(connector.id);
          return { removed, revocation: 'unsupported' as const };
        });
      }
      const runtime = runtimeOf(connector);
      runtime.signIn?.abort.abort();
      runtime.failure = undefined;
      runtime.needsSignIn = false;
      await stopConnection(runtime);
      // The credential is deleted first inside the logout; the revocation is asked for afterwards.
      const result = await runMCPOAuthLogout({
        securityIdentity: identity(connector),
        serverUrl: connector.endpoint,
        store,
        lock,
        network,
      });
      runtime.authenticator?.forget();
      return { removed: result.removed, revocation: REVOCATION[result.revocation] ?? 'failed' };
    },

    async tools(connector): Promise<readonly IConnectorToolInfo[]> {
      const supervisor = await connectionOf(connector);
      const discovery = await supervisor.discover();
      return modelTools(discovery.tools.items);
    },

    async call(connector, tool, args, callOptions): Promise<IConnectorCallResult> {
      try {
        const supervisor = await connectionOf(connector);
        if (
          callOptions?.admitDispatch !== undefined &&
          supervisor.forwardsDispatchAdmission !== true
        )
          throw new Error('This connection cannot admit a tool dispatch');
        const result = await supervisor.callTool(tool, args as TToolParameters, {
          ...(callOptions?.signal !== undefined && { signal: callOptions.signal }),
          ...(callOptions?.admitDispatch !== undefined && {
            admitDispatch: callOptions.admitDispatch,
          }),
        });
        return {
          text: renderContent(
            result.content,
            (result as { structuredContent?: unknown }).structuredContent,
          ),
          isError: result.isError,
        };
      } catch (error) {
        // Only the kind of failure is reported: a service's own error text is not passed along.
        const kind = (error as { classification?: string }).classification ?? 'failed';
        return { text: `The call did not complete (${kind}).`, isError: true };
      }
    },

    forget(connector): Promise<void> {
      return exclusively(connector.id, async () => {
        // A removed connector keeps no token, whether or not this process ever connected it.
        tokens.delete(connector.id);
        const runtime = runtimes.get(connector.id);
        if (runtime === undefined) return;
        runtime.signIn?.abort.abort();
        runtime.authenticator?.close();
        await stopConnection(runtime);
        runtimes.delete(connector.id);
      });
    },

    async close(): Promise<void> {
      // Every sign-in first: closing a connection may take a while, and none waits for another's.
      for (const runtime of runtimes.values()) runtime.signIn?.abort.abort();
      for (const runtime of runtimes.values()) {
        runtime.authenticator?.close();
        await stopConnection(runtime);
      }
      runtimes.clear();
    },
  };
  return protocol;
}
