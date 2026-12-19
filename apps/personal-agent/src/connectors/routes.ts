/**
 * The connectors' routes: what the Connectors tab lists and does. Nothing here returns a token, a code or
 * any text derived from one; a connection's state is a fixed word.
 *
 * What a request names (the connector) is looked up before its body is read, so a connector that is not
 * there is refused as not found before a body is refused as malformed. The version of a tool's case
 * settings that a request to allow it saw is taken in the turn the request arrives, so a reset that
 * comes later invalidates it even before the connector has been looked up.
 */
import { ConnectorRefusedError } from './book.js';
import { classifyTool } from './registry.js';
import { countPulled, forgetPulled } from '../sync/keep.js';
import { defaultAttention } from './attention.js';
import { RefusedError } from '../base/kernel/refused.js';

import { CONSENT_CALLBACK_PATH } from './node/consent.js';

import type { THandlers } from '../base/contract/route.js';
import type { IConnectorCatalog } from './catalog-source.js';
import type { ICaseActionScope } from './tool-scope.js';
import type { IUnitActivity } from '../base/unit/activity.js';
import type { ConnectorBook } from './book.js';
import type { ConnectorRegistry, IConnectorView as IConnectorRegistryView } from './registry.js';
import type { ConnectorSync, IConnectorSyncStatus } from '../sync/sync.js';
import type { IConnector, TConnectorAuth, TConnectorKind, TToolDecision } from './types.js';
import type { KnowledgeWiki } from '../knowledge/wiki.js';
import type {
  CONNECTOR_ROUTES,
  IConnectorView,
  IDisconnectAnswer,
  TCaseActionChange,
} from './contract.js';

/** The routes that provision a service from outside, which are answered beside these. */
export type TProvisionRoutes = Pick<
  THandlers<typeof CONNECTOR_ROUTES>,
  'provisionedWithoutKey' | 'provisionWithoutKey' | 'provisioned' | 'provision'
>;

export interface IConnectorRoutesOptions {
  readonly registry: ConnectorRegistry;
  readonly book: ConnectorBook;
  /** The goals that keep connectors in sync. */
  readonly sync: ConnectorSync;
  /** The library, where what a sync keeps is counted and, on request, forgotten. */
  readonly wiki: KnowledgeWiki;
  /** The services the add form can suggest. */
  readonly catalog: IConnectorCatalog;
  readonly caseActions: ICaseActionScope;
  /** The routes that provision a service from outside. */
  readonly provision: TProvisionRoutes;
  /** A sign-in this agent is still completing keeps the unit from being idle, after its request has answered. */
  readonly activity: Pick<IUnitActivity, 'count'>;
}

const isObject = (body: unknown): body is Record<string, unknown> =>
  typeof body === 'object' && body !== null && !Array.isArray(body);

function record(body: unknown): Record<string, unknown> {
  if (!isObject(body)) {
    throw new ConnectorRefusedError('expected a JSON object');
  }
  return body;
}

function text(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConnectorRefusedError(`${key} must be a non-empty string`);
  }
  return value;
}

/** Case settings as the page is told them. */
interface ICaseScopeView {
  readonly tools: readonly string[];
  readonly revision?: string;
  readonly error?: true;
  /** A connection change is open that no sign-in on this agent is still completing. */
  readonly transition?: true;
  /** This agent is still completing a sign-in; settings open again once it settles. */
  readonly signingIn?: true;
  readonly pending?: true;
}

function present(
  view: IConnectorRegistryView,
  caseScope: ICaseScopeView,
  sync?: IConnectorSyncStatus,
): IConnectorView {
  const { connector, status, tools } = view;
  return {
    id: connector.id,
    title: connector.title,
    kind: connector.kind,
    protocol: connector.protocol,
    endpoint: connector.endpoint,
    ...(connector.auth !== undefined && { auth: connector.auth }),
    ...(connector.tokenHeader !== undefined && { tokenHeader: connector.tokenHeader }),
    ...(connector.oauth !== undefined && { oauth: connector.oauth }),
    // The person's own words about what to be asked, when they wrote some, and what applies without them.
    ...(connector.attention !== undefined && { attention: connector.attention }),
    defaultAttention: defaultAttention(connector.kind),
    caseActionTools: caseScope.tools,
    ...(caseScope.revision !== undefined && { caseActionRevision: caseScope.revision }),
    ...(caseScope.error === true && { caseActionScopeError: true }),
    ...(caseScope.transition === true && { caseActionTransition: true }),
    ...(caseScope.signingIn === true && { caseActionSigningIn: true }),
    ...(caseScope.pending === true && { caseActionChangePending: true }),
    status,
    ...(sync !== undefined && { sync }),
    ...(tools !== undefined && {
      tools: tools.map((tool) => ({
        name: tool.name,
        ...(tool.description !== undefined && { description: tool.description }),
        access: tool.access,
        ...(tool.decision !== undefined && { decision: tool.decision }),
        ...(tool.hints !== undefined && { hints: tool.hints }),
      })),
    }),
  };
}

/** Connector identity and case settings without waiting for a service to answer. */
function presentPending(connector: IConnector, scope: ICaseScopeView): IConnectorView {
  return {
    id: connector.id,
    title: connector.title,
    kind: connector.kind,
    endpoint: connector.endpoint,
    ...(connector.auth !== undefined && { auth: connector.auth }),
    ...(connector.tokenHeader !== undefined && { tokenHeader: connector.tokenHeader }),
    ...(connector.oauth !== undefined && { oauth: connector.oauth }),
    ...(connector.attention !== undefined && { attention: connector.attention }),
    defaultAttention: defaultAttention(connector.kind),
    caseActionTools: scope.tools,
    ...(scope.revision !== undefined && { caseActionRevision: scope.revision }),
    ...(scope.error === true && { caseActionScopeError: true }),
    ...(scope.transition === true && { caseActionTransition: true }),
    ...(scope.signingIn === true && { caseActionSigningIn: true }),
    ...(scope.pending === true && { caseActionChangePending: true }),
    status: { state: 'checking' },
  };
}

const DECISIONS: readonly string[] = ['read', 'write', 'blocked'];
/** A client secret is one word of printable characters; its value is never repeated in an answer. */
const CLIENT_SECRET = /^[\x21-\x7e]{1,512}$/;

/** A token is one word of printable characters; its value is never repeated in an answer. */
const TOKEN = /^[\x21-\x7e]{1,4096}$/;

/** The token typed for this connection, or `undefined` when none was given. */
function tokenOf(body: Record<string, unknown>): string | undefined {
  const value = body['token'];
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !TOKEN.test(value)) {
    throw new ConnectorRefusedError('The token must be one word of printable characters');
  }
  return value;
}

/** The secret typed for this sign-in, or `undefined` when none was given. */
function clientSecretOf(body: Record<string, unknown>): string | undefined {
  const value = body['clientSecret'];
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !CLIENT_SECRET.test(value)) {
    throw new ConnectorRefusedError('The client secret must be one word of printable characters');
  }
  return value;
}

/** The sign-in options as words, or `undefined` when none were given. */
function authorizationParamsOf(body: Record<string, unknown>): Record<string, string> | undefined {
  const value = body['authorizationParams'];
  if (value === undefined) return undefined;
  const entries =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.entries(value)
      : undefined;
  if (entries === undefined || !entries.every(([, word]) => typeof word === 'string')) {
    throw new ConnectorRefusedError('authorizationParams must be an object of words');
  }
  return entries.length === 0 ? undefined : (Object.fromEntries(entries) as Record<string, string>);
}

/** The connectors' routes. */
export function createConnectorRoutes(
  options: IConnectorRoutesOptions,
): THandlers<typeof CONNECTOR_ROUTES> {
  const { registry, book, sync, wiki, catalog, caseActions } = options;
  let changes: Promise<void> = Promise.resolve();
  /** Connector records and case scopes share one cross-process mutation boundary. */
  const change = <T>(work: () => Promise<T>): Promise<T> => {
    const result = changes.then(() => caseActions.exclusive(work));
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    changes = tail;
    return result;
  };
  /** Sign-ins this agent is still completing: the transition each holds open is progress. */
  const signingIn = new Map<string, number>();
  options.activity.count('connector sign-ins', () => signingIn.size);
  const holdSignIn = (id: string): (() => void) => {
    signingIn.set(id, (signingIn.get(id) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (signingIn.get(id) ?? 1) - 1;
      if (left > 0) signingIn.set(id, left);
      else signingIn.delete(id);
    };
  };
  /** Why settings that could not be opened are closed. Caller holds the settings lock. */
  const closedScope = (id: string): ICaseScopeView => {
    try {
      if (caseActions.transitioning(id))
        return signingIn.has(id)
          ? { tools: [], signingIn: true }
          : { tools: [], error: true, transition: true };
      const pending = caseActions.pendingSnapshot(id);
      if (pending !== undefined) return { ...pending, pending: true };
      return { tools: [], revision: caseActions.errorRevision(id), error: true };
    } catch (recoveryError) {
      if (!(recoveryError instanceof ConnectorRefusedError)) throw recoveryError;
      return { tools: [], error: true };
    }
  };
  const caseScope = async (id: string): Promise<ICaseScopeView> => {
    try {
      return await change(async () => {
        // A stale page request must not recreate settings after the connector was removed.
        if ((await book.get(id)) === undefined) return { tools: [], error: true };
        try {
          await caseActions.initialize(id);
          return caseActions.snapshot(id);
        } catch (error) {
          if (!(error instanceof ConnectorRefusedError)) throw error;
          return closedScope(id);
        }
      });
    } catch (error) {
      if (!(error instanceof ConnectorRefusedError)) throw error;
      return { tools: [], error: true };
    }
  };
  /** A connector as the page shows it, with how its sync stands. */
  const show = async (id: string, refresh = false): Promise<IConnectorView> =>
    present(await registry.view(id, { refresh }), await caseScope(id), await sync.status(id));
  /** A scope change need not wait for the connector's network discovery to finish. */
  const showScope = async (id: string): Promise<IConnectorView> =>
    presentPending(await book.existing(id), await caseScope(id));
  const connecting = new Map<string, Set<Promise<void>>>();
  const finishConnection = async (
    id: string,
    transition: ReturnType<ICaseActionScope['beginDisconnect']>,
    initial: Awaited<ReturnType<typeof registry.signIn>>,
  ): Promise<void> => {
    let completed = false;
    try {
      let status = initial;
      const deadline = Date.now() + 10 * 60_000;
      while (status.state === 'connecting') {
        if (Date.now() >= deadline) throw new ConnectorRefusedError('The sign-in was interrupted');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 250);
          timer.unref();
        });
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          status = await Promise.race([
            registry.status(id),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new ConnectorRefusedError('The sign-in could not be confirmed')),
                75_000,
              );
              timeout.unref();
            }),
          ]);
        } finally {
          if (timeout !== undefined) clearTimeout(timeout);
        }
      }
      // Keep the transition visible until after the credential has settled and old scope is gone.
      await change(() => caseActions.reset(id));
      transition.complete();
      completed = true;
    } finally {
      if (completed) {
        transition.release();
        await change(() => caseActions.settleDisconnects(id)).catch(() => undefined);
      }
    }
  };
  const disconnect = async (
    id: string,
  ): Promise<{
    outcome: Awaited<ReturnType<typeof registry.disconnect>>;
    secured: Promise<boolean>;
  }> => {
    const transition = caseActions.beginDisconnect(id);
    let outcome: Awaited<ReturnType<typeof registry.disconnect>>;
    let released = true;
    try {
      outcome = await registry.disconnect(id);
      try {
        transition.complete();
      } catch {
        // An interrupted marker stays closed until this disconnect is completed again.
      }
    } finally {
      try {
        transition.release();
      } catch {
        released = false;
      }
    }
    const secured = (async () => {
      const pending = [...(connecting.get(id) ?? [])];
      if (pending.length > 0) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const ended = await Promise.race([
            Promise.all(pending).then(() => true),
            new Promise<false>((resolve) => {
              timeout = setTimeout(() => resolve(false), 2_000);
            }),
          ]);
          if (!ended) return false;
        } finally {
          if (timeout !== undefined) clearTimeout(timeout);
        }
      }
      return caseActions
        .exclusiveConnector(id, () =>
          change(async () => {
            await caseActions.settleDisconnects(id, true);
          }),
        )
        .then(
          () => released,
          () => false,
        );
    })();
    return { outcome, secured };
  };
  /**
   * Take the access away first, so nothing in progress can hold it up, then stop the sync (ending a
   * run that is still going) and, when asked, forget what the connector put in the library, which
   * only a stopped sync can no longer add to.
   */
  const leave = async (
    id: string,
    forget: boolean,
    take: () => ReturnType<typeof disconnect>,
  ): Promise<IDisconnectAnswer> => {
    let result: Awaited<ReturnType<typeof disconnect>>;
    try {
      result = await take();
    } catch (error) {
      await sync.disable(id);
      if (forget) await forgetPulled(wiki, id);
      throw error;
    }
    const { outcome, secured } = result;
    await sync.disable(id);
    const forgotten = forget ? await forgetPulled(wiki, id) : undefined;
    if (!(await secured))
      throw new RefusedError(
        'The connector was disconnected, but its case settings could not be secured.',
        500,
        { outcome, ...(forgotten !== undefined && { forgotten }) },
      );
    return { outcome, ...(forgotten !== undefined && { forgotten }) };
  };
  const known = async (id: string): Promise<boolean> => (await book.get(id)) !== undefined;
  const exists = async (id: string): Promise<void> => {
    if (!(await known(id))) throw new RefusedError('no such connector', 404);
  };
  /** What a request to allow a tool saw of its settings when it arrived, by the input that was read from it. */
  const arrived = new WeakMap<
    object,
    | { readonly ok: true; readonly value: ReturnType<ICaseActionScope['version']> }
    | { readonly ok: false; readonly error: unknown }
  >();
  const forgetting = (raw: unknown): { forgetPulled?: boolean } =>
    // A request with no body asks for nothing.
    raw === undefined ? {} : { forgetPulled: record(raw)['forgetPulled'] === true };

  return {
    ...options.provision,
    list: {
      async run() {
        return {
          callbackPath: CONSENT_CALLBACK_PATH,
          connectors: await Promise.all(
            (await registry.list()).map(async (view) =>
              present(
                view,
                await caseScope(view.connector.id),
                await sync.status(view.connector.id),
              ),
            ),
          ),
        };
      },
    },
    create: {
      input(raw) {
        const body = record(raw);
        const scopes = body['scopes'];
        if (
          scopes !== undefined &&
          (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === 'string'))
        ) {
          throw new ConnectorRefusedError('scopes must be a list of words');
        }
        const clientId = body['clientId'];
        if (clientId !== undefined && typeof clientId !== 'string') {
          throw new ConnectorRefusedError('clientId must be a string');
        }
        const authorizationParams = authorizationParamsOf(body);
        const auth = body['auth'];
        if (auth !== undefined && typeof auth !== 'string') {
          throw new ConnectorRefusedError('auth must be oauth, token or none');
        }
        const tokenHeader = body['tokenHeader'];
        if (tokenHeader !== undefined && typeof tokenHeader !== 'string') {
          throw new ConnectorRefusedError('tokenHeader must be a header name');
        }
        return {
          title: text(body, 'title'),
          kind: text(body, 'kind') as TConnectorKind,
          endpoint: text(body, 'endpoint'),
          ...(auth !== undefined && { auth: auth as TConnectorAuth }),
          ...(tokenHeader !== undefined && { tokenHeader }),
          ...(clientId !== undefined && { clientId }),
          ...(scopes !== undefined && { scopes: scopes as string[] }),
          ...(authorizationParams !== undefined && { authorizationParams }),
        };
      },
      async run({ input }) {
        const { clientId, scopes, authorizationParams } = input;
        const connector = await change(() =>
          book.create({
            title: input.title,
            kind: input.kind,
            protocol: 'mcp',
            endpoint: input.endpoint,
            ...(input.auth !== undefined && { auth: input.auth }),
            ...(input.tokenHeader !== undefined && { tokenHeader: input.tokenHeader }),
            ...((clientId !== undefined && clientId !== '') ||
            (scopes?.length ?? 0) > 0 ||
            authorizationParams !== undefined
              ? {
                  oauth: {
                    ...(clientId !== undefined && clientId !== '' && { clientId }),
                    ...(scopes !== undefined && scopes.length > 0 && { scopes: [...scopes] }),
                    ...(authorizationParams !== undefined && { authorizationParams }),
                  },
                }
              : {}),
          }),
        );
        return { connector: await show(connector.id) };
      },
    },
    // The services the add form can suggest: values to fill in, not connectors.
    catalog: {
      input: (raw) => ({ query: (raw as URLSearchParams).get('query') ?? '' }),
      async run({ input }) {
        const answer = await catalog.search(input.query);
        return { entries: answer.entries, registry: answer.registry };
      },
    },
    caseActionSummary: {
      async run() {
        return {
          callbackPath: CONSENT_CALLBACK_PATH,
          connectors: await Promise.all(
            (await book.list()).map((connector) => showScope(connector.id)),
          ),
        };
      },
    },
    fence: {
      run: () =>
        change(async () => {
          const completed: string[] = [];
          const connectors: IConnectorView[] = [];
          for (const connector of await book.list()) {
            let scope: ICaseScopeView;
            try {
              await caseActions.initialize(connector.id);
              await caseActions.fence(connector.id);
              scope = caseActions.snapshot(connector.id);
              completed.push(connector.id);
            } catch (error) {
              if (!(error instanceof ConnectorRefusedError)) throw error;
              scope = closedScope(connector.id);
            }
            connectors.push(presentPending(connector, scope));
          }
          return { fenced: completed, connectors, callbackPath: CONSENT_CALLBACK_PATH };
        }),
    },
    one: {
      async input(raw, params) {
        await exists(params.connectorId);
        return { refresh: (raw as URLSearchParams).get('refresh') === '1' };
      },
      async run({ params, input }) {
        return { connector: await show(params.connectorId, input.refresh) };
      },
    },
    caseActions: {
      async run({ params }) {
        await exists(params.connectorId);
        return { connector: await showScope(params.connectorId) };
      },
    },
    pulled: {
      async run({ params }) {
        await exists(params.connectorId);
        return { count: await countPulled(wiki, params.connectorId) };
      },
    },
    // What the person wants to be asked about: their words replace the default, and empty text brings it back.
    attention: {
      async input(raw, params) {
        await exists(params.connectorId);
        const words = record(raw)['text'];
        if (typeof words !== 'string') throw new ConnectorRefusedError('text must be a string');
        return { text: words };
      },
      async run({ params, input }) {
        const id = params.connectorId;
        const changed = await change(async () => {
          if (!(await known(id))) return false;
          await book.setAttention(id, input.text);
          return true;
        });
        if (!changed) throw new RefusedError('no such connector', 404);
        return { connector: await show(id) };
      },
    },
    connect: {
      async input(raw, params) {
        await exists(params.connectorId);
        const body = record(raw);
        const clientSecret = clientSecretOf(body);
        const token = tokenOf(body);
        // Only an OAuth sign-in returns to this agent's page, so only it needs an origin that is ours.
        const origin = body['origin'] !== undefined ? text(body, 'origin') : undefined;
        return {
          ...(origin !== undefined && { origin }),
          ...(clientSecret !== undefined && { clientSecret }),
          ...(token !== undefined && { token }),
        };
      },
      async run({ params, input, origins }) {
        const id = params.connectorId;
        const { clientSecret, token } = input;
        let normalized: string | undefined;
        if (input.origin !== undefined) {
          normalized = URL.canParse(input.origin) ? new URL(input.origin).origin : undefined;
          if (normalized === undefined || !origins.includes(normalized)) {
            throw new ConnectorRefusedError('the agent is not reached at that origin');
          }
        }
        const current = await book.existing(id);
        const auth = current.auth ?? 'oauth';
        if (auth === 'none') throw new ConnectorRefusedError('This service needs no sign-in');
        if (auth === 'token' && token === undefined)
          throw new ConnectorRefusedError('Type the token for this service');
        if (auth === 'token' && clientSecret !== undefined)
          throw new ConnectorRefusedError('A client secret belongs to an OAuth sign-in');
        if (auth === 'oauth' && token !== undefined)
          throw new ConnectorRefusedError('This service signs in with OAuth, not a token');
        if (auth === 'oauth' && normalized === undefined)
          throw new ConnectorRefusedError('A sign-in needs the address of this page');
        if (clientSecret !== undefined && current.oauth?.clientId === undefined)
          throw new ConnectorRefusedError('A client secret goes with the client id you registered');
        // A reconnect can represent a different account. Keep case authority closed until the
        // credential has settled, and require the owner to choose case tools again afterward.
        const transition = caseActions.beginDisconnect(id);
        // Once this sign-in stops without settling, its open transition reads as interrupted.
        const settled = holdSignIn(id);
        let continuing = false;
        try {
          // On failure, leave the transition in place: sign-in may still be completing.
          await change(() => caseActions.reset(id));
          const status = await registry.signIn(id, {
            ...(normalized !== undefined && { origin: normalized }),
            ...(clientSecret !== undefined && { clientSecret }),
            ...(token !== undefined && { token }),
          });
          if (status.state === 'connecting') {
            const tasks = connecting.get(id) ?? new Set<Promise<void>>();
            connecting.set(id, tasks);
            const task = finishConnection(id, transition, status)
              .catch(() => undefined)
              .finally(() => {
                settled();
                tasks.delete(task);
                if (tasks.size === 0) connecting.delete(id);
              });
            tasks.add(task);
            continuing = true;
          } else await finishConnection(id, transition, status);
          return { status };
        } finally {
          if (!continuing) settled();
        }
      },
    },
    token: {
      async input(raw, params) {
        await exists(params.connectorId);
        const token = tokenOf(record(raw));
        if (token === undefined) throw new ConnectorRefusedError('Type the new token');
        return { token };
      },
      async run({ params, input }) {
        const id = params.connectorId;
        const { token } = input;
        const current = await book.existing(id);
        if ((current.auth ?? 'oauth') !== 'token')
          throw new ConnectorRefusedError('This service does not sign in with a token');
        // A token only stands in for one that is held: before that, the person connects.
        const held = await registry.status(id);
        if (held.state === 'not-connected' || held.state === 'failed') {
          throw new RefusedError('Connect this service first', 409);
        }
        // Case choices are closed only once the new token is certain to take effect: a refused
        // replacement leaves the person's choices alone, since the connection did not change.
        let transition: ReturnType<ICaseActionScope['beginDisconnect']> | undefined;
        const settled = holdSignIn(id);
        try {
          const outcome = await registry.replaceToken(id, token, {
            beforeSwap: () => {
              transition = caseActions.beginDisconnect(id);
            },
          });
          if (!outcome.replaced) {
            return { replaced: false, reason: outcome.reason, status: outcome.status };
          }
          // On failure, leave the transition in place, as for a sign-in: the credential did change.
          await finishConnection(id, transition!, outcome.status);
          return { replaced: true, status: outcome.status };
        } finally {
          settled();
        }
      },
    },
    disconnect: {
      async input(raw, params) {
        await exists(params.connectorId);
        return forgetting(raw);
      },
      run: ({ params, input }) =>
        leave(params.connectorId, input.forgetPulled === true, () =>
          disconnect(params.connectorId),
        ),
    },
    remove: {
      async input(raw, params) {
        await exists(params.connectorId);
        return forgetting(raw);
      },
      async run({ params, input }) {
        const id = params.connectorId;
        // Taking the access away must not depend on acquiring the settings lock.
        const forget = input.forgetPulled === true;
        let detached: Awaited<ReturnType<typeof disconnect>>;
        try {
          detached = await disconnect(id);
        } catch (error) {
          await sync.disable(id);
          if (forget) await forgetPulled(wiki, id);
          throw error;
        }
        const { outcome: disconnected, secured } = detached;
        try {
          await registry.remove(id);
        } catch {
          throw new RefusedError(
            'The connector was disconnected, but removal did not finish.',
            500,
            {
              outcome: disconnected,
            },
          );
        }
        let cleanupFailed = !(await secured);
        try {
          await change(() => caseActions.clear(id));
        } catch {
          cleanupFailed = true;
        }
        let followupFailed = false;
        let forgotten: number | undefined;
        try {
          await sync.disable(id);
          if (forget) forgotten = await forgetPulled(wiki, id);
        } catch {
          followupFailed = true;
        }
        if (cleanupFailed || followupFailed) {
          const cleanupAdvice = cleanupFailed
            ? ' Its case-action settings could not be cleared. Stop every agent using this state directory and follow the case-request recovery instructions in the Personal Agent guide.'
            : '';
          const description = followupFailed
            ? 'The connector was removed, but its sync or library cleanup did not finish.'
            : 'The connector was removed.';
          throw new RefusedError(`${description}${cleanupAdvice}`, 500, {
            connectorRemoved: true,
            outcome: disconnected,
            ...(cleanupFailed && { caseActionScopeCleanupFailed: true }),
          });
        }
        return { outcome: disconnected, ...(forgotten !== undefined && { forgotten }) };
      },
    },
    sync: {
      async input(raw, params) {
        await exists(params.connectorId);
        const everyMinutes = record(raw)['everyMinutes'];
        if (everyMinutes !== null && typeof everyMinutes !== 'number') {
          throw new ConnectorRefusedError('everyMinutes must be a number of minutes, or null');
        }
        return { everyMinutes };
      },
      async run({ params, input }) {
        const id = params.connectorId;
        if (input.everyMinutes === null) {
          await sync.disable(id);
          return { connector: await show(id) };
        }
        const view = await registry.view(id);
        if (view.status.state !== 'connected') {
          throw new ConnectorRefusedError('Connect the service before keeping it in sync');
        }
        await sync.enable(view.connector, input.everyMinutes);
        return { connector: await show(id) };
      },
    },
    decide: {
      async input(raw, params) {
        await exists(params.connectorId);
        const decision = record(raw)['decision'];
        if (decision !== null && (typeof decision !== 'string' || !DECISIONS.includes(decision))) {
          throw new ConnectorRefusedError('decision must be read, write, blocked or null');
        }
        return { decision: decision as TToolDecision | null };
      },
      async run({ params, input }) {
        const id = params.connectorId;
        const tool = params.tool;
        const { decision } = input;
        const changed = await change(async () => {
          if (!(await known(id))) return false;
          const previous = await book.existing(id);
          if (
            previous.readOnlyTools === undefined &&
            (decision !== 'write' || previous.decisions[tool] === 'blocked')
          ) {
            try {
              await caseActions.set(id, tool, false);
            } catch (error) {
              // A broken scope must never prevent the person from blocking the tool itself.
              if (decision !== 'blocked') throw error;
            }
          }
          await registry.decide(id, tool, decision === null ? undefined : decision);
          return true;
        });
        if (!changed) throw new RefusedError('no such connector', 404);
        return { connector: await show(id) };
      },
    },
    changeCaseActions: {
      async input(raw, params): Promise<TCaseActionChange> {
        const id = params.connectorId;
        const body = isObject(raw) ? raw : undefined;
        const caseTool = typeof body?.['tool'] === 'string' ? body['tool'] : undefined;
        if (
          body?.['reset'] === true &&
          (body['tool'] !== undefined || body['allowed'] !== undefined)
        ) {
          throw new ConnectorRefusedError('Choose a tool or reset, not both');
        }
        // Capture before the first await: a later reset must invalidate even a request whose connector
        // lookup or service discovery has not finished yet.
        let captured:
          | { readonly ok: true; readonly value: ReturnType<ICaseActionScope['version']> }
          | { readonly ok: false; readonly error: unknown }
          | undefined;
        if (caseTool !== undefined && body?.['allowed'] === true) {
          try {
            captured = { ok: true, value: caseActions.version(id, caseTool) };
          } catch (error) {
            captured = { ok: false, error };
          }
        }
        await exists(id);
        const done = <T extends object>(input: T): T => {
          if (captured !== undefined) arrived.set(input, captured);
          return input;
        };
        if (caseTool === undefined && body?.['open'] === true) {
          if (Object.keys(body).length !== 1) {
            throw new ConnectorRefusedError('Choose one case action change');
          }
          return { open: true };
        }
        if (caseTool === undefined && typeof body?.['fence'] === 'string') {
          if (
            body['reset'] !== undefined ||
            body['allowed'] !== undefined ||
            body['revision'] !== undefined
          ) {
            throw new ConnectorRefusedError('Choose one case action change');
          }
          return { fence: body['fence'] };
        }
        if (caseTool === undefined) {
          if (record(raw)['reset'] !== true) {
            throw new ConnectorRefusedError('reset must be true');
          }
          const revision = body?.['revision'];
          if (typeof revision !== 'string') {
            throw new ConnectorRefusedError('Reload case action settings before resetting them');
          }
          return { reset: true, revision };
        }
        const allowed = record(raw)['allowed'];
        if (typeof allowed !== 'boolean')
          throw new ConnectorRefusedError('allowed must be true or false');
        const requested = body?.['revision'];
        if (typeof requested !== 'string') {
          throw new ConnectorRefusedError('Reload case action settings before changing a tool');
        }
        const seen = allowed ? captured : undefined;
        if (allowed && seen === undefined)
          throw new ConnectorRefusedError('Case action settings changed; try again');
        if (seen !== undefined && !seen.ok) throw seen.error;
        if (seen !== undefined && requested !== seen.value) {
          throw new ConnectorRefusedError('Case action settings changed; try again');
        }
        return done({ tool: caseTool, allowed, revision: requested });
      },
      async run({ params, input }) {
        const id = params.connectorId;
        if ('open' in input) {
          const changed = await change(async () => {
            if (!(await known(id))) return false;
            await caseActions.initialize(id);
            await caseActions.fence(id);
            return true;
          });
          if (!changed) throw new RefusedError('no such connector', 404);
          return { connector: await showScope(id) };
        }
        if ('fence' in input) {
          const expected = input.fence;
          const changed = await change(async () => {
            if (!(await known(id))) return false;
            await caseActions.fence(id, expected);
            return true;
          });
          if (!changed) throw new RefusedError('no such connector', 404);
          return { connector: await showScope(id) };
        }
        if ('reset' in input) {
          const { revision } = input;
          const changed = await change(async () => {
            if (!(await known(id))) return false;
            await caseActions.reset(id, revision);
            return true;
          });
          if (!changed) throw new RefusedError('no such connector', 404);
          return { connector: await showScope(id) };
        }
        const { tool: caseTool, allowed, revision: version } = input;
        const view = allowed ? await registry.view(id) : undefined;
        const candidate = view?.tools?.find((item) => item.name === caseTool);
        if (allowed && (view?.status.state !== 'connected' || candidate === undefined)) {
          throw new ConnectorRefusedError('Choose a connected writable tool for case requests');
        }
        let staged: ReturnType<ICaseActionScope['stageAllow']> | undefined;
        const changed = await change(async () => {
          const current = await book.get(id);
          if (current === undefined) return false;
          if (allowed) {
            const latest = caseActions.version(id, caseTool);
            if (version !== latest) {
              throw new ConnectorRefusedError('Case action settings changed; try again');
            }
          }
          if (
            allowed &&
            (candidate === undefined || classifyTool(current, candidate) !== 'write')
          ) {
            throw new ConnectorRefusedError('Choose a connected writable tool for case requests');
          }
          if (allowed) staged = caseActions.stageAllow(id, caseTool, version);
          else await caseActions.set(id, caseTool, false, version);
          return true;
        });
        if (changed && staged !== undefined) {
          const revision = staged;
          try {
            await caseActions.exclusiveConnector(id, async () => {
              let connected = false;
              let timeout: ReturnType<typeof setTimeout> | undefined;
              try {
                const state = await Promise.race([
                  registry.status(id),
                  new Promise<never>((_, reject) => {
                    timeout = setTimeout(
                      () => reject(new Error('Connection check timed out')),
                      10_000,
                    );
                    timeout.unref();
                  }),
                ]);
                connected = state.state === 'connected';
              } catch {
                // An unconfirmed connection cannot grant authority.
              } finally {
                if (timeout !== undefined) clearTimeout(timeout);
              }
              await change(async () => {
                if (!(await known(id))) throw new ConnectorRefusedError('No such connector');
                caseActions.finishAllow(id, revision, connected);
              });
            });
          } catch (error) {
            await change(async () => {
              try {
                caseActions.finishAllow(id, revision, false);
              } catch {
                /* It was already settled or remains closed. */
              }
            }).catch(() => undefined);
            throw error;
          }
        }
        if (!changed) throw new RefusedError('no such connector', 404);
        return { connector: await showScope(id) };
      },
    },
  };
}
