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

// Select the destination before validating the term. An invalid term cannot authorize a
// fallback to another search service, even if the model repeats only a fragment of it.
export function siteRequest(input: string) {
  const match = QUOTED.exec(input.trim().replace(/[.!?]$/u, ''));
  if (!match) return;
  const site = askedSite(match[1].trim(), match[4].trim());
  if (site && /^https:\/\//iu.test(site)) return { site, term: match[2] ?? match[3] };
  return undefined;
}
