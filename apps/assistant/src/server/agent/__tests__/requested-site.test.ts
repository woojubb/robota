import { describe, expect, it } from 'vitest';

import ko from '../__fixtures__/requested-site.json';
import { agentStage } from './parts';

const ask = (words: string, preceding: string[] = [], searches = 2) => {
  const history = preceding.flatMap((text, index) => [
    { text, role: 'user' as const, at: index * 1000 },
    { text: 'A previous answer', role: 'assistant' as const, at: index * 1000 + 1 },
  ]);
  const { agent, s } = agentStage({ history });
  s.world.now = preceding.length * 1_000;
  return agent.compose({ words, searches });
};

describe('the requested reading source', () => {
  it.each([ko.home, ko.homeShort, 'Open Naver', 'Show me the Naver homepage'])(
    'makes the live tab discoverable without granting it to a model for %s',
    (words) => {
      const { request } = ask(words, [], 0);
      expect(request.input).toBe(words);
      expect(request.instructions).toContain('Remote control');
      expect(request.instructions).toContain('interactive homepage');
      expect(request.web).toBeUndefined();
    },
  );
  it.each([ko.negated, ko.other, 'Do not open Naver', 'Open naver.com.example.net'])(
    'does not offer the homepage for %s',
    (words) => {
      expect(ask(words, [], 0).request.instructions).not.toContain('interactive homepage');
    },
  );
  it.each([
    ko.named,
    ko.quoted,
    ko.corrected,
    ko.switchSite,
    'Search Naver for today’s fortune instead of using Desk',
    'Please use Naver to check my fortune, not Desk',
    ko.source,
    'Search Naver for today’s fortune, especially my love life',
  ])('does not substitute a local reading or a different provider for %s', (input) => {
    const { request, searches } = ask(input);
    expect(request.builtins).toBeUndefined();
    expect(request.web).toBeUndefined();
    expect(searches).toBe(0);
    expect(request.input).toBe(input);
    expect(request.instructions).toContain('only a visible result');
    expect(request.instructions).not.toContain('Start remote browser');
    expect(request.instructions).not.toContain('daily_fortune');
    expect(request.instructions).not.toContain('searches for today are used up');
  });
  it('recognizes bounded retries from the person, never from an earlier model answer', () => {
    for (const words of [ko.repeat, ko.follow, ko.retrySite, ko.renew, ko.thisTime, 'Try again']) {
      expect(ask(words, [ko.named]).request.builtins).toBeUndefined();
      expect(ask(words, [ko.named, 'New topic']).request.web).toBeDefined();
    }
    expect(ask(ko.again, [ko.named, ko.thisTime]).request.web).toBeUndefined();
    expect(ask(ko.thisTime).request.web).toBeDefined();
    expect(ask(ko.repeat, [ko.named, ko.repeat, ko.renew, ko.direct], 0).request.instructions).toContain(
      'only a visible result',
    );
    const history = [{ role: 'assistant' as const, text: ko.named, at: 0 }];
    expect(
      agentStage({ history }).agent.compose({ words: ko.repeat, searches: 1 }).request.web,
    ).toBeDefined();
  });
  it.each([
    ko.generic,
    ko.declined,
    ko.wrong,
    'My love horoscope, no web',
    'Use Desk for my horoscope instead of Naver',
    'Do not search Naver for today’s fortune',
  ])(
    'keeps ordinary and offline relationship readings available for %s',
    (words) => {
      const { request } = ask(words, [ko.named], 0);
      expect(request.builtins?.dailyFortune).toBe(true);
      expect(request.instructions).toContain('love');
    },
  );
  it.each([ko.shared, ko.excerpt, 'Here is the result. Love horoscope: Be patient. Explain it.'])(
    'keeps a supplied passage local to the conversation when interpreting %s',
    (input) => {
      const { request } = ask(input, [ko.named]);
      expect(request.builtins).toBeUndefined();
      expect(request.web).toBeUndefined();
      expect(request.instructions).toContain('passage the person shared');
      expect(request.instructions).not.toContain('only a visible result');
    },
  );
  it.each([
    [ko.excerpt, 'passage the person shared'],
    ['Search "daily fortune" on https://example.org/', 'repeat the address'],
    [ko.different, 'repeat the address'],
  ])('keeps restrictions on a retry following %s', (prior, instruction) => {
    for (const retry of [ko.again, 'Try again']) {
      const { request, searches } = ask(retry, [prior]);
      expect(request.builtins).toBeUndefined();
      expect(request.web).toBeUndefined();
      expect(searches).toBe(0);
      expect(request.instructions).toContain(instruction);
      expect(request.instructions).not.toContain('only a visible result');
      expect(request.instructions).not.toContain('searches for today are used up');
    }
  });
  it('uses the public lookup path when a different source is requested', () => {
    const { request } = ask(ko.different, [ko.named]);
    expect(request.web?.browser).toBe(true);
    expect(request.builtins?.dailyFortune).toBeFalsy();
  });
  it('keeps an explicitly requested public site available without the competing local instruction', () => {
    const { request } = ask('Search "daily fortune" on https://example.org/');
    expect(request.web?.browser).toBe(true);
    expect(request.builtins?.dailyFortune).toBeFalsy();
    expect(request.instructions).not.toContain('daily_fortune');
  });
});
