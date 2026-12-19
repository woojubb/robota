/** Which of a run's words are its answer: the last ones, and what it wrote before its tools and says nowhere else. */
import { terms, type IPlatformRun } from '@robota-sdk/service-kit';

import { LOCALES } from '../../shared/contract';
import { holds, normal, SENTENCE_END } from '../agent/sentences';
import { words } from '../messages/thread';
import { stepsOf } from './run';

/** Counted in bytes, since one letter of Korean says about as much as three of English. */
const ANNOUNCED_BYTES = 80;
/** What says the same once more shares three quarters of its terms or all; what says something else not half. */
const SAID_AGAIN = 0.6;

/** Its texts in order; those that no tool stands between are one. */
function partsOf(run: IPlatformRun): string[] {
  const parts: string[][] = [[]];
  for (const { type, text } of stepsOf(run)) {
    if (type === 'tool_call' || type === 'tool_result') parts.push([]);
    else if (type === 'message' && typeof text === 'string') parts.at(-1)?.push(text.trim());
  }
  return parts.map((texts) => texts.filter(Boolean).join('\n\n')).filter(Boolean);
}

/** Only that it is about to do something. What came of it stands after the tool, or on a card. */
function isAnnounced(part: string): boolean {
  if (new TextEncoder().encode(part).length > ANNOUNCED_BYTES) return false;
  return normal(part)
    .split(SENTENCE_END)
    .every((sentence) =>
      LOCALES.some((locale) => words[locale].announces.some((word) => holds(sentence, word))),
    );
}

function isSaidIn(later: string, part: string): boolean {
  const there = new Set(terms(later));
  const own = [...new Set(terms(part))];
  return own.filter((term) => there.has(term)).length >= own.length * SAID_AGAIN;
}

/** Models announce what they will do and then say it again as done, but also answer beside a call. */
export function answerOf(run: IPlatformRun): string {
  return partsOf(run).reduceRight(
    (later, part) =>
      later && (isAnnounced(part) || isSaidIn(later, part))
        ? later
        : [part, later].filter(Boolean).join('\n\n'),
    '',
  );
}
