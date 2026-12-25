/**
 * The connector registry: the person's connectors, each reached through its protocol's adapter, with
 * every tool sorted into reading, writing or blocked in one place.
 *
 * A tool is read only when the person said so or the service declared it read-only. A declaration is
 * the service's claim, so a tool that declares nothing is a write: reading is allowed on its own,
 * writing is held for the person, and the registry refuses to run a write through the reading path.
 */
import { ConnectorRefusedError } from './book.js';

import type { ConnectorBook } from './book.js';
import type {
  IConnector,
  IConnectorCallResult,
  IConnectorProtocol,
  IConnectorStatus,
  IConnectorToolInfo,
  IDisconnectOutcome,
  IReplaceTokenHooks,
  IReplaceTokenOutcome,
  ISignInContext,
  TToolAccess,
  TToolDecision,
  TConnectorDispatchAdmission,
} from './types.js';

export interface IConnectorToolView extends IConnectorToolInfo {
  /** What the tool is treated as. */
  readonly access: TToolAccess;
  /** The person's own decision, when there is one. */
  readonly decision?: TToolDecision;
}

export interface IConnectorView {
  readonly connector: IConnector;
  readonly status: IConnectorStatus;
  /** The tools a connected service offers; absent while it is not connected or cannot be reached. */
  readonly tools?: readonly IConnectorToolView[];
}

export interface IConnectorRegistryOptions {
  readonly book: ConnectorBook;
  readonly protocols: readonly IConnectorProtocol[];
  /** How long a service's tool list is reused; a new decision or a miss refreshes it sooner. */
  readonly toolCacheMs?: number;
  readonly now?: () => number;
  /**
   * Holds the host's owner policy authority while validating, then hands off the request
   * synchronously with connection changes excluded. Only the host may supply this gate.
   */
  readonly admitProvisionedRead?: (handoff: {
    readonly connectorId: string;
    readonly validatePolicy: () => Promise<void>;
    readonly dispatch: () => Promise<unknown>;
  }) => Promise<{ readonly response: Promise<unknown> }>;
}

/** A sign-in the registry started. */
export interface ISignInStarted {
  /** What the person is told now. */
  readonly status: IConnectorStatus;
  /** Resolves once the sign-in has ended and what the host does after one is done; rejects when that failed. */
  readonly settled: Promise<void>;
}

export interface IDisconnected {
  readonly outcome: IDisconnectOutcome;
  /** Resolves once nothing is left to do for the sign-ins this disconnect cut short; it never rejects. */
  readonly settled: Promise<void>;
}

interface IResolvedConnectorTool {
  readonly connector: IConnector;
  readonly protocol: IConnectorProtocol;
  readonly descriptor: IConnectorToolInfo;
  readonly access: TToolAccess;
  readonly credentialVersion: string | undefined;
}

const DEFAULT_TOOL_CACHE_MS = 5 * 60_000;
const WEB_SEARCH_TOOL = 'web_search';

function permitsWebSearch(connector: IConnector): boolean {
  return (
    connector.protocol === 'mcp' &&
    Array.isArray(connector.readOnlyTools) &&
    connector.readOnlyTools.includes(WEB_SEARCH_TOOL) &&
    (!Object.hasOwn(connector.decisions, WEB_SEARCH_TOOL) ||
      connector.decisions[WEB_SEARCH_TOOL] === 'read')
  );
}

/** Public search has a fixed query interface. The remote schema stays out of the model prompt. */
function acceptsWebQuery(schema: IConnectorToolInfo['inputSchema']): boolean {
  const { type, properties, required } = schema;
  if (
    type !== 'object' ||
    typeof properties !== 'object' ||
    properties === null ||
    !('query' in properties)
  )
    return false;
  const query = properties.query;
  return (
    typeof query === 'object' &&
    query !== null &&
    'type' in query &&
    query.type === 'string' &&
    (required === undefined ||
      (Array.isArray(required) && required.every((key) => key === 'query')))
  );
}

function isDecision(value: unknown): value is TToolDecision {
  return value === 'read' || value === 'write' || value === 'blocked';
}

/**
 * What a tool is treated as: the person's decision first, else the service's read-only claim, else a
 * write. A decision that is present but not one of the three words (a hand-edited or damaged file)
 * is something the person said that cannot be read, so the tool is blocked rather than guessed at.
 * A provisioned connector has a read-only ceiling that neither a service hint nor a decision can widen.
 */
export function classifyTool(connector: IConnector, tool: IConnectorToolInfo): TToolAccess {
  const hasDecision = Object.hasOwn(connector.decisions, tool.name);
  const decision = hasDecision ? connector.decisions[tool.name] : undefined;
  if (connector.readOnlyTools !== undefined) {
    const permitted =
      Array.isArray(connector.readOnlyTools) &&
      connector.readOnlyTools.includes(tool.name) &&
      tool.hints?.readOnly === true &&
      tool.hints.destructive !== true &&
      (!hasDecision || decision === 'read');
    return permitted ? 'read' : 'blocked';
  }
  if (hasDecision) return isDecision(decision) ? decision : 'blocked';
  return tool.hints?.readOnly === true ? 'read' : 'write';
}

export class ConnectorRegistry {
  /** This registry forwards guarded actions only to protocols that admit dispatch. */
  readonly forwardsDispatchAdmission = true as const;

  private readonly book: ConnectorBook;
  private readonly protocols: ReadonlyMap<string, IConnectorProtocol>;
  private readonly cacheMs: number;
  private readonly now: () => number;
  private readonly admitProvisionedRead: IConnectorRegistryOptions['admitProvisionedRead'];
  private readonly cache = new Map<string, { at: number; tools: readonly IConnectorToolInfo[] }>();
  private readonly reads = new Map<string, { succeeded: number; failed: number }>();
  /** The sign-ins, by connector, that have not ended or are still being completed; none of them rejects. */
  private readonly signIns = new Map<string, Set<Promise<void>>>();

  constructor(options: IConnectorRegistryOptions) {
    this.book = options.book;
    this.protocols = new Map(options.protocols.map((protocol) => [protocol.id, protocol]));
    this.cacheMs = options.toolCacheMs ?? DEFAULT_TOOL_CACHE_MS;
    this.now = options.now ?? Date.now;
    this.admitProvisionedRead = options.admitProvisionedRead;
  }

  private protocolOf(connector: IConnector): IConnectorProtocol {
    const protocol = this.protocols.get(connector.protocol);
    if (protocol === undefined) {
      throw new ConnectorRefusedError(`This agent has no "${connector.protocol}" adapter`);
    }
    return protocol;
  }

  private async toolsOf(
    connector: IConnector,
    refresh = false,
  ): Promise<readonly IConnectorToolInfo[]> {
    const cached = this.cache.get(connector.id);
    if (!refresh && cached !== undefined && this.now() - cached.at < this.cacheMs) {
      return cached.tools;
    }
    const tools = await this.protocolOf(connector).tools(connector);
    this.cache.set(connector.id, { at: this.now(), tools });
    return tools;
  }

  private viewTools(
    connector: IConnector,
    tools: readonly IConnectorToolInfo[],
  ): IConnectorToolView[] {
    return tools.map((tool) => ({
      ...tool,
      access: classifyTool(connector, tool),
      ...(Object.hasOwn(connector.decisions, tool.name) &&
        isDecision(connector.decisions[tool.name]) && { decision: connector.decisions[tool.name] }),
    }));
  }

  async view(id: string, options: { readonly refresh?: boolean } = {}): Promise<IConnectorView> {
    const connector = await this.book.existing(id);
    const status = await this.protocolOf(connector).status(connector);
    if (status.state !== 'connected') return { connector, status };
    try {
      const tools = await this.toolsOf(connector, options.refresh === true);
      return { connector, status, tools: this.viewTools(connector, tools) };
    } catch {
      // allow-fallback: a service that cannot be reached right now is shown as failed, not as an error page.
      return { connector, status: { state: 'failed', reason: 'unreachable' } };
    }
  }

  /** Read the local connection state without discovering tools from the service. */
  async status(id: string): Promise<IConnectorStatus> {
    const connector = await this.book.existing(id);
    return this.protocolOf(connector).status(connector);
  }

  async list(): Promise<readonly IConnectorView[]> {
    const connectors = await this.book.list();
    return Promise.all(connectors.map((connector) => this.view(connector.id)));
  }

  /**
   * Start the person's sign-in; the answer says where their browser goes. `complete` is what the host
   * does once the sign-in has ended, however it ended.
   */
  async signIn(
    id: string,
    context: ISignInContext,
    complete: () => Promise<void> = async () => undefined,
  ): Promise<ISignInStarted> {
    const connector = await this.book.existing(id);
    const auth = connector.auth ?? 'oauth';
    if (auth === 'none') throw new ConnectorRefusedError('This service needs no sign-in');
    if (auth === 'token') {
      if (context.token === undefined)
        throw new ConnectorRefusedError('Type the token for this service');
      if (context.clientSecret !== undefined) {
        throw new ConnectorRefusedError('A client secret belongs to an OAuth sign-in');
      }
    } else {
      if (context.token !== undefined)
        throw new ConnectorRefusedError('This service signs in with OAuth, not a token');
      if (context.origin === undefined)
        throw new ConnectorRefusedError('A sign-in needs the address of this page');
    }
    if (context.clientSecret !== undefined && connector.oauth?.clientId === undefined) {
      throw new ConnectorRefusedError('A client secret goes with the client id you registered');
    }
    this.cache.delete(id);
    const started = this.protocolOf(connector).signIn(connector, context);
    const settled = started.then(async ({ ended }) => {
      await ended;
      await complete();
    });
    // Known from the same moment the protocol knows it, so that a disconnect cuts short what it waits for.
    this.follow(id, settled);
    return { status: (await started).status, settled };
  }

  private follow(id: string, signIn: Promise<void>): void {
    const signIns = this.signIns.get(id) ?? new Set();
    this.signIns.set(id, signIns);
    const done = (): void => {
      signIns.delete(followed);
      if (signIns.size === 0) this.signIns.delete(id);
    };
    const followed: Promise<void> = signIn.then(done, done);
    signIns.add(followed);
  }

  /**
   * Resolves once the sign-ins that have begun until now are over: the credential is kept or gone, and
   * what the host does after one is done. A sign-in the person has yet to answer is waited for as long as
   * it waits for them, up to its time limit.
   */
  async settled(id: string): Promise<void> {
    await Promise.all(this.signIns.get(id) ?? []);
  }

  /**
   * Replace the token a `token` connector holds with a new one, keeping the connection. Only the
   * registry is asked, so a connector that does not sign in with a token, or a protocol that cannot
   * try a token apart from the one in use, is refused here and nowhere else.
   */
  async replaceToken(
    id: string,
    token: string,
    hooks: IReplaceTokenHooks,
  ): Promise<IReplaceTokenOutcome> {
    const connector = await this.book.existing(id);
    if ((connector.auth ?? 'oauth') !== 'token') {
      throw new ConnectorRefusedError('This service does not sign in with a token');
    }
    const protocol = this.protocolOf(connector);
    if (protocol.replaceToken === undefined) {
      throw new ConnectorRefusedError(
        'This service cannot replace its token without disconnecting',
      );
    }
    const outcome = await protocol.replaceToken(connector, token, hooks);
    if (outcome.replaced) this.cache.delete(id);
    return outcome;
  }

  async disconnect(id: string): Promise<IDisconnected> {
    const connector = await this.book.existing(id);
    this.cache.delete(id);
    // Those the sign-out cuts short: one that begins after it waits for the person, and is not waited for.
    const settled = this.settled(id);
    return { outcome: await this.protocolOf(connector).signOut(connector), settled };
  }

  /** Disconnect and forget a connector: the credential is deleted before anything else. */
  async remove(id: string): Promise<IDisconnectOutcome> {
    const connector = await this.book.existing(id);
    const { outcome } = await this.disconnect(id);
    await this.protocolOf(connector).forget(connector);
    await this.book.remove(id);
    return outcome;
  }

  async decide(id: string, tool: string, decision: TToolDecision | undefined): Promise<IConnector> {
    const connector = await this.book.decide(id, tool, decision);
    this.cache.delete(id);
    return connector;
  }

  /** One connector's tools as the model should see them. */
  async describe(id: string): Promise<IConnectorView> {
    const view = await this.view(id);
    if (view.tools === undefined) {
      throw new ConnectorRefusedError(this.notReady(view.connector, view.status));
    }
    return view;
  }

  private notReady(connector: IConnector, status: IConnectorStatus): string {
    return status.state === 'connected'
      ? `${connector.title} cannot be reached right now`
      : `${connector.title} is not connected (${status.state}); the person connects it from the Connectors tab`;
  }

  private async resolve(id: string, tool: string): Promise<IResolvedConnectorTool> {
    const connector = await this.book.existing(id);
    const protocol = this.protocolOf(connector);
    const status = await protocol.status(connector);
    if (status.state !== 'connected')
      throw new ConnectorRefusedError(this.notReady(connector, status));
    const provisioned = connector.readOnlyTools !== undefined;
    const credentialVersion = provisioned ? protocol.credentialVersion?.(connector) : undefined;
    // Cached annotations cannot authorize a provisioned call after the service changes its tools.
    let info = (await this.toolsOf(connector, provisioned)).find(
      (candidate) => candidate.name === tool,
    );
    if (info === undefined && !provisioned) {
      info = (await this.toolsOf(connector, true)).find((candidate) => candidate.name === tool);
    }
    if (info === undefined) {
      throw new ConnectorRefusedError(`${connector.title} has no tool named ${tool}`);
    }
    const current = provisioned ? await this.book.existing(id) : connector;
    if (provisioned && current.readOnlyTools === undefined)
      throw new ConnectorRefusedError('The provisioned read is blocked by the current policy');
    return {
      connector: current,
      protocol,
      descriptor: info,
      access: classifyTool(current, info),
      credentialVersion,
    };
  }

  private provisionedReadGuard({
    connector,
    protocol,
    descriptor,
    credentialVersion,
  }: IResolvedConnectorTool): TConnectorDispatchAdmission {
    const admit = this.admitProvisionedRead;
    if (
      admit === undefined ||
      protocol.admitsToolDispatch !== true ||
      protocol.credentialVersion === undefined
    ) {
      throw new ConnectorRefusedError('This service cannot admit a provisioned read at dispatch');
    }
    const checkCredential = (): void => {
      if (
        credentialVersion === undefined ||
        protocol.credentialVersion?.(connector) !== credentialVersion
      ) {
        throw new ConnectorRefusedError('The connector credential changed before dispatch');
      }
    };
    checkCredential();

    return async (send, request) => {
      if (request.tool !== descriptor.name)
        throw new ConnectorRefusedError('The provisioned tool changed before dispatch');
      return admit({
        connectorId: connector.id,
        validatePolicy: async () => {
          const current = await this.book.existing(connector.id);
          if (current.readOnlyTools === undefined || classifyTool(current, descriptor) !== 'read') {
            throw new ConnectorRefusedError(
              'The provisioned read is blocked by the current policy',
            );
          }
        },
        dispatch: () => {
          checkCredential();
          return send();
        },
      });
    };
  }

  /**
   * How many reads on a connector worked and how many did not (refused, errored or reported as an
   * error by the service), counted since this agent started. A caller that wants to know whether
   * a stretch of work could read compares the counts before and after.
   */
  readCounts(id: string): { readonly succeeded: number; readonly failed: number } {
    return this.reads.get(id) ?? { succeeded: 0, failed: 0 };
  }

  private noteRead(id: string, worked: boolean): void {
    const counts = this.reads.get(id) ?? { succeeded: 0, failed: 0 };
    this.reads.set(id, {
      succeeded: counts.succeeded + (worked ? 1 : 0),
      failed: counts.failed + (worked ? 0 : 1),
    });
  }

  /** Call a tool that only reads. A tool that writes is refused here, whatever the caller says it is. */
  read(
    id: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<IConnectorCallResult> {
    return this.callRead(id, tool, args, signal);
  }

  /** Use one connected provisioned web search. Choosing it needs no remote tool discovery. */
  async searchWeb(query: string, signal?: AbortSignal): Promise<IConnectorCallResult> {
    let selected: string | undefined;
    for (const connector of await this.book.list()) {
      if (!permitsWebSearch(connector)) continue;
      if ((await this.protocolOf(connector).status(connector)).state !== 'connected') continue;
      if (selected !== undefined) {
        throw new ConnectorRefusedError('More than one connected web search is available');
      }
      selected = connector.id;
    }
    if (selected === undefined) {
      throw new ConnectorRefusedError('No connected web search is enabled');
    }
    return this.callRead(
      selected,
      WEB_SEARCH_TOOL,
      { query },
      signal,
      ({ connector, descriptor }) => {
        if (!permitsWebSearch(connector) || !acceptsWebQuery(descriptor.inputSchema)) {
          throw new ConnectorRefusedError('The connected tool cannot accept a web search query');
        }
      },
    );
  }

  private async callRead(
    id: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    validate?: (resolved: IResolvedConnectorTool) => void,
  ): Promise<IConnectorCallResult> {
    try {
      const resolved = await this.resolve(id, tool);
      const { connector, protocol, access } = resolved;
      if (access === 'blocked') throw new ConnectorRefusedError(`${tool} is blocked by the person`);
      if (access !== 'read') {
        throw new ConnectorRefusedError(
          `${tool} changes or sends something, so it goes through ConnectorAct, which the person approves`,
        );
      }
      validate?.(resolved);
      const result = await protocol.call(connector, tool, args, {
        ...(signal !== undefined && { signal }),
        ...(connector.readOnlyTools !== undefined && {
          admitDispatch: this.provisionedReadGuard(resolved),
        }),
      });
      this.noteRead(id, !result.isError);
      return result;
    } catch (error) {
      this.noteRead(id, false);
      throw error;
    }
  }

  /** Call a tool that writes or sends. The person's approval is the caller's gate; a read tool is refused. */
  async act(
    id: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    admitDispatch?: TConnectorDispatchAdmission,
  ): Promise<IConnectorCallResult> {
    const { connector, protocol, access } = await this.resolve(id, tool);
    if (access === 'blocked') throw new ConnectorRefusedError(`${tool} is blocked by the person`);
    if (access !== 'write') {
      throw new ConnectorRefusedError(`${tool} only reads, so it goes through ConnectorRead`);
    }
    if (admitDispatch !== undefined && protocol.admitsToolDispatch !== true)
      throw new ConnectorRefusedError('This service cannot admit an action at dispatch');
    return protocol.call(connector, tool, args, {
      ...(signal !== undefined && { signal }),
      ...(admitDispatch !== undefined && { admitDispatch }),
    });
  }

  /** Let go of every connection. The sign-ins this cuts short are completed before it returns. */
  async close(): Promise<void> {
    const settled = [...this.signIns.keys()].map((id) => this.settled(id));
    await Promise.all([...this.protocols.values()].map((protocol) => protocol.close()));
    await Promise.all(settled);
  }
}
