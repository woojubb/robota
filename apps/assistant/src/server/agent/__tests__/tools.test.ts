import { expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';
import { refs } from '../../memory/__tests__/stand-ins';

type TNode = Record<string, unknown>;

/** Every part of a schema that says neither what it is nor which ways there are. */
function unsaid(node: TNode, path: string): string[] {
  const ways = node['anyOf'] as TNode[] | undefined;
  const inside = [
    ...(ways ?? []).map((way, at): [string, TNode] => [`${path}|${at}`, way]),
    ...Object.entries((node['properties'] ?? {}) as Record<string, TNode>).map(
      ([name, part]): [string, TNode] => [`${path}.${name}`, part],
    ),
    ...(node['items'] ? [[`${path}[]`, node['items'] as TNode] as [string, TNode]] : []),
  ];
  const says = typeof node['type'] === 'string' ? !ways : Array.isArray(ways);
  return [...(says ? [] : [path]), ...inside.flatMap(([at, part]) => unsaid(part, at))];
}

it('every tool says the type of every part, without which a model is never offered it', () => {
  const tools = stage().person.features.flatMap((part) => part.tools ?? []);
  expect(tools.map(({ name }) => name).toSorted()).toEqual([
    'add_entry',
    'change_entries',
    'forget',
    'list_entries',
    'recall',
    'remember',
    'remove_entries',
    'set_preference',
    'write_mail',
  ]);
  expect(tools.flatMap(({ name, parameters }) => unsaid(parameters, name))).toEqual([]);
});

it('a preference is changed only by what the tool offers and the model gave a value', () => {
  const s = stage({ host: { testBrowserAllowed: () => true } });
  const tool = s.person.features
    .flatMap((part) => part.tools ?? [])
    .find(({ name }) => name === 'set_preference');
  const { profile } = s.person.ports;
  const call = {
    run: 'run-1',
    turn: 'turn-1',
    call: 'call-1',
    startedAt: s.world.now,
    web: false,
    refs: refs(),
  };
  const set = (args: TNode) => tool?.run(args, call);
  set({ callMe: 'Mina', speech: 'casual' });
  const before = profile.get();
  // A platform that hands on what the model wrote sends null and made-up fields as well.
  set({
    ...{
      callMe: null,
      speech: null,
      zone: null,
      briefing: null,
      locale: 'en',
      mailReminders: false,
      browserHost: 'test',
    },
    quiet: { on: null, from: '22:00', to: null },
  });
  expect(profile.get()).toEqual({ ...before, quiet: { ...before.quiet, from: '22:00' } });
});
