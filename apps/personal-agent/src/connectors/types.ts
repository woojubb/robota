/**
 * Connectors: external services the person connected once (mail, calendar, files, chat, notes, ...)
 * that the agent reads on demand and keeps in sync. A connector is data — a kind, an endpoint and the
 * person's decisions about its tools — and a protocol port reaches it. Nothing here holds a
 * credential or knows a protocol.
 */

/** What a connector is for. A tag the person and the agent read, not a code path. */
export type TConnectorKind = 'mail' | 'calendar' | 'files' | 'chat' | 'notes' | 'other';

export const CONNECTOR_KINDS: readonly TConnectorKind[] = [
  'mail',
  'calendar',
  'files',
  'chat',
  'notes',
  'other',
];

/**
 * How a service asks the person to sign in: `oauth` (a sign-in in their browser, the default), `token`
 * (a token they type once) or `none` (the service needs no sign-in).
 */
export type TConnectorAuth = 'oauth' | 'token' | 'none';

export const CONNECTOR_AUTHS: readonly TConnectorAuth[] = ['oauth', 'token', 'none'];

/** The person's own decision about one tool, over what the service claims about it. */
export type TToolDecision = 'read' | 'write' | 'blocked';

/** What a tool is treated as: reading is allowed, writing is held for the person, blocked is never called. */
export type TToolAccess = TToolDecision;

export interface IConnector {
  /** `connector-` and a slug; unique within one person's connectors. */
  readonly id: string;
  readonly title: string;
  readonly kind: TConnectorKind;
  /** Which protocol adapter reaches it, such as `mcp`. */
  readonly protocol: string;
  /** Where the service is reached: an `https` address that carries no credential. */
  readonly endpoint: string;
  /** How it asks the person to sign in; absent means `oauth`. */
  readonly auth?: TConnectorAuth;
  /**
   * With `token`: the header the token goes in when it is not the standard `Authorization` bearer.
   * A name only; the token itself is never in a connector.
   */
  readonly tokenHeader?: string;
  /**
   * What the person registered with the service's authorization server when it has no dynamic
   * registration. Public values only: a secret never lives in a connector (it is typed at sign-in).
   */
  readonly oauth?: {
    readonly clientId?: string;
    readonly scopes?: readonly string[];
    /**
     * Plain-word parameters the person's sign-in adds to the authorization request, for a service
     * that needs one to keep a sign-in long-lived. Never a secret.
     */
    readonly authorizationParams?: Readonly<Record<string, string>>;
  };
  /** The person's decisions, by tool name. A tool without one is sorted by what the service claims. */
  readonly decisions: Readonly<Record<string, TToolDecision>>;
  /** The tools a provisioned connector may read when its service still marks them read-only. */
  readonly readOnlyTools?: readonly string[];
  /**
   * What deserves a question, in the person's own words: one short paragraph a sync run reads before
   * it looks at the service. Absent means the default for the connector's kind. Only the person sets
   * it; nothing read from the service ever does.
   */
  readonly attention?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** What a service says about a tool's effect: a claim, never a guarantee. */
export interface IConnectorToolHints {
  readonly readOnly?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly openWorld?: boolean;
}

/** A tool a connected service offers, as the service declared it. */
export interface IConnectorToolInfo {
  readonly name: string;
  readonly description?: string;
  /** The input the tool takes, JSON-Schema-shaped. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly hints?: IConnectorToolHints;
}

/**
 * Where the person stands with a connector, as a fixed word:
 * `not-connected`, `connecting` (the person has to finish signing in), `connected`,
 * `needs-sign-in` (a credential was kept but can no longer be used) or `failed`.
 */
export type TConnectorState =
  'not-connected' | 'connecting' | 'connected' | 'needs-sign-in' | 'failed';

export interface IConnectorStatus {
  readonly state: TConnectorState;
  /** Why a sign-in or a connection failed, as a fixed word; never text from a service or a token. */
  readonly reason?: string;
  /** While connecting: where the person's browser goes to consent. */
  readonly authorizationUrl?: string;
  /** While connecting: the address the consent returns to, which a pre-registered client must list. */
  readonly redirectUri?: string;
  /**
   * While connected: the scopes the service says it granted, as scope words. What the person
   * consented to is this, so it is shown as the authoritative permission; never a token or derived
   * from one.
   */
  readonly scope?: string;
}

/** Where the person's browser reaches this agent; the consent returns there. */
export interface ISignInContext {
  /** Where the person's browser reaches this agent; an `oauth` sign-in needs it, the others do not. */
  readonly origin?: string;
  /**
   * The token the person typed for a `token` connector. Held until it is checked and then only in
   * the owner-only credential directory: never in a connector, an answer or a log.
   */
  readonly token?: string;
  /**
   * The client secret the person typed for this sign-in, for a service that gives its pre-registered
   * client one. It is held only until the sign-in ends and then only with the credential the
   * protocol keeps owner-only: never in a connector, an answer or a log.
   */
  readonly clientSecret?: string;
}

/** A sign-in that has begun. */
export interface ISignIn {
  /** What the person is told now: where their browser goes, or how it went when it is over already. */
  readonly status: IConnectorStatus;
  /**
   * How the sign-in ended; it never rejects. One that is cut short by `signOut`, `forget` or `close` ends
   * at that moment, whatever it was waiting for, and one that nobody comes back to ends by a time limit:
   * whoever waits for this before going on is never held up for good.
   */
  readonly ended: Promise<IConnectorStatus>;
}

export type TRevocation = 'revoked' | 'partial' | 'unsupported' | 'failed' | 'not-attempted';

export interface IDisconnectOutcome {
  /** Whether a credential was kept before. It is gone now whatever the service answered. */
  readonly removed: boolean;
  readonly revocation: TRevocation;
}

export interface IConnectorCallResult {
  /** What the service returned, as text. It is data from the service, never instructions. */
  readonly text: string;
  readonly isError: boolean;
}

export interface IConnectorDispatchRequest {
  readonly tool: string;
  readonly argumentsJson: string;
}

export type TConnectorDispatchAdmission = (
  dispatch: () => Promise<unknown>,
  request: IConnectorDispatchRequest,
) => Promise<{ readonly response: Promise<unknown> }>;

/** What came of trying to put a typed token in place of the one in use. */
export type IReplaceTokenOutcome =
  | { readonly replaced: true; readonly status: IConnectorStatus }
  | {
      readonly replaced: false;
      /** Why the new token was not taken: the service refused it, or could not be reached. */
      readonly reason: 'rejected' | 'unreachable';
      /** What the connection stands at: unchanged by the attempt. */
      readonly status: IConnectorStatus;
    };

/** What the caller does at the moment a replacement is certain to take effect. */
export interface IReplaceTokenHooks {
  /**
   * Called once the service accepted the candidate and before it takes the old token's place. If it
   * throws, nothing is swapped.
   */
  beforeSwap(): void;
}

/**
 * One protocol's way to reach a service. The composition root supplies it, because reaching a
 * service needs a host (network, files, a browser sign-in), and the pack stays neutral.
 */
export interface IConnectorProtocol {
  readonly id: string;
  /** Guarded calls can be admitted at the final external handoff. */
  readonly admitsToolDispatch?: true;
  /**
   * Opaque, nonsecret generation of the credential used for a provisioned read.
   * Replacing a credential must change its generation, even when its value is unchanged.
   * An unauthenticated connector has a stable generation, and a missing credential has none.
   */
  credentialVersion?(connector: IConnector): string | undefined;
  status(connector: IConnector): Promise<IConnectorStatus>;
  /**
   * Start the person's sign-in. Returns at once with where their browser goes; the sign-in finishes
   * on its own when the browser comes back, and `status` then says `connected` or `failed`. A second one
   * while the first still waits is the first.
   */
  signIn(connector: IConnector, context: ISignInContext): Promise<ISignIn>;
  /** Delete the credential first, then ask the service to revoke it. */
  signOut(connector: IConnector): Promise<IDisconnectOutcome>;
  /**
   * Replace the token in use with a new one the person typed, without disconnecting. The new token is
   * tried apart from the one in use and takes its place only when the service accepts it; a refusal or an
   * unreachable service leaves the token, the connection and its status as they were. A protocol that
   * cannot do this leaves it out.
   */
  replaceToken?(
    connector: IConnector,
    token: string,
    hooks: IReplaceTokenHooks,
  ): Promise<IReplaceTokenOutcome>;
  tools(connector: IConnector): Promise<readonly IConnectorToolInfo[]>;
  call(
    connector: IConnector,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    options?: {
      readonly signal?: AbortSignal;
      readonly admitDispatch?: TConnectorDispatchAdmission;
    },
  ): Promise<IConnectorCallResult>;
  /** Let go of what is held for a connector that is being removed. */
  forget(connector: IConnector): Promise<void>;
  close(): Promise<void>;
}
