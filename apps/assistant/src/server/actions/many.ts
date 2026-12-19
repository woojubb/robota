/** Several entries or memories the assistant would change at once. */
import { fill } from '@robota-sdk/service-kit';

import type { TLocale } from '../../shared/contract';
import { words } from '../messages/post';
import type { IManyChange } from '../person/feature';
import type { IPorts } from '../person/ports';
import type { IManyPayload } from './rows';

interface IOutcome {
  done: number;
  left: IManyPayload['targets'];
}

/** Names in a receipt; the page shows the rest. */
const NAMED = 5;

/** What it is about, with what tells later whether that is still true. Targets that are gone are left out. */
export function shownNow(ports: IPorts, many: IManyChange): IManyPayload {
  const { what, does, change } = many;
  const targets =
    what === 'entries'
      ? many.ids.flatMap((id) => {
          const entry = ports.agenda.view(id);
          return entry ? { id, title: entry.title, updatedAt: entry.updatedAt } : [];
        })
      : ports.memory.named(many.ids).map(({ id }) => ({ id }));
  return { what, does, ...(change ? { change } : {}), targets };
}

export function titlesOf(ports: IPorts, { what, targets }: IManyPayload): string[] {
  return what === 'entries'
    ? targets.map(({ title = '' }) => title)
    : ports.memory.named(targets.map(({ id }) => id)).map(({ text }) => text);
}

/** Changes what still is as it was shown, and says what was left alone. */
export function carryOut(ports: IPorts, { what, does, change, targets }: IManyPayload): IOutcome {
  const ids = targets.map(({ id }) => id);
  const many: IManyChange = { what, does, ids, ...(change ? { change } : {}) };
  const { done, left } =
    what === 'entries'
      ? ports.agenda.applyMany(
          many,
          Object.fromEntries(targets.map(({ id, updatedAt = '' }) => [id, updatedAt])),
        )
      : ports.memory.applyMany(many);
  return { done: done.length, left: targets.filter(({ id }) => left.includes(id)) };
}

export function manyReceipt(
  locale: TLocale,
  does: IManyPayload['does'],
  outcome: IOutcome,
): string {
  const { many } = words[locale].receipt;
  if (outcome.done === 0) return many.none;
  const said = fill(does === 'remove' ? many.removed : many.changed, {
    count: String(outcome.done),
  });
  const { left } = outcome;
  if (left.length === 0) return said;
  const titles = left.flatMap(({ title }) => title ?? []);
  if (titles.length === 0) return `${said} ${fill(many.leftCount, { count: String(left.length) })}`;
  const rest = titles.length - NAMED;
  return `${said} ${fill(rest > 0 ? many.leftMore : many.left, { titles: titles.slice(0, NAMED).join(', '), count: String(rest) })}`;
}
