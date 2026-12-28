import type { IConnectionField, IConnectionKindView } from '../contracts/index.js';
import type { IConnectionAttention } from './records.js';

/**
 * A capability is a named, versioned kind of work. The platform admits, meters and recovers runs of any
 * capability; only the capability knows what its request means and what one unit of usage is.
 */
export interface ICapabilityContext {
  projectId: string;
  /** The account that owns the project; absent for one an operator made. */
  ownerId?: string;
  /** Public settings for this project's named connections. No credential or secret metadata. */
  connections: readonly { name: string; kind: string; config?: Record<string, unknown> }[];
}

export interface ICapability<TRequest = unknown> {
  /** `<name>@<version>` */
  readonly id: string;
  /** What one unit of usage is, such as `token`. */
  readonly unit: string;
  /** Validate and complete a raw request. Throws a `DomainError` the caller can act on. */
  normalize(raw: unknown, context: ICapabilityContext): TRequest | Promise<TRequest>;
  /**
   * Refuse a complete request that could not be carried out, with a `DomainError`. Only a new run is
   * judged: a submission that repeats an existing run is answered with it, so a rule made later never
   * takes a caller's run away. It is synchronous and not awaited, so it judges by the request and the
   * context alone.
   */
  check?(request: TRequest, context: ICapabilityContext): void;
  /** The public description; include `example`, a valid request, so a generic console can offer it. */
  describe(): Record<string, unknown>;
  /** Describe this project's options without returning identifiers, connection settings or credentials. */
  describeAccess?(context: ICapabilityContext, available: boolean): Record<string, unknown>;
  /**
   * Validate a caller's answer to an action this capability's executor asked (`actionRequest`). A
   * capability without it never waits for its caller, and answers to its runs are refused.
   */
  normalizeAnswer?(raw: unknown, actionRequest: unknown): unknown;
}

/** Owner consent records belong only to projects with an account owner. */
export const isMemberField = (field: IConnectionField): boolean =>
  field.memberOnly === true || field.memberConsentFor !== undefined;

/**
 * A kind of connection a project can define, such as an MCP server. The kit stores connections of any
 * kind; the kind decides what a valid one is. `normalize` validates and completes the public config and
 * the secrets (which it receives only when the caller sent them) and throws a `DomainError` otherwise.
 */
export interface IConnectionKind {
  readonly kind: string;
  describe(): Omit<IConnectionKindView, 'kind'>;
  normalize(
    config: Record<string, unknown>,
    secrets: Record<string, string> | undefined,
  ): { config: Record<string, unknown>; secrets?: Record<string, string> };
  /** For a kind whose connections can get their secrets by a person signing in through the browser. */
  signIn?: IConnectionSignIn;
}

/** Where a sign-in sends the person back to, and the document that names this platform as a client. */
export interface ISignInEndpoints {
  redirectUri: string;
  /** An https URL serving this platform's client metadata, for services that accept one as a client id. */
  clientMetadataUrl: string;
}

/**
 * A browser sign-in that ends in a connection's secrets, such as an OAuth authorization. The kit keeps
 * what `begin` returns as `pending`, sealed in a cookie only that browser holds, until `complete`.
 */
export interface IConnectionSignIn {
  /**
   * `none` when this connection's config does not sign in; otherwise whether it has signed in, or is
   * finishing a sign-in in a run.
   */
  status(
    config: Record<string, unknown>,
    secretNames: readonly string[],
    attention?: IConnectionAttention,
  ): 'none' | 'needed' | 'signed_in' | 'more_consent' | 'finishing';
  begin(
    input: ISignInEndpoints & {
      config: Record<string, unknown>;
      /** The stored secrets by name; a sign-in never reads their values. */
      secretNames: readonly string[];
      state: string;
      /** A note a run left, such as the consent the service asked for. */
      attention?: IConnectionAttention;
    },
  ): Promise<{ url: string; pending: Record<string, string> }>;
  /**
   * The document that names this platform as the service's client, served at `clientMetadataUrl` for
   * services that know a client by such a document.
   */
  clientMetadata?(input: ISignInEndpoints & { clientName: string }): Record<string, unknown>;
  /** What to store, from what the service sent back and what `begin` kept. */
  complete(
    input: ISignInEndpoints & {
      name: string;
      config: Record<string, unknown>;
      secretNames: readonly string[];
      pending: Record<string, string>;
      query: Record<string, string>;
    },
  ): Promise<ISignInOutcome>;
}

/** What a sign-in's return stores, and the run that finishes it when only an executor can. */
export interface ISignInOutcome {
  /** These replace the connection's secrets, except the stored ones `keepSecrets` names. */
  secrets: Record<string, string>;
  /** Stored secrets kept beside `secrets`, such as a client secret the gateway may not read. */
  keepSecrets?: readonly string[];
  /**
   * A run submitted once `secrets` are stored, for a step that needs a stored secret, such as
   * exchanging a code with a client secret: only the executor holding a run reads those.
   */
  finish?: { capability: string; request: unknown };
}
