import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { LIMITS, LOCALES, type TErrorCode } from '../../shared/contract';
import { CHAT_SECTIONS } from '../message-sections';
import en from '../messages/en.json';
import ko from '../messages/ko.json';
import legalEn from '../messages/legal/en.json';
import legalKo from '../messages/legal/ko.json';
import { createWords } from '../words';

type TNode = string | { [key: string]: TNode } | TNode[];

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
  conversation_full: 0,
  limit_reached: 0,
  service_daily_limit: 0,
  busy: 0,
  import_failed: 0,
  unavailable: 0,
} satisfies Record<TErrorCode, 0>) as TErrorCode[];

describe('message files', () => {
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

  it('state in the privacy policy how long conversations are really kept', () => {
    expect(JSON.stringify(legalEn.privacy)).toContain(`: ${LIMITS.conversationDays} days.`);
    expect(JSON.stringify(legalKo.privacy)).toMatch(
      new RegExp(`: ${LIMITS.conversationDays}\\D`, 'u'),
    );
  });

  it('promise no more about deleting than the privacy policy does', () => {
    expect(JSON.stringify(legalEn.privacy)).toContain('up to 30 days, also when');
    expect(JSON.stringify(legalKo.privacy)).toMatch(/30\S+/u);
    for (const { agent, landing } of [en, ko])
      for (const text of [agent.deleteCopies, landing.faq.kept.a]) expect(text).toContain('30');
  });

  it('keep to the tone: no exclamation marks, no em dashes', () => {
    for (const messages of [en, ko]) expect(JSON.stringify(messages)).not.toMatch(/[!\u2014]/u);
  });

  it('are the only files of the pages with Korean in them', () => {
    const root = new URL('../', import.meta.url);
    const hangul = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u;
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath}/${entry.name}`)
      .filter((file) => !/messages\/(?:[^/]+\/)*ko\.json$|__fixtures__\/[^/]+\.json$/u.test(file));
    expect(files.length).toBeGreaterThan(30);
    const hasKorean = (file: string) => {
      const bytes = readFileSync(file);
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

  it('has every section the visitor page loads, in both languages', () => {
    expect(LOCALES).toEqual(['en', 'ko']);
    for (const section of CHAT_SECTIONS) {
      expect(en).toHaveProperty(section);
      expect(ko).toHaveProperty(section);
    }
  });
});
