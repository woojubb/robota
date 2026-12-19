import { nodeSql } from '@robota-sdk/service-kit/testing/node';
import { describe, expect, it } from 'vitest';

import { createCore } from '../core';
import { refuse, type IFeature } from '../feature';
import { createRouter } from '../routes';
import { bringUp, hasTables } from '../schema';

function setting(features: IFeature[] = []) {
  const { sql } = nodeSql();
  const world = {
    now: 1_000_000,
    alarms: [] as (number | null)[],
    logs: [] as string[],
    kept: [] as Promise<void>[],
  };
  bringUp(sql, features);
  const core = createCore(sql, {
    now: () => world.now,
    newId: () => 'id',
    keep: (work) => void world.kept.push(work),
    setAlarm: (at) => void world.alarms.push(at),
    log: (event) => void world.logs.push(event),
  });
  core.attach(features);
  return { sql, core, world };
}

describe('the tables of an object', () => {
  it('come only with opening, one step of each part once and in order', () => {
    const { sql } = nodeSql();
    expect(hasTables(sql)).toBe(false);
    const first = ['CREATE TABLE a (n INTEGER)'];
    bringUp(sql, [{ name: 'part', tables: [first] }]);
    bringUp(sql, [{ name: 'part', tables: [first, ['ALTER TABLE a ADD COLUMN m INTEGER']] }]);
    bringUp(sql, [{ name: 'part', tables: [first, ['ALTER TABLE a ADD COLUMN m INTEGER']] }]);
    sql.run('INSERT INTO a (n, m) VALUES (1, 2)');
    expect(sql.all('SELECT * FROM a')).toEqual([{ n: 1, m: 2 }]);
  });

  it('keep the steps before one that fails', () => {
    const { sql } = nodeSql();
    const part = (second: string): IFeature => ({
      name: 'part',
      tables: [['CREATE TABLE a (n INTEGER)'], [second]],
    });
    expect(() => bringUp(sql, [part('NOT SQL')])).toThrow();
    bringUp(sql, [part('CREATE TABLE b (n INTEGER)')]);
    expect(sql.all('SELECT * FROM b')).toEqual([]);
  });
});

describe('a change', () => {
  it('has the next number, gives it to the lists it touched, and holds changes inside it', () => {
    const { core } = setting();
    core.change((outer) => {
      outer.touch('agenda');
      core.change((inner) => {
        expect(inner.rev).toBe(outer.rev);
        inner.touch('memory');
      });
    });
    expect(core.revs()).toEqual({ rev: 1, agenda: 1, memory: 1, profile: 0 });
  });

  it('leaves nothing behind when it fails, and the next one is whole again', () => {
    const { core, sql } = setting([{ name: 'p', tables: [['CREATE TABLE a (n INTEGER)']] }]);
    expect(() =>
      core.change(() => {
        sql.run('INSERT INTO a VALUES (1)');
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(sql.all('SELECT * FROM a')).toEqual([]);
    core.change(() => sql.run('INSERT INTO a VALUES (2)'));
    expect(core.revs().rev).toBe(1);
  });

  it('takes back what a refused change inside it did, when the refusal was caught', () => {
    const { core, sql } = setting([{ name: 'p', tables: [['CREATE TABLE a (n INTEGER)']] }]);
    core.change((outer) => {
      outer.touch('agenda');
      sql.run('INSERT INTO a VALUES (1)');
      expect(() =>
        core.change((inner) => {
          inner.touch('memory');
          sql.run('INSERT INTO a VALUES (2)');
          core.beside('never', () => Promise.reject(new Error('it ran')));
          refuse('invalid');
        }),
      ).toThrow('invalid');
      sql.run('INSERT INTO a VALUES (3)');
    });
    expect(sql.all('SELECT n FROM a')).toEqual([{ n: 1 }, { n: 3 }]);
    expect(core.revs()).toEqual({ rev: 1, agenda: 1, memory: 0, profile: 0 });
  });

  it('starts what talks to the outside only once it is written, and not when it is taken back', async () => {
    const { core, world } = setting();
    const did: string[] = [];
    const send = (what: string) => () => {
      did.push(`${what} at ${core.revs().rev}`);
      return Promise.resolve();
    };
    core.change(() => {
      core.beside('mail', send('mail'));
      expect(world.kept).toEqual([]);
    });
    await Promise.all(world.kept);
    expect(did).toEqual(['mail at 1']);
    expect(() =>
      core.change(() => {
        core.beside('mail', send('lost'));
        throw new Error('no');
      }),
    ).toThrow('no');
    core.beside('broken', () => {
      throw new TypeError('at once');
    });
    await Promise.all(world.kept);
    expect(world.logs).toEqual(['failed']);
    expect(did).toEqual(['mail at 1']);
  });

  it('wakes those who wait for something newer', async () => {
    const { core } = setting();
    let told = false;
    const waiting = core.newer(0, 60_000).then(() => void (told = true));
    await Promise.resolve();
    expect(told).toBe(false);
    core.change(() => undefined);
    await waiting;
    expect(told).toBe(true);
    await core.newer(0, 60_000);
  });
});

describe('the alarm', () => {
  it('is set for the earliest part, again only when that moves', () => {
    const at = { a: 5_000_000 as number | undefined, b: 7_000_000 as number | undefined };
    const { core, world } = setting([
      { name: 'a', wakeAt: () => at.a },
      { name: 'b', wakeAt: () => at.b },
    ]);
    core.change(() => undefined);
    core.change(() => undefined);
    at.a = undefined;
    core.change(() => undefined);
    at.b = undefined;
    core.change(() => undefined);
    expect(world.alarms).toEqual([5_000_000, 7_000_000, null]);
  });

  it('lets the other parts speak when one fails, and tries that one later and later', () => {
    const spoke: string[] = [];
    let due: number | undefined = 1_000_000;
    const { core, world } = setting([
      {
        name: 'broken',
        wakeAt: () => 1_000_000,
        onWake: () => {
          throw new TypeError('broken');
        },
      },
      {
        name: 'whole',
        wakeAt: () => due,
        onWake: () => {
          spoke.push('whole');
          due = undefined;
        },
      },
    ]);
    core.wake();
    expect(spoke).toEqual(['whole']);
    expect(world.logs).toEqual(['stumbled']);
    expect(world.alarms.at(-1)).toBe(1_002_000);
    world.now = 1_002_000;
    core.wake();
    expect(world.alarms.at(-1)).toBe(1_006_000);
  });
});

describe('a part that is wrong about its own time', () => {
  const faults: [string, () => number | undefined][] = [
    [
      'throws',
      () => {
        throw new TypeError('broken');
      },
    ],
    ['says what is no time', () => NaN],
    ['says nothing the way a database does', () => null as unknown as number],
  ];
  it.each(faults)('%s: the others keep theirs, and a change still ends well', (_how, wakeAt) => {
    const spoke: string[] = [];
    let due: number | undefined = 5_000_000;
    const { core, world } = setting([
      { name: 'wrong', wakeAt },
      {
        name: 'whole',
        wakeAt: () => due,
        onWake: () => {
          spoke.push('whole');
          due = undefined;
        },
      },
    ]);
    expect(core.change(() => 'saved')).toBe('saved');
    expect(core.wakeAt()).toBeLessThanOrEqual(5_000_000);
    world.now = 5_000_000;
    core.wake();
    expect(spoke).toEqual(['whole']);
  });

  it('is still due after its work: it is asked again later and later, not without end', () => {
    const { core, world } = setting([
      { name: 'stuck', wakeAt: () => 1_000_000, onWake: () => undefined },
    ]);
    core.wake();
    expect(world.alarms.at(-1)).toBe(1_002_000);
    world.now = 1_002_000;
    core.wake();
    expect(world.alarms.at(-1)).toBe(1_006_000);
  });
});

describe("the day's counts", () => {
  it('stop at the limit and start over with the next day', () => {
    const { core, world } = setting();
    expect(core.takeToday('words', 2)).toBe(true);
    expect(core.takeToday('words', 2)).toBe(true);
    expect(core.takeToday('words', 2)).toBe(false);
    core.countToday('words', -1);
    expect(core.takeToday('words', 2)).toBe(true);
    world.now += 86_400_000;
    expect(core.today('words')).toBe(0);
  });
});

describe('the routes', () => {
  const route = createRouter(
    [
      {
        name: 'part',
        routes: {
          'GET /agenda': () => ({ entries: [] }),
          'DELETE /agenda/:id': ({ params }) =>
            refuse(params[0] === 'a' ? 'not_found' : 'conflict'),
          'GET /memories': () => {
            throw new Error('a secret in a message');
          },
        },
      },
    ],
    () => undefined,
  );
  const ask = (method: string, path: string) =>
    route({ method, path, query: {}, body: {}, session: 's' });

  it('answer by method and path, refusals by their code, and faults without their words', async () => {
    expect(await ask('GET', '/agenda')).toEqual({ status: 200, body: { entries: [] } });
    expect((await ask('DELETE', '/agenda/a')).status).toBe(404);
    expect((await ask('DELETE', '/agenda/b')).status).toBe(409);
    expect((await ask('PUT', '/agenda')).status).toBe(405);
    expect((await ask('GET', '/agenda/a/b')).status).toBe(404);
    expect(JSON.stringify(await ask('GET', '/memories'))).not.toContain('secret');
  });
});
