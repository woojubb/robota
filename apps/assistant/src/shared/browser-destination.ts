import { browserAddress, pageAddress } from '@robota-sdk/agent-platform-robota/contract';

import type { IBrowserFrame } from './contract/thread';

// Only people can choose these conventional destinations. This never grants model access.
const LOCAL_STEP = /^(?:auth|log[-_]?in|sign[-_]?in|check[-_]?out|pay(?:ments?)?|forms?)$/iu;
const QUERY = new Set(['client', 'lang', 'locale', 'page', 'q', 'query', 's', 'search', 'keyword']);

export function checkedAddress(raw: string): URL | undefined {
  if (raw.length > 1024 || !/^https:\/\/[a-z0-9.-]+(?:\/[^#\\\s]*)?$/iu.test(raw)) return;
  const url = pageAddress(raw);
  const address = raw.replace(/^https:\/\/[^/]+/iu, (origin) => origin.toLowerCase());
  if (!url || (url.href !== address && url.origin !== address)) return;
  for (const [name, value] of url.searchParams) {
    if (!QUERY.has(name) || !/^[\p{L}\p{M}\p{N} ._-]{1,120}$/u.test(value)) return;
  }
  if (browserAddress(raw)) return url;
  // Apply the public policy to everything except an explicit local-only subdomain or path segment.
  // Only the person's original address can ever be displayed or opened.
  const labels = url.hostname.split('.');
  if (labels.length > 2 && LOCAL_STEP.test(labels[0] ?? '')) labels.shift();
  const path = url.pathname
    .split('/')
    .filter((part) => !LOCAL_STEP.test(part.replace(/\.(?:html|php)$/iu, '')))
    .join('/');
  return browserAddress('https://' + labels.join('.') + (path || '/') + url.search)
    ? url
    : undefined;
}

const HOME_KO =
  /^(?:\ub124\uc774\ubc84|naver)(?:\s*(?:\ud648\ud398\uc774\uc9c0|\ud648|\uba54\uc778|\ud398\uc774\uc9c0|\uc0ac\uc774\ud2b8))?(?:\uc744|\ub97c)?\s*(?:\uc880\s*)?(?:\uc5f4\uc5b4|\ub744\uc6cc|\ucf1c|\ubcf4\uc5ec)(?:\s*(?:\uc918|\ubd10|\uc8fc\uc138\uc694|\uc8fc\ub77c))?[.!?]?$/iu;
const HOME_EN =
  /^(?:please\s+)?(?:open|visit|show(?: me)?)\s+(?:the\s+)?naver(?:['’]s)?(?:\s+(?:home\s?page|page|site|website))?[.!?]?$/iu;

/** A whole-message navigation request may suggest a review, never an automatic visit. */
export function namedHomepage(text: string): URL | undefined {
  const request = text.trim().normalize('NFC');
  if (HOME_KO.test(request) || HOME_EN.test(request)) return checkedAddress('https://www.naver.com/');
  return undefined;
}

/** Keep an explicit address verbatim. Do not build links from partial URLs. */
export function personDestination(text: string): URL | undefined {
  const home = namedHomepage(text);
  if (home) return home;
  const words = text.split(/\s+/u).filter((word) => /^https?:\/\//iu.test(word));
  return words.length === 1 && words[0] ? checkedAddress(words[0]) : undefined;
}

export function previewDestination(frame: IBrowserFrame): URL | undefined {
  if (!frame.url || !browserAddress(frame.url)) return;
  const url = checkedAddress(frame.url);
  return url?.hostname === frame.site ? url : undefined;
}
