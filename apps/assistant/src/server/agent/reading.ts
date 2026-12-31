import { siteRequest } from '@robota-sdk/agent-platform-robota/contract';

import { LIMITS } from '../../shared/contract';
import {
  READING_CONTEXT_MS,
  readingDateInput,
  readingFocus,
  readingIntent,
} from '../../shared/requested-site';
import type { IHistoryEntry, IThread, IWaitingWords } from '../person/ports';
import { HANGUL } from './sentences';

const RETRY =
  /^(?:(?:please\s+)?(?:try (?:it )?again|retry|what about (?:my )?love(?: life)?)|(?:\uadf8\ub7fc\s*)?(?:\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4)(?:\uc740|\ub3c4|\ub9cc)?|(?:\ub124\uc774\ubc84\uc5d0\uc11c\s*)?(?:\ub2e4\uc2dc|\ud55c\s*\ubc88\s*\ub354)\s*(?:\ub124\uc774\ubc84\uc5d0\uc11c\s*)?(?:\uc2dc\ub3c4|\uac80\uc0c9)?\s*(?:\ud574\s*(?:\uc918|\ubd10|\uc8fc\uc138\uc694|\ubd10\uc918))?)[.!?]*$/iu;

const CHECK_AGAIN =
  /^(?:\ub124\uc774\ubc84(?:\uc5d0\uc11c|\ub85c)?\s*(?:\uc9c1\uc811\s*)?(?:\ud655\uc778|\uac80\uc0c9)\s*\ud574\s*(?:\uc918|\uc8fc\uc138\uc694|\ubd10|\ubd10\uc918)|(?:please\s+)?(?:check|search|try)\s+(?:it\s+)?(?:on\s+)?naver(?:\s+(?:directly|again))?)[.!?]*$/iu;

// Delegation only continues a human request. It grants no permission to open or fill the form.
const DELEGATE =
  /^(?:(?:please\s+)?(?:(?:can|could|would)\s+you\s+|you\s+)?(?:do|check|look up)\s+(?:it|this|that)(?:\s+(?:for me|yourself))?(?:\s+please)?|(?:\uadf8\ub7fc\s*)?(?:\ub108\uac00|\ub2c8\uac00|\ub124\uac00|\ub108|\ub124|\uc9c1\uc811|\ub300\uc2e0)\s*(?:\uc880\s*)?(?:(?:\uc9c1\uc811|\ub300\uc2e0)\s*)?(?:(?:\ud655\uc778|\uac80\uc0c9|\uc2dc\ub3c4)\s*)?\ud574\s*(?:\uc918\uc694?|\ubd10|\uc8fc\uc138\uc694|\uc904\ub798\uc694?|\uc8fc\uc2e4\ub798\uc694?)?)[.!?]*$/iu;

// Completing locally consumes the entire turn. Leave any unrecognized words for the agent.
const READING_WORDS =
  /\b(?:naver|home(?:page)?|page|website|today(?:['\u2019]s)?|daily|fortune|horoscope|love|life|romantic|romance|relationships?|reading|section|result|open|go|search|look\s+up|find|show|check|get|read|tell|use|please|can|could|you|my|me|for|from|on|to|the|and|about|what\s+about|i\s+want\s+to\s+know|focus|especially|particularly|directly|again)\b/giu;
const TOPICS =
  /\ub124\uc774\ubc84|\ud648\ud398\uc774\uc9c0|\uc0ac\uc774\ud2b8|\uac80\uc0c9\ucc3d|\uc624\ub298|\uc6b4\uc138|\uc560\uc815\uc6b4?|\uc5f0\uc560\uc6b4?|\uacb0\uacfc|\ubd80\ubd84|\uc911\uc2ec/gu;
const REQUESTS =
  /\uc54c\uace0\s*\uc2f6(?:\ub2e4|\uc5b4\uc694|\uc5b4|\uc2b5\ub2c8\ub2e4)?|\uad81\uae08(?:\ud574\uc694?|\ud569\ub2c8\ub2e4)|\ud655\uc778|\uac80\uc0c9|\uc9c1\uc811|\uc811\uc18d|\uac00\uc11c|\ub4e4\uc5b4\uac00\uc11c|\uce58\uace0|\uc785\ub825|\uc5f4\uc5b4|\ucc3e\uc544|\uc54c\ub824|\ubcf4\uc5ec|\ubcf4\uace0|\ubd10|\ud574\uc11d|\ud480\uc774|\ubd80\ud0c1|\ud574\uc11c|\ud574|\uc8fc\uc2e4\ub798|\uc904\ub798|\uc8fc\uc138\uc694|\uc918/gu;
const MODIFIERS =
  /\uadf8\ub9ac\uace0|\ud2b9\ud788|\ub2e4\uc2dc|\ub108\uac00|\ub124\uac00|\ub2c8\uac00|\ub300\uc2e0|\ub098\uc758|\ub0b4|\uc800\uc758|\uc81c|\uc880|\uc5d0\uc11c|\uc73c\ub85c|\ub77c\uace0|[\uc740\ub294\uc774\uac00\uc744\ub97c\uc758\uc5d0\ub85c\ub9cc\ub3c4\ub791\uacfc\uc640\uc694]/gu;
const onlyReadingWords = (clause: string) =>
  clause
    .replace(READING_WORDS, ' ')
    .replace(TOPICS, ' ')
    .replace(REQUESTS, ' ')
    .replace(MODIFIERS, ' ')
    .replace(/[\s"'\u2018\u2019\u201c\u201d]/gu, '') === '';

function singleTask(text: string): boolean {
  const [request, ...rest] = text
    .normalize('NFC')
    .replace(/(?:https:\/\/)?(?:www\.)?naver\.com\/?/giu, 'naver')
    .replace(
      /\b(?:instead of|not|without)\s+(?:using\s+)?desk\b|(?:desk\s*(?:\uc6b4\uc138)?|\uadf8\ub7f0\s*\uac70)\s*\ub9d0\uace0/giu,
      ' ',
    )
    .split(/[.!?,;\u3002\uff01\uff1f\uff1b\uff0c]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!request || !onlyReadingWords(request)) return false;
  return rest.every(
    (part) =>
      /^born\s+\d{4}-\d{2}-\d{2}$/iu.test(part) ||
      (readingFocus(part) === 'love' && onlyReadingWords(part)),
  );
}

function retry(text: string): boolean {
  const words = text.trim().normalize('NFC');
  return RETRY.test(words) || CHECK_AGAIN.test(words) || DELEGATE.test(words);
}

type TSource = 'local' | 'lookup' | 'handoff' | 'previous' | 'passage' | 'clarify';

function source(text: string) {
  return readingIntent(text) ?? (siteRequest(text) ? 'lookup' : 'local');
}

const language = (text: string): 'ko' | 'en' => (HANGUL.test(text) ? 'ko' : 'en');
const recent = (at: number, now: number) => at <= now && now - at < READING_CONTEXT_MS;

/** A short chain may update the section and replace a date. Only a person's own request
 * establishes the source, even if a previous answer claimed a visit or a refusal. */
function priorReading(input: string, history: readonly IHistoryEntry[], now: number) {
  let focus = readingFocus(input);
  const dates: { pos: number; date: string | null }[] = [];
  for (const entry of history.slice().reverse()) {
    if (entry.role !== 'user') continue;
    if (!recent(entry.at, now)) break;
    const date = readingDateInput(entry.text);
    if (entry.pos !== undefined && date !== undefined) {
      dates.push({ pos: entry.pos, date });
      continue;
    }
    if (readingFocus(entry.text) === 'love') focus = 'love';
    if (!retry(entry.text)) return { source: source(entry.text), focus, text: entry.text, dates };
  }
  return undefined;
}

/** A card cannot run a search. Keep messages with other tasks on the normal agent path. */
export function guidedReading(input: IWaitingWords, thread: Pick<IThread, 'history'>, now: number) {
  const { text, pos, at } = input;
  if (readingIntent(text) === 'handoff' && singleTask(text))
    return { focus: readingFocus(text), locale: language(text), dates: [], datePos: undefined };
  const date = readingDateInput(text);
  if ((date === undefined && !retry(text)) || !recent(at, now)) return;
  // A clipped prior question could hide a second task or a change of mind.
  const history = thread.history({
    entries: 40,
    chars: 10_000,
    eachChars: LIMITS.messageChars,
    readingBefore: pos,
  });
  const prior = priorReading(text, history, now);
  if (prior?.source !== 'handoff' || !singleTask(prior.text)) return;
  // A numeric date has no language of its own.
  const locale = language(date !== undefined && !/\p{L}/u.test(text) ? prior.text : text);
  const dates = date !== undefined ? [{ pos, date }, ...prior.dates] : prior.dates;
  const [latest] = dates;
  // A correction replaces the prior date even if only manual entry is possible.
  const datePos =
    latest?.date &&
    latest.date >= '1940-01-01' &&
    latest.date <= new Date(now).toISOString().slice(0, 10)
      ? latest.pos
      : undefined;
  return { focus: prior.focus, locale, dates: dates.map((one) => one.pos), datePos };
}

export function readingSource(
  input: string,
  history: readonly IHistoryEntry[],
  now: number,
): TSource {
  if (retry(input)) {
    const intent = priorReading(input, history, now)?.source;
    if (intent === 'handoff') return 'previous';
    if (intent === 'passage') return 'passage';
    if (intent === 'lookup') return 'clarify';
  }
  return source(input);
}
