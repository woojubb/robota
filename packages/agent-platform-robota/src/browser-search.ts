import { browserAddress, browserSearchForm, type IBrowserSearch } from './contract/browser.js';
import { privateKindIn } from './contract/withheld-words.js';
import { siteRequest } from './contract/site-request.js';

export const CREDENTIAL_QUERY =
  /\b(?:password|passcode|passwd|secret|otp|api[ -]?key|bearer|credentials?)\b|\bsk-|\ube44\ubc00\s*\ubc88\ud638|\uc778\uc99d\s*(?:\ubc88\ud638|\ucf54\ub4dc)|\ube44\ubc88/iu;

const TOPIC = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,79}$/u;
const SENSITIVE =
  /\b(?:session|token|pin|passport|ssn|my (?:phone|email|address))\b|[a-z0-9-]{20}|\p{N}{5}|^[\p{N} -]+$/iu;

/** Shared by explicit site searches and project-scoped general searches. */
export function sensitiveTopic(normalized: string): boolean {
  return CREDENTIAL_QUERY.test(normalized) || SENSITIVE.test(normalized);
}

export function publicSiteSearch(
  page: URL,
  observed: IBrowserSearch | undefined,
  input: string,
  withhold: readonly string[],
): { form: IBrowserSearch; url: URL } | undefined {
  const form = browserSearchForm(observed, page);
  if (!form || input.length > 1400 || /[\r\n]/u.test(input)) return;
  const request = siteRequest(input);
  if (!request || browserAddress(request.site, withhold)?.href !== page.href) return;
  const { term } = request;
  if (!term || term !== term.trim() || !TOPIC.test(term)) return;
  const normalized = term.normalize('NFKC');
  if (sensitiveTopic(normalized) || privateKindIn(term, withhold)) return;
  const target = new URL(form.action);
  target.searchParams.set(form.field, term);
  const url = browserAddress(target.href, withhold);
  return url ? { form, url } : undefined;
}
