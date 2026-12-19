import { describe, expect, it } from 'vitest';

import { words as actions } from '../../messages/actions';
import { words as agenda } from '../../messages/agenda';
import { words as memory } from '../../messages/memory';
import { words as push } from '../../messages/push';
import { words as settings } from '../../messages/settings';

/** Every text by its place, as the placeholders it holds. */
function placeholders(value: unknown, place = ''): [string, string][] {
  if (typeof value === 'string')
    return [[place, [...value.matchAll(/\{\w+\}/gu)].map(String).sort().join()]];
  return Object.entries(value as object).flatMap(([key, one]) =>
    placeholders(one, `${place}/${key}`),
  );
}

describe('the words of the screens', () => {
  it.each(Object.entries({ actions, agenda, memory, push, settings }))(
    'are the same texts with the same gaps in both languages (%s)',
    (_screen, { ko, en }) => {
      expect(placeholders(en).sort()).toEqual(placeholders(ko).sort());
    },
  );
});
