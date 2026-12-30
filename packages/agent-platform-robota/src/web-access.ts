/**
 * How an agent looks things up on the web, as ports: the host names the search service and reads the
 * pages, so nothing here knows a company or touches a network. Each implementation bounds its own time,
 * stops when its signal aborts, and may throw; a failure is told to the agent and never ends its run.
 */

import type { IBrowserCapture, IWebSource } from './contract/agent-run.js';
import type { IBrowserSearch, IBrowserTarget } from './contract/browser.js';
export type { IWebSource } from './contract/agent-run.js';
export type { IBrowserSearch, IBrowserTarget } from './contract/browser.js';

/** Everything needed to navigate after the caller answers. No pixels or live browser session. */
export interface IBrowserPosition {
  url: string;
  offset: number;
  links: string[];
  search?: IBrowserSearch;
}

/** What a run has used of the web, kept with it while it waits for its caller. */
export interface IWebUse {
  searches: number;
  /** Project profiles keep their original weather allowance when web lookup is enabled. */
  weather?: number;
  pages: number;
  /** Addresses it asked for that may not be opened. */
  refused: number;
  /** The addresses its searches returned. */
  found: string[];
  position?: IBrowserPosition;
  /** Keep later rounds from substituting another lookup for a missing observation. */
  observationUnavailable?: boolean;
}

export interface IWebOutcome {
  text: string;
  isError: boolean;
  sources?: IWebSource[];
  capture?: IBrowserCapture;
}

export interface IWebResult {
  title: string;
  url: string;
  /** The part of the page that answers the query. */
  text: string;
  publishedAt?: string;
}

/** What a search was charged, as the usage of a run states it for its model calls. */
export type TWebCharge = {
  /** What the services themselves stated they debited, in millionths of a dollar, never an estimate. */
  chargeMicroUsd?: number;
  /** How many calls that sum leaves out, because they stated no charge. */
  unstatedCharges?: number;
};

/** A search that did not work, for one that can say what it was charged all the same. */
export class WebSearchError extends Error {
  constructor(
    message: string,
    readonly charge: TWebCharge,
    /** A permission check interrupted the lookup. Only earlier attempts could have incurred charges. */
    readonly interruption?: { cause: unknown },
  ) {
    super(message);
  }
}

/**
 * The charge is absent where a search costs nothing. One that throws anything but a `WebSearchError`
 * counts as a charge nobody stated.
 */
export type TWebSearch = (
  query: string,
  options: {
    limit: number;
    signal: AbortSignal;
    /** Recheck before each external attempt, including fallback to another recipient. */
    beforeAttempt?: () => Promise<void>;
  },
) => Promise<{
  results: IWebResult[];
  charge?: TWebCharge;
  /** A fallback's total debit may include earlier attempts that returned no results. */
  paidResult?: boolean;
}>;

/** Why a page was not read; `not-allowed` is an address, or a redirect, the host may not reach. */
export type TPageRefusal =
  'not-allowed' | 'unreachable' | 'render-unavailable' | 'not-text' | 'too-large' | 'empty';

export interface IWebPage {
  /** Where the page was read, after redirects. */
  url: string;
  title: string;
  text: string;
  /** The page goes on past `text`. */
  cut: boolean;
}

export type TWebPageReader = (
  url: URL,
  options: {
    maxChars: number;
    signal: AbortSignal;
    /** When present, apply the public browser address policy to every redirect as well. */
    browserWithhold?: readonly string[];
  },
) => Promise<IWebPage | { refused: TPageRefusal }>;

interface ICityReport {
  text: string;
  source: IWebSource;
}

export type TForecast = (
  city: string,
  day: 'today' | 'tomorrow',
  signal: AbortSignal,
) => Promise<ICityReport>;

/** A recent measurement with its observation time. Reject if unavailable, never substitute a prediction. */
export type TObservation = (city: string, signal: AbortSignal) => Promise<ICityReport>;

export interface IWeatherAccess {
  forecast?: TForecast;
  observation?: TObservation;
}

/** A public viewport. A host may report a single visible GET search form without any values. */
export interface IBrowserPage {
  url: string;
  title: string;
  text: string;
  links: { name: string; url: string }[];
  search?: IBrowserSearch;
  capture: IBrowserCapture;
  interaction?: IBrowserInteraction;
}

/** Local to one execution. The host consumes a frame at most once and releases unused frames. */
export interface IBrowserInteraction {
  targets: IBrowserTarget[];
  click(
    x: number,
    y: number,
    signal: AbortSignal,
  ): Promise<IBrowserPage | { refused: TPageRefusal }>;
  release(): Promise<void>;
}

/** The host isolates rendering and enforces public egress on every request and redirect. */
export type TBrowserReader = (
  url: URL,
  options: {
    signal: AbortSignal;
    offset: number;
    withhold?: readonly string[];
    interactive?: boolean;
  },
) => Promise<IBrowserPage | { refused: TPageRefusal }>;

export interface IWebAccess {
  search: TWebSearch;
  /** The host has no paid destination, even on fallback. */
  freeSearchOnly?: boolean;
  readPage: TWebPageReader;
  browser?: TBrowserReader;
  /** An independent renderer. Missing support must never dispatch to the default. */
  testBrowser?: TBrowserReader;
}
