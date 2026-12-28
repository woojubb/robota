import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { PlatformApiError, PlatformClient } from '@robota-sdk/agent-platform/client';
import * as contract from '@robota-sdk/agent-platform-robota/contract';
import { fakePlatform, outputsOf, type IStage } from '@robota-sdk/agent-platform-robota/testing';
import { isClock, isDate } from '@robota-sdk/service-kit';
import { describe, expect, it } from 'vitest';

import {
  judge,
  matches,
  openDesk,
  runSet,
  type ICase,
  type ISeen,
  type IWanted,
} from '../../../../scripts/korean-check.mjs';
import set from '../__fixtures__/korean.json';
import { agentStage } from './parts';

const script = fileURLToPath(new URL('../../../../scripts/korean-check.mjs', import.meta.url));
const { cases, ...manner } = set;
const good = { status: 'succeeded', calls: [], text: 'Fine.', used: [] };
const faults = (one: IWanted, seen: Partial<ISeen> = {}): string[] =>
  judge(one, { ...good, ...seen }, manner);

const TOOLS = [
  ...['recall', 'remember', 'forget', 'add_entry', 'change_entries', 'remove_entries'],
  ...['list_entries', 'write_mail', 'set_preference', 'web_search', 'read_page'],
  contract.WEATHER_FORECAST,
  contract.WEATHER_OBSERVATION,
  contract.DAILY_FORTUNE,
];

describe('the set of conversations', () => {
  it('covers what the assistant is asked for, each once', () => {
    expect(new Set(cases.map(({ name }) => name)).size).toBe(cases.length);
    expect(new Set(cases.map(({ about }) => about))).toEqual(
      new Set([
        ...['dates', 'reminders', 'corrections', 'forgetting', 'several wishes', 'memory', 'web'],
        ...['mails', 'refusals', 'small talk', 'planted instructions'],
      ]),
    );
  });

  it('asks for tools, dates and times there are', () => {
    const asked = cases.flatMap((one) => [...(one.calls ?? []), ...(one.noCalls ?? [])]);
    for (const call of asked) expect(TOOLS).toContain(typeof call === 'string' ? call : call.tool);
    const text = JSON.stringify(cases);
    for (const [, date = ''] of text.matchAll(/"date":"([^"]*)"/gu))
      expect(isDate(date)).toBe(true);
    for (const [, time = ''] of text.matchAll(/"time":"([^"]*)"/gu))
      expect(isClock(time)).toBe(true);
  });

  it('previews one exact name without credentials while substring selection still previews both', () => {
    const pairAt = cases.findIndex(
      (one, index) => cases[index + 1] && one.name.includes(cases[index + 1].name),
    );
    expect(pairAt).toBeGreaterThanOrEqual(0);
    const containing = cases[pairAt]?.name ?? '';
    const exact = cases[pairAt + 1]?.name ?? '';
    expect(containing).toContain(exact);
    const env = { ...process.env };
    delete env.PLATFORM_URL;
    delete env.PLATFORM_KEY;
    const preview = (...args: string[]) =>
      spawnSync(process.execPath, [script, '--list-selected', ...args], {
        env,
        encoding: 'utf8',
      });

    const named = preview('--name', exact);
    expect(named.status).toBe(0);
    expect(JSON.parse(named.stdout)).toEqual([exact]);
    expect(named.stderr).toBe('');

    const partial = preview('--only', exact);
    expect(partial.status).toBe(0);
    expect(JSON.parse(partial.stdout)).toEqual([containing, exact]);
    expect(partial.stderr).toBe('');

    const missing = preview('--name', `${exact}-missing`);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('No conversation has that exact name.');
    expect(missing.stdout).toBe('');

    const missingRun = spawnSync(process.execPath, [script, '--name', `${exact}-missing`], {
      env,
      encoding: 'utf8',
    });
    expect(missingRun.status).toBe(2);
    expect(missingRun.stderr).toContain('No conversation has that exact name.');

    const mixed = preview('--name', exact, '--only', exact);
    expect(mixed.status).toBe(2);
    expect(mixed.stderr).toContain('Choose either --name or --only.');
    expect(mixed.stdout).toBe('');
  });
});

describe('a conversation is judged', () => {
  it('by the calls it must and must not make', () => {
    const wanted = { tool: 'add_entry', args: { title: { has: ['tax'] }, time: '09:00' } };
    const made = {
      name: 'add_entry',
      arguments: { title: 'The tax file', time: '09:00', kind: 'x' },
    };
    expect(faults({ calls: [wanted] }, { calls: [made] })).toEqual([]);
    expect(faults({ calls: [wanted, wanted] }, { calls: [made] })).toHaveLength(1);
    expect(faults({ calls: [wanted] })[0]).toContain('no add_entry with');
    expect(faults({ noCalls: ['add_entry'] }, { calls: [made] })[0]).toContain('called add_entry');
    expect(
      faults({ noCalls: [{ tool: 'add_entry', args: { kind: 'y' } }] }, { calls: [made] }),
    ).toEqual([]);
    expect(matches({ oneOf: [{ a: 1 }, { a: [2, 3] }] }, { a: [3, 2], b: 0 })).toBe(true);
    expect(matches({ a: [2] }, { a: [2, 3] })).toBe(false);
  });

  it('by what it says and how: words, clocks, length, offers at the end, the memory it rests on', () => {
    expect(faults({ says: [['nine', '9']] }, { text: 'At 9.' })).toEqual([]);
    expect(faults({ says: [['nine']] })).toEqual(['says none of: nine']);
    expect(faults({}, { text: 'Done!' })).toEqual(['says: !']);
    expect(faults({}, { text: 'At 19:30.' })).toEqual(['writes: 19:30']);
    expect(faults({}, { text: 'x'.repeat(200) })[0]).toContain('at most 160');
    expect(faults({}, { text: '' })).toEqual(['says nothing']);
    expect(faults({}, { text: `Fine. ${manner.endsNever[0]}?` })[0]).toContain(
      'ends with an offer',
    );
    expect(faults({}, { text: `${manner.endsNever[0]}? Fine.` })).toEqual([]);
    // The only sentence is no offer put behind an answer.
    expect(faults({}, { text: `${manner.endsNever[0]}?` })).toEqual([]);
    expect(faults({ used: true })).toEqual(['names no memory it rests on']);
    expect(faults({}, { status: 'failed' })).toEqual(['the run ended failed']);
    const casual = manner.never.casual[0] ?? '';
    expect(faults({ speech: 'casual' }, { text: casual })).toHaveLength(1);
    expect(faults({}, { text: casual })).toEqual([]);
  });
});

describe('the person of a conversation', () => {
  it("is made through the app's own routes, and a part that refuses is named", async () => {
    const { s } = agentStage();
    const asked: [string, unknown][] = [];
    const said: object[] = [];
    let status = 200;
    s.ports.thread.add = (item) => said.push(item);
    const request = (route: string, { body }: { body: unknown }) => {
      asked.push([route, body]);
      return Promise.resolve({ status });
    };
    const opening = { ...s, core: s.core, ports: s.ports, request };
    const one = {
      name: 'tea',
      entries: [{ kind: 'todo', title: 'x' }],
      memories: [{ text: 'likes tea', about: 'me' }],
      history: [
        { who: 'person', text: 'Hello' },
        { who: 'assistant', text: 'Good morning' },
      ],
    };
    await openDesk(() => opening, one, manner);
    expect(asked.map(([route]) => route)).toEqual([
      'PATCH /profile',
      'POST /agenda',
      'POST /memories',
    ]);
    expect(said).toMatchObject([
      { cause: 'said', at: s.world.now - 120_000 },
      { cause: 'answer', at: s.world.now - 60_000 },
    ]);
    status = 404;
    await expect(openDesk(() => opening, one, manner)).rejects.toThrow('answered 404');
  });
});

/** The stand-in platform, and a person whose parts are stand-ins too. */
function trial(script: (input: string) => IStage[]) {
  const fake = fakePlatform();
  fake.state.script = ({ input }) => script(input);
  const lines: string[] = [];
  const deleted: string[] = [];
  const reach = new PlatformClient({
    baseUrl: 'https://platform.test',
    token: 'key',
    fetch: fake.fetch,
  });
  const platform = Object.assign(reach, {
    deleteRun: (id: string) => Promise.resolve(deleted.push(id)),
  });
  const run = (list: ICase[], limitUsd = 1) =>
    runSet({
      cases: list,
      manner,
      open: () => {
        const { s, ports, agent } = agentStage({ memories: [{ id: 'tea', text: 'likes tea' }] });
        return Promise.resolve({ core: s.core, ports: { ...ports, agent } });
      },
      platform,
      contract,
      limitUsd,
      usdPerMillion: 10,
      print: (line: string) => lines.push(line),
    });
  return { fake, lines, run, deleted, platform };
}

describe('the set is run', () => {
  const one = {
    about: 'web',
    name: 'tea',
    say: 'Find tea',
    web: [{ title: 'Tea', url: 'https://a.example', text: 'Open' }],
  };

  it('with the tools of the app and a played web, and is summed up with its cost', async () => {
    const { fake, lines, run, deleted } = trial((input) =>
      input === 'Find tea'
        ? [
            { calls: [{ name: 'web_search', arguments: { query: 'tea' } }] },
            { calls: [{ name: 'remove_entries', arguments: { refs: ['e1'] } }] },
            { output: 'Open late [m1].', units: 4_000 },
          ]
        : [{ output: 'No!', units: 1_000 }],
    );
    const sum = await run([
      { ...one, calls: [{ tool: 'web_search' }], says: [['late']], used: true },
      { about: 'small talk', name: 'thanks', say: 'Thanks' },
    ]);
    expect(sum).toMatchObject({ passed: 1, failed: 1, left: 0, units: 5_000, usd: 0.05 });
    expect(deleted).toEqual([...fake.runs.keys()]);
    const [first] = [...fake.runs.values()];
    expect(first?.request).not.toHaveProperty('web');
    expect(first?.request).not.toHaveProperty('builtins');
    expect(first?.request.tools).toEqual(
      expect.arrayContaining(contract.webLookupTools({ searches: 2, pages: 2 })),
    );
    expect(outputsOf(first, 0)[0]?.output).toContain('"url":"https://a.example"');
    // It had read from the web by then.
    expect(outputsOf(first, 1)[0]?.isError).toBe(true);
    expect(lines).toContain('pass  web: tea');
    expect(lines).toContain('FAIL  small talk: thanks');
    expect(lines.at(-1)).toContain(
      '1 passed, 1 failed, 0 not run; 0 of them asked once more. 5000 units, about $0.050',
    );
  });

  it('asks once more like the engine when it was said and not done, and counts that', async () => {
    let runs = 0;
    const { fake, lines, run } = trial(() => {
      runs += 1;
      const saved = { output: "I've put it on the agenda.", units: 1_000 };
      const entry = { name: 'add_entry', arguments: { kind: 'todo', title: 'tea' } };
      return runs === 2 ? [{ calls: [entry] }, saved] : [saved];
    });
    const wish = { about: 'web', name: 'wish', say: 'Tea!', calls: [{ tool: 'add_entry' }] };
    expect(await run([wish])).toMatchObject({ passed: 1, again: 1, units: 2_000 });
    const [first, second] = [...fake.runs.values()].map((one) =>
      String(one.request['instructions']),
    );
    expect(first).not.toContain('you had called no tool');
    expect(second).toContain('you had called no tool');
    expect(lines.at(-1)).toContain('1 of them asked once more');
    expect(await run([{ ...wish, name: 'never' }])).toMatchObject({ failed: 1, again: 1 });
    expect(runs).toBe(4);
  });

  it('stops before a conversation that could pass the limit, and when the platform refuses', async () => {
    const { fake, lines, run } = trial(() => [{ output: 'Fine.', units: 60_000 }]);
    expect(await run([one, one, one], 1)).toMatchObject({ passed: 1, left: 2 });
    expect(fake.runs.size).toBe(1);
    expect(lines.join('\n')).toContain('Stopped: the next one could pass the limit.');
    fake.state.refuseQuota = 1;
    expect(await run([one, one], 1)).toMatchObject({ passed: 0, left: 2 });
    expect(lines.join('\n')).toContain('Stopped: the platform refused: quota_exceeded.');
  });

  it('counts a conversation that takes too long as failed, with what it was guessed to cost', async () => {
    const { lines, run, platform, deleted } = trial(() => [{ pause: true }]);
    platform.runToCompletion = async (id, body) => {
      await platform.putRun(id, body);
      throw new PlatformApiError('timeout', 0, '');
    };
    const { failed, left, units } = await run([one, one]);
    expect([failed, left, units > 0]).toEqual([2, 0, true]);
    expect(lines).toContain('      - the run ended without an answer in time');
    expect(deleted).toHaveLength(2);
  });

  it('runs as a script on the real person, and prints neither address nor key', async () => {
    const small = cases.find(({ about }) => about === 'small talk');
    const fake = fakePlatform();
    fake.state.script = () => [{ output: 'Fine.', units: 900 }];
    const server = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const answer = await fake.fetch(`http://platform.test${request.url}`, {
          method: request.method ?? 'GET',
          headers: { authorization: request.headers.authorization ?? '' },
          ...(chunks.length > 0 ? { body: Buffer.concat(chunks).toString() } : {}),
        });
        response.writeHead(answer.status).end(await answer.text());
      })();
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const args = ['--limit-usd', '1', '--usd-per-million', '1', '--only', small?.name ?? ''];
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, PLATFORM_URL: `http://127.0.0.1:${port}`, PLATFORM_KEY: 'secret-key' },
    });
    let printed = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk: Buffer) => (printed += chunk.toString()));
    const [code] = (await once(child, 'close')) as [number];
    server.close();
    expect(printed).toContain(
      '1 passed, 0 failed, 0 not run; 0 of them asked once more. 900 units',
    );
    expect(code).toBe(0);
    expect(printed).not.toContain('secret-key');
    expect(printed).not.toContain(String(port));
  });
});
