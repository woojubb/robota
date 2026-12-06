import type { IConnectionKindView } from '../contracts/index.js';

/**
 * A capability is a named, versioned kind of work. The platform admits, meters and recovers runs of any
 * capability; only the capability knows what its request means and what one unit of usage is.
 */
export interface ICapabilityContext {
  projectId: string;
  /** The project's connections by name and kind, so a request naming one that is missing is refused. */
  connections: readonly { name: string; kind: string }[];
}

export interface ICapability<TRequest = unknown> {
  /** `<name>@<version>` */
  readonly id: string;
  /** What one unit of usage is, such as `token`. */
  readonly unit: string;
  /** Validate and complete a raw request. Throws a `DomainError` the caller can act on. */
  normalize(raw: unknown, context: ICapabilityContext): TRequest | Promise<TRequest>;
  /** The public description; include `example`, a valid request, so a generic console can offer it. */
  describe(): Record<string, unknown>;
  /**
   * Validate a caller's answer to an action this capability's executor asked (`actionRequest`). A
   * capability without it never waits for its caller, and answers to its runs are refused.
   */
  normalizeAnswer?(raw: unknown, actionRequest: unknown): unknown;
}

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
}
