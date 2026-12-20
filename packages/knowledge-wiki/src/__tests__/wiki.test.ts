import { describe, expect, it } from 'vitest';

import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import {
  KNOWLEDGE_SCHEMA,
  KnowledgeWiki,
  KnowledgeWikiSync,
  WikiRefusedError,
  carriesSecretValue,
  createSqlKnowledgeStore,
} from '../index.js';
import korean from './__fixtures__/korean.json';

import type { IKnowledgeWikiOptions } from '../index.js';

const owner = { origin: 'owner' } as const;

function open(options: Partial<IKnowledgeWikiOptions> = {}, logEntries = 100) {
  const { sql } = nodeSql();
  for (const statement of KNOWLEDGE_SCHEMA) sql.run(statement);
  const store = createSqlKnowledgeStore(sql, { logEntries });
  let tick = 0;
  let id = 0;
  const now = () => new Date(Date.UTC(2026, 10, 14, 0, 0, tick++));
  const refuses = carriesSecretValue;
  return {
    sql,
    store,
    wiki: new KnowledgeWiki({ store, refuses, now, ...options }),
    atOnce: new KnowledgeWikiSync({ store, refuses, now, newId: () => `id-${(id += 1)}` }),
  };
}

describe('a wiki whose store may make it wait', () => {
  it('keeps both of two facts filed on one page at the same moment', async () => {
    const { wiki } = open();
    await Promise.all(
      ['Likes tea', 'Likes walks'].map((claim) =>
        wiki.remember({ pageTitle: 'Mina', claim, source: owner }),
      ),
    );
    expect((await wiki.read('mina'))?.claims.map(({ text }) => text)).toEqual([
      'Likes tea',
      'Likes walks',
    ]);
  });

  it('finds a noun with a particle attached, and what was written last first among equals', async () => {
    const { wiki } = open();
    for (const [pageTitle = '', claim = ''] of korean.facts)
      await wiki.remember({ pageTitle, claim, source: owner });
    const [question = '', title] = korean.questions[3] ?? [];
    expect((await wiki.search(question))[0]?.page.title).toBe(title);
    for (const pageTitle of ['Jacket', 'Coat'])
      await wiki.remember({ pageTitle, claim: 'Is green', source: owner });
    expect((await wiki.search('green')).map(({ page }) => page.title)).toEqual(['Coat', 'Jacket']);
  });

  it('goes on after a refused write', async () => {
    const { wiki } = open();
    const refused = wiki.remember({ pageTitle: 'Bank', claim: 'password: abc', source: owner });
    const kept = wiki.remember({ pageTitle: 'Bank', claim: 'Is on Main Street', source: owner });
    await expect(refused).rejects.toMatchObject({ name: 'WikiRefusedError', kind: 'secret' });
    expect((await kept).pageId).toBe('bank');
  });

  it('refuses in the words of its host', async () => {
    const { wiki } = open({ refusal: (kind) => new TypeError(kind) });
    await expect(wiki.link('here', 'there')).rejects.toEqual(new TypeError('unknown-page'));
    await expect(
      wiki.remember({ pageTitle: 'A', claim: 'b', source: owner, supersedes: 'nothing' }),
    ).rejects.toEqual(new TypeError('unknown-claim'));
  });

  it('leaves neither page, link nor log line of what was forgotten', async () => {
    const { wiki, sql } = open();
    await wiki.remember({ pageTitle: 'Divorce lawyer', claim: 'Meets on Monday', source: owner });
    await wiki.remember({
      pageTitle: 'Calendar',
      claim: 'Fridays are busy',
      source: owner,
      linkTo: ['Divorce lawyer'],
    });
    await wiki.link('calendar', 'divorce-lawyer');
    expect(await wiki.forget({ text: 'meets' })).toBe(1);
    const kept = JSON.stringify([
      sql.all('SELECT * FROM wiki_pages'),
      sql.all('SELECT * FROM wiki_log'),
    ]);
    expect(kept).not.toMatch(/divorce|meets/iu);
    expect((await wiki.log()).map(({ action }) => action)).toEqual(['forget', 'remember']);
  });

  it('holds up no other write while the host reaches for its copies', async () => {
    let reached = () => {};
    const { wiki } = open({
      reach: {
        reach: () =>
          new Promise((resolve) => {
            reached = () => resolve({ cleaned: 1, pending: 0, notReached: 0, sources: [] });
          }),
      },
    });
    const { claimId } = await wiki.remember({ pageTitle: 'A', claim: 'old', source: owner });
    const forgetting = wiki.forgetWithReport({ claimId });
    await wiki.remember({ pageTitle: 'A', claim: 'new', source: owner });
    reached();
    expect(await forgetting).toMatchObject({ forgotten: 1, conversations: { cleaned: 1 } });
  });

  it('keeps only the last entries of its log', async () => {
    const { wiki } = open({}, 2);
    for (const claim of ['a', 'b', 'c'])
      await wiki.remember({ pageTitle: claim, claim, source: owner });
    expect((await wiki.log()).map(({ pageId }) => pageId)).toEqual(['c', 'b']);
  });
});

describe('a wiki whose store answers at once', () => {
  it('files, replaces and forgets by the same rules', async () => {
    const { atOnce, wiki } = open();
    const first = atOnce.remember({ pageTitle: 'Home', claim: 'Lives in Seoul', source: owner });
    expect(
      atOnce.remember({ pageTitle: 'home', claim: ' Lives  in Seoul', source: owner }),
    ).toEqual(first);
    const second = atOnce.remember({
      pageTitle: 'Home',
      claim: 'Lives in Busan',
      source: owner,
      supersedes: first.claimId,
    });
    expect(second.retired).toBe(first.claimId);
    expect(await wiki.recall('lives')).toContain('Busan');
    expect(await wiki.recall('lives')).not.toContain('Seoul');
    expect(atOnce.forget({ claimIds: [first.claimId, second.claimId] })).toBe(2);
    expect(atOnce.pages()).toEqual([]);
  });

  it('names a page as its host does, whatever the title', () => {
    const { atOnce } = open();
    for (const pageId of ['person:paris', 'place:paris'])
      atOnce.remember({ pageId, pageTitle: 'Paris', claim: pageId, source: owner });
    expect(atOnce.pages().map(({ id, title }) => [id, title])).toEqual([
      ['person:paris', 'Paris'],
      ['place:paris', 'Paris'],
    ]);
  });

  it('is undone together with what its host wrote beside it', () => {
    const { atOnce, sql } = open();
    expect(() =>
      sql.transaction(() => {
        atOnce.remember({ pageTitle: 'A', claim: 'b', source: owner });
        throw new Error('the host failed');
      }),
    ).toThrow('the host failed');
    expect(atOnce.pages()).toEqual([]);
  });

  it('writes nothing it refuses', () => {
    const { atOnce, sql } = open();
    expect(() => atOnce.remember({ pageTitle: 'password=abc', claim: 'b', source: owner })).toThrow(
      WikiRefusedError,
    );
    expect(sql.all('SELECT * FROM wiki_log')).toEqual([]);
  });
});
