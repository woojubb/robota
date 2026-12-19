/**
 * How an agent looks things up on the web, as ports: the host names the search service and reads the
 * pages, so nothing here knows a company or touches a network. Each implementation bounds its own time,
 * stops when its signal aborts, and may throw; a failure is told to the agent and never ends its run.
 */

/** The tools' names, as the agent calls them and the steps show them. */
export const WEB_SEARCH = 'web_search';
export const READ_PAGE = 'read_page';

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
  options: { limit: number; signal: AbortSignal },
) => Promise<{ results: IWebResult[]; charge?: TWebCharge }>;

/** Why a page was not read; `not-allowed` is an address, or a redirect, the host may not reach. */
export type TPageRefusal = 'not-allowed' | 'unreachable' | 'not-text' | 'too-large' | 'empty';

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
  options: { maxChars: number; signal: AbortSignal },
) => Promise<IWebPage | { refused: TPageRefusal }>;

export interface IWebAccess {
  search: TWebSearch;
  readPage: TWebPageReader;
}

/** A page a step's result came from, for the caller to show. */
export interface IWebSource {
  title: string;
  url: string;
}
