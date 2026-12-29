import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { LIMITS, LOCALES, type TErrorCode } from '../../shared/contract';
import { CHAT_SECTIONS } from '../message-sections';
import en from '../messages/en.json';
import ko from '../messages/ko.json';
import legalEn from '../messages/legal/en.json';
import legalKo from '../messages/legal/ko.json';
import korean from './__fixtures__/korean.json';
import { createWords } from '../words';

/** A section has either of its parts, so the type of a whole file names both, one of them as missing. */
type TNode = string | { [key: string]: TNode | undefined } | TNode[];

/** Every path to a text, with the placeholders it fills in. */
function leaves(node: TNode, path = ''): string[] {
  if (typeof node === 'string') {
    const holes = [...node.matchAll(/\{\w+\}/gu)].map(([hole]) => hole).sort();
    return [`${path} ${[...new Set(holes)].join('')}`];
  }
  return Object.entries(node).flatMap(([key, value]) => leaves(value as TNode, `${path}.${key}`));
}

// One entry for each code: a code added to the contract does not compile until it is listed here.
const ERROR_CODES = Object.keys({
  invalid: 0,
  signed_out: 0,
  forbidden: 0,
  not_found: 0,
  code_wrong: 0,
  code_expired: 0,
  rate_limited: 0,
  agent_daily_limit: 0,
  owner_daily_limit: 0,
  visitor_daily_limit: 0,
  codes_daily_limit: 0,
  agents_daily_limit: 0,
  paused: 0,
  name_reserved: 0,
  conversation_full: 0,
  limit_reached: 0,
  service_daily_limit: 0,
  busy: 0,
  import_failed: 0,
  unavailable: 0,
} satisfies Record<TErrorCode, 0>) as TErrorCode[];

describe('message files', () => {
  it('keep plan and sample dollar amounts consistent across languages', () => {
    for (const { landing } of [en, ko]) {
      expect(landing.plan.price).toBe('$0');
      expect(landing.steps.tell.entryText.match(/\$\d+/gu)).toEqual(['$32', '$140']);
    }
  });

  it('have the same texts with the same placeholders in both languages', () => {
    expect(leaves(ko)).toEqual(leaves(en));
    expect(leaves(legalKo)).toEqual(leaves(legalEn));
  });

  it('have a sentence of its own for every refusal, in both languages', () => {
    for (const messages of [en, ko]) {
      const sentences = ERROR_CODES.map((code) => messages.errors[code]);
      expect(sentences.every((sentence) => sentence.length > 10)).toBe(true);
      expect(new Set(sentences).size).toBe(ERROR_CODES.length);
    }
  });

  it('names both optional search recipients before project owners consent', () => {
    for (const document of [legalEn.privacy, legalKo.privacy]) {
      const text = JSON.stringify(document);
      expect(text).toContain('Parallel');
      expect(text).toContain('Perplexity');
    }
  });

  it('state in the privacy policy how long conversations are really kept', () => {
    expect(JSON.stringify(legalEn.privacy)).toContain(`: ${LIMITS.conversationDays} days`);
    expect(JSON.stringify(legalKo.privacy)).toMatch(
      new RegExp(`: ${LIMITS.conversationDays}\\D`, 'u'),
    );
  });

  it('tell a visitor before writing who reads along and what never to write, also in a small frame', () => {
    for (const notice of [en.visitor.notice, en.visitor.noticeShort])
      for (const word of [/can read/u, /passwords/u, /codes/u, /card numbers/u])
        expect(notice).toMatch(word);
    for (const notice of [ko.visitor.notice, ko.visitor.noticeShort])
      for (const word of korean.toldToVisitors) expect(notice).toContain(word);
  });

  it('say of a day’s limit when it starts anew, where the reader is', () => {
    const limits = ERROR_CODES.filter((code) => code.endsWith('_daily_limit'));
    expect(limits).toHaveLength(6);
    for (const { errors, desk, landing } of [en, ko])
      for (const text of [
        ...limits.map((code) => errors[code]),
        desk.totalReached,
        landing.plan.spent.text,
      ]) {
        expect(text).toContain('{time}');
        expect(text).not.toMatch(/UTC|tomorrow/u);
        expect(text).not.toContain(korean.tomorrow);
      }
  });

  it('do not say that it was the number of questions that ended a day, which reading does too', () => {
    const { visitor_daily_limit: visitor, owner_daily_limit: owner } = en.errors;
    for (const text of [visitor, owner]) expect(text).not.toMatch(/questions|as many|number/u);
    for (const text of [ko.errors.visitor_daily_limit, ko.errors.owner_daily_limit])
      expect(text).not.toContain(korean.question);
  });

  it('say that everybody on the same network counts for its limit', () => {
    expect(en.errors.visitor_daily_limit).toMatch(/Everyone on the same Wi-Fi/u);
    expect(ko.errors.visitor_daily_limit).toContain(korean.sameWifi);
  });

  it('tell owners where the old address leads, and what a website that limits its sources must allow', () => {
    expect(en.site.moved).toMatch(/old address .* lead here.*scripts and frames .* must allow/u);
    for (const { site } of [en, ko])
      expect(site.moved.match(/[\w.]*desk\.robota\.io/gu)).toEqual([
        'frontdesk.robota.io',
        'desk.robota.io',
        'frontdesk.robota.io',
      ]);
  });

  it('promise no more about deleting than the privacy policy does', () => {
    expect(JSON.stringify(legalEn.privacy)).toContain('keep trying');
    expect(JSON.stringify(legalKo.privacy)).toContain('\ub2e4\uc2dc \uc2dc\ub3c4');
    for (const { agent, landing } of [en, ko])
      for (const text of [agent.deleteCopies, landing.faq.kept.a])
        expect(text).toMatch(/(trying|\uc2dc\ub3c4)/u);
  });

  it('keep to the tone: no exclamation marks, no em dashes', () => {
    for (const messages of [en, ko]) expect(JSON.stringify(messages)).not.toMatch(/[!\u2014]/u);
  });

  it('are the only files of the pages with Korean in them', () => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const hangul = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u;
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((file) => !/messages\/(?:[^/]+\/)*ko\.json$|__fixtures__\/[^/]+\.json$/u.test(file));
    expect(files.length).toBeGreaterThan(30);
    const hasKorean = (file: string) => {
      const bytes = readFileSync(join(root, file));
      // A NUL byte marks a picture; it has no text to check.
      return !bytes.includes(0) && hangul.test(bytes.toString('utf8'));
    };
    expect(files.filter(hasKorean)).toEqual([]);
  });
});

describe('createWords', () => {
  it('fills in values and writes numbers the way the language does', () => {
    const words = createWords('en', en);
    expect(words.t('knowledge.used', { chars: 8155, maxChars: 300_000 })).toBe(
      '8,155 of 300,000 characters',
    );
    expect(words.many('knowledge.entries', 1)).toBe('1 entry');
    expect(words.many('knowledge.entries', 4)).toBe('4 entries');
  });

  it('never fills a value into another value', () => {
    const words = createWords('en', en);
    expect(words.t('chat.lookedUp', { query: '{query} $& {name}' })).toContain('{query} $& {name}');
  });

  it('tells the start of the next day in the time of the reader', () => {
    const at = (zone: string, now: string, told = now) =>
      createWords('en', en, { zone, now: () => Date.parse(now) }).dayStart(Date.parse(told));
    // Around the start of the day, 9 in the morning there.
    expect(at('Asia/Seoul', '2026-12-18T23:59:00Z')).toBe('9 AM today');
    expect(at('Asia/Seoul', '2026-12-19T00:00:00Z')).toBe('9 AM tomorrow');
    expect(at('Asia/Seoul', '2026-12-19T14:59:00Z')).toBe('9 AM tomorrow');
    // Around midnight there, with what was said the evening before still on the screen.
    expect(at('Asia/Seoul', '2026-12-19T15:00:00Z', '2026-12-19T14:59:00Z')).toBe('9 AM today');
    expect(at('Asia/Seoul', '2026-12-20T00:10:00Z', '2026-12-19T14:59:00Z')).toBe('9 AM today');
    expect(at('Asia/Seoul', '2026-12-21T00:10:00Z', '2026-12-19T14:59:00Z')).toBe('9 AM on Dec 20');
    // West of Greenwich the day starts in the evening, an hour later by the clock in summer.
    expect(at('America/New_York', '2026-12-19T23:59:00Z')).toBe('7 PM today');
    expect(at('America/New_York', '2026-12-20T00:01:00Z')).toBe('7 PM tomorrow');
    expect(at('America/New_York', '2026-12-20T05:01:00Z')).toBe('7 PM today');
    expect(at('America/New_York', '2026-07-19T05:00:00Z')).toBe('8 PM today');
    expect(at('Asia/Kolkata', '2026-12-19T23:59:00Z')).toBe('5:30 AM today');
    expect(at('UTC', '2026-12-19T12:00:00Z')).toBe('12 AM tomorrow');

    const words = createWords('en', en, {
      zone: 'Asia/Seoul',
      now: () => Date.parse('2026-12-19T05:00:00Z'),
    });
    expect(words.failure('agent_daily_limit')).toContain('from 9 AM tomorrow.');
    expect(words.failure('busy')).toBe(en.errors.busy);
    expect(words.dayClock()).toBe('9 AM');
  });

  it('tells a moment by the day of the reader: the time today, the date before, the year of another', () => {
    const when = (zone: string, iso: string) =>
      createWords('en', en, { zone, now: () => Date.parse('2026-01-02T12:00:00Z') }).when(iso);
    expect(when('UTC', '2026-01-02T00:30:00Z')).toBe('12:30 AM');
    expect(when('UTC', '2026-01-01T23:30:00Z')).toBe('Jan 1, 11:30 PM');
    expect(when('UTC', '2025-12-31T23:30:00Z')).toBe('Dec 31, 2025, 11:30 PM');
    // The same moments where the day is another one.
    expect(when('Asia/Seoul', '2026-01-01T23:30:00Z')).toBe('8:30 AM');
    expect(when('Asia/Seoul', '2025-12-31T23:30:00Z')).toBe('Jan 1, 8:30 AM');
    expect(when('America/New_York', '2026-01-02T00:30:00Z')).toBe('Jan 1, 7:30 PM');
    expect(when('America/New_York', '2026-01-01T03:30:00Z')).toBe('Dec 31, 2025, 10:30 PM');
  });

  it('has words for a refusal that only a newer version knows, and never shows its code', () => {
    for (const [locale, messages] of [
      ['en', en],
      ['ko', ko],
    ] as const)
      for (const code of ['of_a_newer_version', 'toString', '']) {
        const said = createWords(locale, messages).failure(code as TErrorCode);
        expect(said).toBe(messages.errors.unknown);
      }
    expect(en.errors.unknown).toMatch(/Reload the page/u);
  });

  it('has every section the visitor page loads, in both languages', () => {
    expect(LOCALES).toEqual(['en', 'ko']);
    for (const section of CHAT_SECTIONS) {
      expect(en).toHaveProperty(section);
      expect(ko).toHaveProperty(section);
    }
  });
});
