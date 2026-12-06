/**
 * A capability is a named, versioned kind of work. The platform admits, meters and recovers runs of any
 * capability; only the capability knows what its request means and what a unit is.
 */
export interface ICapability {
  /** `<name>@<version>` */
  readonly id: string;
  /** Validate and complete a raw request. Throws a `DomainError` the caller can act on. */
  normalize(raw: unknown): unknown;
  /** The public description exposed by the capabilities route. */
  describe(): Record<string, unknown>;
}
