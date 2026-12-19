import type { Directory } from './directory';
import type { Person } from './person/object';

/** What the Worker is configured with: bindings, variables and secrets. */
export interface IEnv {
  ASSETS: Fetcher;
  DIRECTORY: DurableObjectNamespace<Directory>;
  PERSON: DurableObjectNamespace<Person>;
  /** Absent in a local run, where mail is skipped. */
  CODES?: SendEmail;
  POST?: SendEmail;
  SIGN_IN_LIMITER?: RateLimit;
  SAY_LIMITER?: RateLimit;
  API_LIMITER?: RateLimit;
  MAIL_LIMITER?: RateLimit;
  PLATFORM_URL: string;
  /** A project key of the hosted platform (secret). */
  PLATFORM_KEY: string;
  /** At least 32 characters (secret). */
  SESSION_SECRET: string;
  PUBLIC_URL: string;
  /** Where the links of the visitor service that used to live here lead now. */
  VISITOR_DESK_URL: string;
  CODES_FROM: string;
  POST_FROM: string;
  /** `closed`: nobody new may sign in. Anything else is open. */
  SIGN_UP?: string;
  PUSH_PUBLIC_KEY: string;
  PUSH_PRIVATE_KEY?: string;
  /** Opens the live check's own account; the route does not exist without it (secret). */
  CHECK_TOKEN?: string;
  DAILY_UNITS: string;
  DAILY_SEARCHES: string;
  /** `"1"` prints sign-in codes on loopback instead of mailing them. */
  DEV_SHOW_CODES?: string;
}
