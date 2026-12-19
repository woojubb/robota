import { describe, expect, it } from 'vitest';

import { nodeSql } from '../../testing/node/index.js';
import { createObjectCore, type IObjectPart } from '../core.js';
import { bringObjectUp } from '../steps.js';

const LISTS = ['tasks', 'notes', 'people'] as const;

function setting(parts: IObjectPart[] = []) {
  const { sql } = nodeSql();
  const world = {
    now: 1_000_000,
    alarms: [] as (number | null)[],
    logs: [] as string[],
    kept: [] as Promise<void>[],
  };
  bringObjectUp(sql, LISTS, parts);
  const core = createObjectCore(sql, LISTS, {
    now: () => world.now,
    newId: () => 'id',
    keep: (work) => void world.kept.push(work),
    setAlarm: (at) => void world.alarms.push(at),
    log: (event) => void world.logs.push(event),
  });
  core.attach(parts);
  return { sql, core, world };
}

describe('a change', () => {
  it('has the next number, gives it to the lists it touched, and holds changes inside it', () => {
    const { core } = setting();
    core.change((outer) => {
      outer.touch('tasks');
      core.change((inner) => {
        expect(inner.rev).toBe(outer.rev);
        inner.touch('notes');
      });
    });
    expect(core.revs()).toEqual({ rev: 1, tasks: 1, notes: 1, people: 0 });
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
      outer.touch('tasks');
      sql.run('INSERT INTO a VALUES (1)');
      expect(() =>
        core.change((inner) => {
          inner.touch('notes');
          sql.run('INSERT INTO a VALUES (2)');
          core.beside('never', () => Promise.reject(new Error('it ran')));
          throw new Error('refused');
        }),
      ).toThrow('refused');
      sql.run('INSERT INTO a VALUES (3)');
    });
    expect(sql.all('SELECT n FROM a')).toEqual([{ n: 1 }, { n: 3 }]);
    expect(core.revs()).toEqual({ rev: 1, tasks: 1, notes: 0, people: 0 });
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
