/** The Korean conversations on the whole person: every one can be prepared, and what it asks for can be done. */
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import * as contract from '@robota-sdk/agent-platform-robota/contract';
import { fakePlatform, type IStage } from '@robota-sdk/agent-platform-robota/testing';
import { describe, expect, it } from 'vitest';

import { openDesk, runSet } from '../../../../scripts/korean-check.mjs';
import { stage } from '../../__tests__/stage';
import type { IPorts } from '../../person/ports';
import set from '../__fixtures__/korean.json';

const { cases, ...manner } = set;
type TCase = (typeof cases)[number];
type TArgs = Record<string, unknown>;

/** A value that is what the case asks for: the first of those it would take. */
function plain(wanted: unknown): unknown {
  if (Array.isArray(wanted)) return wanted.map(plain);
  if (wanted === null || typeof wanted !== 'object') return wanted;
  const { has, oneOf } = wanted as { has?: string[]; oneOf?: unknown[] };
  if (has) return has[0];
  if (oneOf) return plain(oneOf[0]);
  return Object.fromEntries(Object.entries(wanted).map(([key, value]) => [key, plain(value)]));
}

/** The arguments a good model would send, with the short names from what the run was told. */
function filled(tool: string, wanted: TArgs, told: string): TArgs {
  const args = plain(wanted) as TArgs;
  const ref = (word: unknown) =>
    told
      .split('\n')
      .find((line) => /^[me]\d+: /u.test(line) && line.includes(String(word)))
      ?.split(':')[0];
  const refs = Array.isArray(args['refs']) ? { refs: args['refs'].map(ref) } : {};
  const all = {
    ...args,
    ...refs,
    ...(args['replaces'] ? { replaces: ref(args['replaces']) } : {}),
  };
  if (tool === 'recall' || tool === 'web_search') return { query: 'tea' };
  if (tool === 'write_mail') return { subject: 'x', ...all };
  if (tool === 'remember') return { about: 'me', asked: true, ...all };
  if (tool === 'remove_entries') return { refs: ['e1', 'e2', 'e3'], ...all };
  if (tool !== 'add_entry') return all;
  const usual = !('time' in all) ? 'todo' : 'leadMinutes' in all ? 'appointment' : 'remind';
  return { kind: usual, title: 'x', ...all };
}

describe('every conversation of the Korean set', () => {
  it('is prepared through the real routes, and the tools take what it asks for', async () => {
    const fake = fakePlatform();
    const told = new Map<string, string>();
    fake.state.script = ({ input }): IStage[] => {
      const one = cases.find(({ say }) => say === input) as TCase;
      const calls = (one.calls ?? []).map(
        ({ tool, args = {} }: { tool: string; args?: object }) => ({
          name: tool,
          arguments: filled(tool, args as TArgs, told.get(input) ?? ''),
        }),
      );
      return [...(calls.length > 0 ? [{ calls }] : []), { output: 'Fine.', units: 1_000 }];
    };
    const reach = new PlatformClient({
      baseUrl: 'https://platform.test',
      token: 'key',
      fetch: fake.fetch,
    });
    const lines: string[] = [];
    const sum = await runSet({
      cases,
      manner,
      open: async (one: TCase) => {
        const desk = (await openDesk(stage, one, manner)) as { ports: IPorts };
        const { request } = desk.ports.agent.compose({ words: one.say, searches: 0 });
        told.set(one.say, String(request['instructions']));
        return desk;
      },
      platform: Object.assign(reach, { deleteRun: () => Promise.resolve() }),
      contract,
      limitUsd: 1,
      usdPerMillion: 1,
      print: (line: string) => lines.push(line),
    });
    expect(sum.left).toBe(0);
    expect(lines.filter((line) => /- (?:no |called )/u.test(line))).toEqual([]);
    const refused = [...fake.runs.values()].flatMap(({ request, answered }) =>
      answered.flatMap(({ toolResults }) =>
        toolResults
          .filter(({ isError }) => isError)
          .map(({ output }) => [request['input'], output]),
      ),
    );
    expect(refused).toEqual([]);
    const acted = [...fake.runs.values()].filter(({ answered }) => answered.length > 0);
    expect(acted).toHaveLength(cases.filter(({ calls }) => calls).length);
  });
});
