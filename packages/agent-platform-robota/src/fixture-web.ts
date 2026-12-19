import type { IWebAccess, IWebResult } from './web-access.js';

/** The first address every search of the stand-in web returns. */
export const FIXTURE_FOUND = 'https://example.com/fixture/first';

const RESULTS: IWebResult[] = [
  {
    title: 'The first fixture page',
    url: FIXTURE_FOUND,
    text: 'What a trial search finds first.',
    publishedAt: '2026-01-02',
  },
  {
    title: 'The second fixture page',
    url: 'https://example.com/fixture/second',
    text: 'What a trial search finds next.',
  },
];

/** A web for trials and tests: the same two results for every search, each with a page behind it. */
export const fixtureWeb: IWebAccess = {
  search: async (_query, { limit }) => ({ results: RESULTS.slice(0, limit) }),
  readPage: async ({ href }) => {
    const found = RESULTS.find((result) => result.url === href);
    if (!found) return { refused: 'unreachable' };
    return { url: href, title: found.title, text: `${found.text} This is its page.`, cut: false };
  },
};
