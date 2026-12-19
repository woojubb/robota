/**
 * A request the agent will not carry out, in the words the person is shown. A feature's own refusal
 * extends this, so the HTTP answer for it is known from the error alone: the status it carries.
 */
export class RefusedError extends Error {
  readonly status: number;
  /** What the answer carries beside the reason, such as the record the refusal is about. */
  readonly extra: Readonly<Record<string, unknown>>;

  constructor(reason: string, status = 400, extra: Readonly<Record<string, unknown>> = {}) {
    super(reason);
    this.name = 'RefusedError';
    this.status = status;
    this.extra = extra;
  }
}

/** How a lock words its refusal: the one who asks for the lock decides which error its own flow expects. */
export type TRefuse = (reason: string) => RefusedError;
