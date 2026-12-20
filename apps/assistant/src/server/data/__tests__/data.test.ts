import type { IRunDeletionView } from '@robota-sdk/agent-platform/client';
import { describe, expect, it } from 'vitest';

import type { IItem, IMemoryView, IStart } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import type { IFeature } from '../../person/feature';
import { createData } from '..';
import { createUnderWay } from '../under-way';

const item: IItem = {
  pos: 7,
  id: 'i',
  who: 'assistant',
  cause: 'first',
  text: 'Hello',
  at: '2026-12-19T00:41:00.000Z',
};
const memory: IMemoryView = {
  id: 'm',
  text: 'likes tea',
  about: 'me',
  from: 'written',
  at: item.at,
  words: false,
};

/** The neighbours whose lists stand on the first page. */
const lists: IFeature = {
  name: 'lists',
  routes: {
    'GET /thread': ({ query }) => ({ items: query.before ? [] : [item], more: true }),
    'GET /agenda': () => ({ entries: [] }),
    'GET /memories': () => ({ memories: [memory] }),
  },
  export: () => ({ conversation: [{ text: 'Hello' }] }),
};

function setting(answers: (IRunDeletionView | Error)[] = [], closeAnswers: boolean[] = []) {
  const closed: string[] = [];
  const s = stage();
  const { core, ports, features } = s.person;
  Object.assign(ports, {
    turns: {
      ...ports.turns,
      close: () => {
        closed.push('turns');
        return Promise.resolve(closeAnswers.shift() ?? true);
      },
    },
  });
  const asked: string[] = [];
  const platform = Object.assign(s.host.platform, {
    deleteEndUserRuns: (who: string) => {
      asked.push(`${closed.length}:${who}`);
      const answer = answers.shift() ?? { deleted: 0, stopping: 0, more: false };
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  });
  const data = createData(core, ports, { ...s.host, platform }, () => [
    ...features.filter(({ name }) => !['thread', 'agenda', 'memory'].includes(name)),
    lists,
  ]);
  const route = async <T>(name: 'GET /start' | 'GET /export') =>
    (await data.feature.routes?.[name]?.({
      params: [],
      query: {},
      body: {},
      session: 'session-1',
    })) as T;
  return { ...s, core, ports, data, route, asked };
}

describe('the first page', () => {
  it('holds everything a page shows, and the number to ask for changes after', async () => {
    const s = setting();
    const start = await s.route<IStart>('GET /start');
    expect(start).toMatchObject({
      rev: s.core.revs().rev,
      items: [item],
      more: true,
      person: 'person-1',
      profile: { email: 'jiwoo@example.com', zone: 'Asia/Seoul' },
      entries: [],
      memories: [memory],
      pushKey: 'push-key',
    });
    expect(start.lists).toEqual({ agenda: 0, memory: 0, profile: 0 });
  });

  it('counts as a visit', async () => {
    const s = setting();
    s.world.now += 3_600_000;
    await s.route('GET /start');
    expect(s.ports.profile.lastVisit()).toBe(s.world.now);
  });
});

it('the download is one document with what every part keeps', async () => {
  expect(await setting().route('GET /export')).toMatchObject({
    exportedAt: '2026-12-19T00:41:00.000Z',
    profile: { email: 'jiwoo@example.com' },
    conversation: [{ text: 'Hello' }],
  });
});

describe('leaving', () => {
  it('waits for local run cleanup before sweeping end-user runs', async () => {
    const s = setting([{ deleted: 1, stopping: 0, more: false }], [false, true]);
    expect(await s.data.leave()).toBe(false);
    expect(s.asked).toEqual([]);
    expect(await s.data.leave()).toBe(true);
    expect(s.asked).toEqual(['2:end-user-1']);
  });

  it('ends what is under way first and then takes every run off the platform', async () => {
    const s = setting([{ deleted: 200, stopping: 0, more: false }]);
    expect(await s.data.leave()).toBe(true);
    expect(s.asked).toEqual(['1:end-user-1']);
  });

  it('is not done while runs are left or still stopping, or the platform does not answer', async () => {
    const s = setting([
      { deleted: 1, stopping: 1, more: false },
      { deleted: 10_000, stopping: 0, more: true },
      new Error('away'),
    ]);
    expect(await s.data.leave()).toBe(false);
    expect(await s.data.leave()).toBe(false);
    await expect(s.data.leave()).rejects.toThrow('away');
    expect(await s.data.leave()).toBe(true);
  });
});

describe('what is under way', () => {
  it('has ended when all of it has, failed or not, what began meanwhile included', async () => {
    const underWay = createUnderWay();
    const said: string[] = [];
    underWay.begin(
      Promise.resolve().then(() => {
        underWay.begin(Promise.resolve().then(() => void said.push('second')));
        throw new Error('first failed');
      }),
    );
    expect(await underWay.ended(1_000)).toBe(true);
    expect(said).toEqual(['second']);
    expect(await underWay.ended(1_000)).toBe(true);
  });

  it('has not when something takes longer than that', async () => {
    const underWay = createUnderWay();
    underWay.begin(new Promise(() => undefined));
    expect(await underWay.ended(5)).toBe(false);
  });
});
