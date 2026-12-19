import type { DeskData } from './desk-data';

/** What the Worker is configured with: bindings, variables and secrets. */
export interface IEnv {
  ASSETS: Fetcher;
  DATA: DurableObjectNamespace<DeskData>;
  /** Absent in a local run, where sending mail is skipped. */
  EMAIL?: SendEmail;
  CHAT_LIMITER?: RateLimit;
  SIGN_IN_LIMITER?: RateLimit;
  MAIL_LIMITER?: RateLimit;
  IMPORT_LIMITER?: RateLimit;
  PLATFORM_URL: string;
  /** A project key of the hosted platform (secret). */
  PLATFORM_KEY: string;
  /** At least 32 characters (secret). */
  SESSION_SECRET: string;
  PUBLIC_URL: string;
  /** The hostname the service had before and still answers at, for what was given out with it. */
  FORMER_HOST?: string;
  MAIL_FROM: string;
  OPERATOR_EMAIL?: string;
  /** Lets the operator take an agent down; the route does not exist without it (secret). */
  OPERATOR_TOKEN?: string;
  /** `locale:slug` pairs, space-separated: the agents the landing page talks to. */
  GUIDE_AGENTS?: string;
  /** `closed`: nobody new may sign in; whoever has an account still may. Anything else is open. */
  SIGN_UP?: string;
  /** What the platform project's day is worth in units (the number the project has). */
  DAILY_UNITS?: string;
  /** `"1"` prints sign-in codes on loopback instead of mailing them. */
  DEV_SHOW_CODES?: string;
}
