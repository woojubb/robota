/**
 * A request the agent will not carry out, in the words the person is shown. A feature's own refusal
 * extends this, so the HTTP answer for it is known from the error alone: the status it carries.
 */
export class RefusedError extends Error {
  readonly status: number;

  constructor(reason: string, status = 400) {
    super(reason);
    this.name = 'RefusedError';
    this.status = status;
  }
}

/** How a lock words its refusal: the one who asks for the lock decides which error its own flow expects. */
export type TRefuse = (reason: string) => RefusedError;
