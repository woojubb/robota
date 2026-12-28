import { browserAddress, browserSearchForm, type IBrowserSearch } from './contract/browser.js';
import { privateKindIn } from './contract/withheld-words.js';

// Require the entire request to designate one public term and one address. A quote in a longer
// conversation, a refusal to search, or a model-supplied substring cannot authorize disclosure.
const QUOTED = /^([^"“”]*)(?:"([^"“”]+)"|“([^"“”]+)”)([^"“”]*)$/u;
const SEARCH = /^(?:please )?search(?: for)?$/iu;
const ON_SITE = /^(?:on|at|in) (https:\/\/\S+)$/iu;
const AFTER_SITE = /^(https:\/\/\S+) (?:please )?search(?: for)?$/iu;
const KOREAN_SEARCH =
  /^(?:\uc744|\ub97c)?\s*\uac80\uc0c9(?:\ud574\s?\uc918|\ud574\s?\uc8fc\uc138\uc694)?$/u;
const KOREAN_TERM = /\uac80\uc0c9\uc5b4\s*:?$/u;
const AT = /\uc5d0\uc11c$/u;

function askedSite(before: string, after: string): string | undefined {
  if (SEARCH.test(before)) return ON_SITE.exec(after)?.[1];
  if (KOREAN_SEARCH.test(after)) return before.replace(AT, '').trimEnd();
  if (after) return;
  if (KOREAN_TERM.test(before))
    return before.replace(KOREAN_TERM, '').trimEnd().replace(AT, '').trimEnd();
  return AFTER_SITE.exec(before)?.[1];
}

const TOPIC = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,79}$/u;
const SENSITIVE =
  /\b(?:password|passcode|passwd|secret|otp|api[ -]?key|session|token|pin|bearer|credentials?|passport|ssn|my (?:phone|email|address))\b|\bsk-|\ube44\ubc00\ubc88\ud638|\uc778\uc99d\ubc88\ud638|\ube44\ubc88|[a-z0-9-]{20}|\p{N}{5}|^[\p{N} -]+$/iu;

export function publicSiteSearch(
  page: URL,
  observed: IBrowserSearch | undefined,
  input: string,
  withhold: readonly string[],
): { form: IBrowserSearch; url: URL } | undefined {
  const form = browserSearchForm(observed, page);
  if (!form || input.length > 1400 || /[\r\n]/u.test(input)) return;
  const match = QUOTED.exec(input.trim().replace(/[.!?]$/u, ''));
  if (!match) return;
  const term = match[2] ?? match[3];
  if (
    !term ||
    term !== term.trim() ||
    !TOPIC.test(term) ||
    SENSITIVE.test(term.normalize('NFKC')) ||
    privateKindIn(term, withhold)
  )
    return;
  const site = askedSite(match[1].trim(), match[4].trim());
  if (!site || browserAddress(site, withhold)?.href !== page.href) return;
  const target = new URL(form.action);
  target.searchParams.set(form.field, term);
  const url = browserAddress(target.href, withhold);
  return url ? { form, url } : undefined;
}
