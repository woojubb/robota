import { expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';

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
