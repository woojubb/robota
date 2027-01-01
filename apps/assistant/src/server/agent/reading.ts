import { siteRequest } from '@robota-sdk/agent-platform-robota/contract';

import { LIMITS } from '../../shared/contract';
import {
  READING_CONTEXT_MS,
  readingBirthInput,
  readingFocus,
  readingIntent,
} from '../../shared/requested-site';
import type { IHistoryEntry, IThread, IWaitingWords } from '../person/ports';
import { HANGUL } from './sentences';

// Match the whole short reply. A time modifier alone cannot renew a request.
const RETRY =
  /^(?:(?:\uadf8\ub7fc|\uadf8\ub7ec\uba74),?)?(?:(?:\uc774\ubc88\uc5d4|\uc774\ubc88\uc5d0\ub294|\uc9c0\uae08\uc740?|\uc774\uc81c\ub294?),?)?(?:\ub124\uc774\ubc84\uc5d0\uc11c)?(?:\uc7ac\uc2dc\ub3c4|(?:\ub2e4\uc2dc(?:\ud55c\ubc88\ub9cc?(?:\ub354)?)?|\ud55c\ubc88\ub9cc?\ub354)(?:\ub124\uc774\ubc84\uc5d0\uc11c)?(?:\uc2dc\ub3c4|\uac80\uc0c9|\ud655\uc778)?)(?:\uc880)?(?:\ud574(?:\uc918\uc694?|\ubd10(?:\uc918\uc694?)?|\uc8fc\uc138\uc694|\uc904\ub798\uc694?|\uc8fc\uc2e4\ub798\uc694?)?)?$/u;
const TRY_AGAIN =
  /^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:try\s+(?:it\s+)?again|retry)(?:\s+(?:now|please))?$/iu;
const FOCUS =
  /^(?:(?:please\s+)?what about (?:my )?love(?: life)?|(?:\uadf8\ub7fc\s*)?(?:\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4)(?:\uc740|\ub3c4|\ub9cc)?)$/iu;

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

function continuation(text: string) {
  const words = text
    .trim()
    .normalize('NFC')
    .replace(/[.!?。！？]+$/u, '')
    .trimEnd();
  if (RETRY.test(words.replace(/\s+/gu, '')) || TRY_AGAIN.test(words) || CHECK_AGAIN.test(words))
    return 'retry';
  if (DELEGATE.test(words) || FOCUS.test(words)) return 'follow';
  return undefined;
}

type TSource = 'local' | 'lookup' | 'handoff' | 'previous' | 'passage' | 'clarify';

function source(text: string) {
  return readingIntent(text) ?? (siteRequest(text) ? 'lookup' : 'local');
}

const language = (text: string): 'ko' | 'en' => (HANGUL.test(text) ? 'ko' : 'en');
const recent = (at: number, now: number) => at <= now && now - at < READING_CONTEXT_MS;

/** Walk back only through recognized replies, then replay renewals in conversation order.
 * A retry after expiry renews the public topic. It cannot extend the old date window. */
function priorReading(input: IHistoryEntry, history: readonly IHistoryEntry[], now: number) {
  let focus = readingFocus(input.text);
  const dates: { pos: number; at: number; date: string | null }[] = [];
  const retries: IHistoryEntry[] = [];
  for (const entry of [...history, input].reverse()) {
    if (entry.role !== 'user') continue;
    if (entry.at > now) return;
    const date = readingBirthInput(entry.text);
    if (entry.pos !== undefined && date !== undefined) {
      dates.push({ pos: entry.pos, at: entry.at, date: date?.date ?? null });
      // A newly supplied full birth reply can start its own review after the old offer expired.
      if (date?.slot !== undefined) retries.push(entry);
      continue;
    }
    if (readingFocus(entry.text) === 'love') focus = 'love';
    const reply = continuation(entry.text);
    if (reply === 'retry') retries.push(entry);
    if (reply) continue;

    const intent = source(entry.text);
    const guided = intent === 'handoff' && singleTask(entry.text);
    let start = entry;
    if (guided) {
      for (const attempt of retries.reverse()) {
        if (attempt.at - start.at >= READING_CONTEXT_MS) start = attempt;
      }
    }
    const [latest] = dates;
    // An offline reply can arrive after the offer expired. Keep it out of model input.
    const expired = !recent(start.at, now);
    if (expired && !(guided && latest && latest.pos === input.pos)) return;
    return {
      source: intent,
      guided,
      expired,
      focus,
      text: entry.text,
      dates,
      latest:
        !expired &&
        latest &&
        start.pos !== undefined &&
        latest.pos >= start.pos &&
        latest.at >= start.at
          ? latest
          : undefined,
    };
  }
  return undefined;
}

/** A card cannot run a search. Keep messages with other tasks on the normal agent path. */
export function guidedReading(input: IWaitingWords, thread: Pick<IThread, 'history'>, now: number) {
  const { text, pos, at } = input;
  if (readingIntent(text) === 'handoff' && singleTask(text))
    return {
      focus: readingFocus(text),
      locale: language(text),
      dates: [],
      intro: 'openReading' as const,
      datePos: undefined,
    };
  const date = readingBirthInput(text);
  if (date === undefined && (!continuation(text) || !recent(at, now))) return;
  // A clipped prior question could hide a second task or a change of mind.
  const history = thread.history({
    entries: 40,
    chars: 10_000,
    eachChars: LIMITS.messageChars,
    readingBefore: pos,
  });
  const prior = priorReading({ ...input, role: 'user' }, history, now);
  if (!prior?.guided) return;
  // A numeric date has no language of its own.
  const locale = language(date !== undefined && !/\p{L}/u.test(text) ? prior.text : text);
  const { dates, latest } = prior;
  // A correction replaces the prior date even if only manual entry is possible.
  const datePos =
    latest?.date &&
    latest.date >= '1940-01-01' &&
    latest.date <= new Date(now).toISOString().slice(0, 10)
      ? latest.pos
      : undefined;
  return {
    focus: prior.focus,
    locale,
    dates: dates.map((one) => one.pos),
    intro: prior.expired
      ? 'expiredReading'
      : datePos
        ? 'selectDate'
        : latest
          ? 'checkDate'
          : 'openReading',
    datePos,
  } as const;
}

export function readingSource(
  input: string,
  history: readonly IHistoryEntry[],
  now: number,
): TSource {
  if (continuation(input)) {
    const intent = priorReading({ text: input, at: now, role: 'user' }, history, now)?.source;
    if (intent === 'handoff') return 'previous';
    if (intent === 'passage') return 'passage';
    if (intent === 'lookup') return 'clarify';
  }
  return source(input);
}
