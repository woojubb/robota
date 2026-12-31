import { siteRequest } from '@robota-sdk/agent-platform-robota/contract';

import { readingIntent } from '../../shared/requested-site';
import type { IHistoryEntry } from '../person/ports';

const RETRY =
  /^(?:(?:please\s+)?(?:try (?:it )?again|retry|what about (?:my )?love(?: life)?)|(?:\uadf8\ub7fc\s*)?(?:\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4)(?:\uc740|\ub3c4|\ub9cc)?|(?:\ub124\uc774\ubc84\uc5d0\uc11c\s*)?(?:\ub2e4\uc2dc|\ud55c\s*\ubc88\s*\ub354)\s*(?:\ub124\uc774\ubc84\uc5d0\uc11c\s*)?(?:\uc2dc\ub3c4|\uac80\uc0c9)?\s*(?:\ud574\s*(?:\uc918|\ubd10|\uc8fc\uc138\uc694|\ubd10\uc918))?)[.!?]*$/iu;

type TSource = 'local' | 'lookup' | 'handoff' | 'previous' | 'passage' | 'clarify';

function source(text: string) {
  return readingIntent(text) ?? (siteRequest(text) ? 'lookup' : 'local');
}

/** A retry can preserve a restriction, but never supply an address or permission to send data. */
export function readingSource(input: string, history: readonly IHistoryEntry[]): TSource {
  if (RETRY.test(input.trim())) {
    const previous = history
      .filter(({ role }) => role === 'user')
      .slice(-2)
      .reverse();
    const prior = previous.find(({ text }) => !RETRY.test(text.trim()));
    if (prior) {
      const intent = source(prior.text);
      if (intent === 'handoff') return 'previous';
      if (intent === 'passage') return 'passage';
      if (intent === 'lookup') return 'clarify';
    }
  }
  return source(input);
}
