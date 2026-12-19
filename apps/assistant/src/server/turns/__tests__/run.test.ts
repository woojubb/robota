import type { IPlatformRun } from '@robota-sdk/service-kit';
import { describe, expect, it } from 'vitest';

import { faultOf, pauseAfter } from '../outside';
import { addressesIn, answerOf, doingOf, readsWeb, sourcesOf, useOf } from '../run';

const run = (steps: unknown, more: Partial<IPlatformRun> = {}): IPlatformRun => ({
  id: 'run',
  status: 'running',
  steps,
  ...more,
});
const call = (id: string, name: string, args = {}) => ({
  type: 'tool_call',
  id,
  name,
  arguments: args,
});
const result = (id: string, name: string, more = {}) => ({
  type: 'tool_result',
  id,
  name,
  ...more,
});

describe('the answer', () => {
  const says = (text: string) => ({ type: 'message', text });
  it('is what was written after the last tool, not what was announced before it', () => {
    const steps = [says('I will save it.'), result('a', 'add_entry', {}), says('It is saved.')];
    expect(answerOf(run(steps))).toBe('It is saved.');
    expect(answerOf(run(steps.slice(0, 2)))).toBe('I will save it.');
    expect(answerOf(run([says('One.'), says('Two.')]))).toBe('One.\n\nTwo.');
  });
});

describe('the sources of an answer', () => {
  it('are the pages it read and then what it found, each address once and eight at most', () => {
    const page = (n: number) => ({ title: `Page ${n}`, url: `https://${n}.example/` });
    const many = run([
      result('a', 'web_search', { sources: [1, 2, 3, 4, 5, 6].map(page) }),
      result('b', 'web_search', { sources: [2, 7, 8, 9, 10].map(page) }),
      result('c', 'read_page', { sources: [page(8)] }),
      result('d', 'recall', { sources: [page(11)] }),
    ]);
    expect(sourcesOf(many).map(({ title }) => title)).toEqual(
      [8, 1, 2, 3, 4, 5, 6, 7].map((n) => `Page ${n}`),
    );
  });

  it('are addresses one can open, with a title on one line', () => {
    const odd = run([
      result('a', 'web_search', {
        sources: [
          { title: 'x', url: 'javascript:alert(1)' },
          { title: 'x', url: 'no address' },
          { title: 'x' },
          null,
          { title: ' Two\nlines ', url: 'https://a.example/' },
          { url: 'https://b.example/path' },
        ],
      }),
    ]);
    expect(sourcesOf(odd)).toEqual([
      { title: 'Two lines', url: 'https://a.example/' },
      { title: 'b.example', url: 'https://b.example/path' },
    ]);
  });

  it('are none when the platform shows no steps, or something else', () => {
    for (const steps of [undefined, 'steps', [null, 5, {}]]) {
      expect(sourcesOf(run(steps))).toEqual([]);
      expect(answerOf(run(steps))).toBe('');
      expect(readsWeb(run(steps))).toBe(false);
    }
  });
});

describe('the addresses in what somebody wrote', () => {
  it('stand there with and without what the sentence puts behind them', () => {
    expect(addressesIn('See https://a.example/b). and HTTP://C.example?')).toEqual([
      'https://a.example/b).',
      'https://a.example/b',
      'HTTP://C.example?',
      'HTTP://C.example',
    ]);
    const glued = `https://a.example/b${String.fromCodePoint(0xc5d0)}`;
    expect(addressesIn(glued)).toEqual([glued, 'https://a.example/b']);
    expect(addressesIn('nothing here')).toEqual([]);
  });
});

describe('what a run is doing', () => {
  it('is the first call that has no result yet', () => {
    const search = call('a', 'web_search', { query: 'tea\nhouses' });
    const doing = (steps: unknown[]) =>
      doingOf(run(steps), (tool) => (tool === 'recall' ? 'recalling' : undefined));
    expect(doing([])).toEqual({ doing: 'thinking' });
    expect(doing([search, call('b', 'read_page')])).toEqual({
      doing: 'searching',
      query: 'tea houses',
    });
    expect(doing([search, call('b', 'read_page'), result('a', 'web_search')])).toEqual({
      doing: 'reading',
    });
    expect(doing([search, result('a', 'web_search')])).toEqual({ doing: 'thinking' });
    expect(doing([call('c', 'recall')])).toEqual({ doing: 'recalling' });
    expect(doing([call('c', 'recall'), call('d', 'other')])).toEqual({ doing: 'recalling' });
  });

  it('is of the web only when something was read there', () => {
    expect(readsWeb(run([result('a', 'web_search')]))).toBe(true);
    expect(readsWeb(run([result('a', 'read_page', { isError: true })]))).toBe(false);
    expect(readsWeb(run([result('a', 'recall')]))).toBe(false);
  });
});

describe('what a run used', () => {
  it('is taken only as a number, and is unknown otherwise', () => {
    const used = (usage: unknown) => useOf(run([], { usage } as Partial<IPlatformRun>));
    expect(used({ units: 12.4, detail: { webSearches: 2 } })).toEqual({ units: 13, searches: 2 });
    expect(used({ units: 12 })).toEqual({ units: 12, searches: 0 });
    for (const usage of [undefined, {}, { units: '12' }, { units: -1 }, { units: Number.NaN }])
      expect(used(usage)).toBeUndefined();
  });
});

describe('waiting', () => {
  it('grows from a second to a quarter of an hour', () => {
    expect([0, 1, 7, 10, 500].map(pauseAfter)).toEqual([1_000, 2_000, 128_000, 900_000, 900_000]);
  });

  it('takes what is not known to be final for something that passes', () => {
    expect(faultOf(new TypeError('x'))).toEqual({ final: false, reason: 'unavailable' });
    expect(faultOf(undefined)).toEqual({ final: false, reason: 'unavailable' });
  });
});
