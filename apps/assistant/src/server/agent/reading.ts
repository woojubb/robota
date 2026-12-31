import { siteRequest } from '@robota-sdk/agent-platform-robota/contract';

import { readingFocus, readingIntent } from '../../shared/requested-site';
import type { IHistoryEntry } from '../person/ports';

const RETRY =
  /^(?:(?:please\s+)?(?:try (?:it )?again|retry|what about (?:my )?love(?: life)?)|(?:\uadf8\ub7fc\s*)?(?:\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4)(?:\uc740|\ub3c4|\ub9cc)?|(?:\ub124\uc774\ubc84\uc5d0\uc11c\s*)?(?:\ub2e4\uc2dc|\ud55c\s*\ubc88\s*\ub354)\s*(?:\ub124\uc774\ubc84\uc5d0\uc11c\s*)?(?:\uc2dc\ub3c4|\uac80\uc0c9)?\s*(?:\ud574\s*(?:\uc918|\ubd10|\uc8fc\uc138\uc694|\ubd10\uc918))?)[.!?]*$/iu;

const CHECK_AGAIN =
  /^(?:\ub124\uc774\ubc84(?:\uc5d0\uc11c|\ub85c)?\s*(?:\uc9c1\uc811\s*)?(?:\ud655\uc778|\uac80\uc0c9)\s*\ud574\s*(?:\uc918|\uc8fc\uc138\uc694|\ubd10|\ubd10\uc918)|(?:please\s+)?(?:check|search|try)\s+(?:it\s+)?(?:on\s+)?naver(?:\s+(?:directly|again))?)[.!?]*$/iu;
// Joining two parts of the same reading is still a single request.
const COMBINED_FOCUS = /\band\s+(?:(?:my|the)\s+)?(?:love(?:\s+life)?|romance|relationships?)\b/giu;
const OTHER_TASK =
  /\uc77c\uc815|\uc54c\ub9bc|\uae30\uc5b5|\uc608\uc57d|\ub0a0\uc528|\uae30\uc628|\uba54\uc77c|\ubcf4\ub0b4|\uc0ad\uc81c|\uc800\uc7a5|\ucd94\uac00|\ub2e4\ub978|\ube44\uad50|\ubc88\uc5ed|\uc774\uc720|\uc65c|\uc5b4\ub5bb\uac8c|\ubabb|\uacc4\uc0b0|\ub274\uc2a4|\uae30\ub85d|\uc791\uc131|\uacf5\uc720|\uc2dc\uac04|\ud658\uc728|\uc8fc\uc2dd|\b(?:and|also|then|why|how|compare|translate|calendar|remind|remember|email|weather|schedule|calculate|news|send|save|share|delete|write|create)\b/iu;

const singleTask = (text: string) =>
  !OTHER_TASK.test(text.normalize('NFC').replace(COMBINED_FOCUS, ' '));
const retry = (text: string) => RETRY.test(text.trim()) || CHECK_AGAIN.test(text.trim());

type TSource = 'local' | 'lookup' | 'handoff' | 'previous' | 'passage' | 'clarify';

function source(text: string) {
  return readingIntent(text) ?? (siteRequest(text) ? 'lookup' : 'local');
}

/** Only a chain of short requests by the person can carry a source forward. Never infer a
 * reading from an assistant's reply, or let a run of retries silently switch to a local fortune. */
function priorReading(input: string, history: readonly IHistoryEntry[]) {
  let focus = readingFocus(input);
  for (const entry of history.slice().reverse()) {
    if (entry.role !== 'user') continue;
    if (readingFocus(entry.text) === 'love') focus = 'love';
    if (!retry(entry.text)) return { source: source(entry.text), focus, text: entry.text };
  }
  return undefined;
}

/** A card cannot run a search. Keep messages with other tasks on the normal agent path. */
export function guidedReading(input: string, history: () => IHistoryEntry[]) {
  if (!retry(input)) {
    if (readingIntent(input) === 'handoff' && singleTask(input)) return readingFocus(input);
    return undefined;
  }
  const prior = priorReading(input, history());
  return prior?.source === 'handoff' && singleTask(prior.text) ? prior.focus : undefined;
}

export function readingSource(input: string, history: readonly IHistoryEntry[]): TSource {
  if (retry(input)) {
    const intent = priorReading(input, history)?.source;
    if (intent === 'handoff') return 'previous';
    if (intent === 'passage') return 'passage';
    if (intent === 'lookup') return 'clarify';
  }
  return source(input);
}
