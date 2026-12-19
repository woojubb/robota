/** A stage for the agenda: the conversation, the runs and the devices are stood in for and can be seen. */
import type { IEntryInput, IEntryView, TCard } from '../../../shared/contract';
import { stage, type IStageOptions } from '../../__tests__/stage';
import type { ICallContext } from '../../person/feature';
import type { IDelivery, INewItem, IOwnWork, IThread, ITurns } from '../../person/ports';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** It is Saturday 19 December 2026, 09:41 in Seoul, unless a test says otherwise. */
export function setting(options: IStageOptions = {}) {
  const items: INewItem[] = [];
  const seen = {
    refreshed: [] as string[],
    devices: 1,
    started: [] as IOwnWork[],
    isBusy: false,
    turn: undefined as ReturnType<ITurns['view']>,
    waiting: 0,
    /** Titles at which the conversation fails. */
    breaks: undefined as string | undefined,
    breaksRefresh: false,
  };
  const s = stage({
    ...options,
    ports: {
      thread: {
        add(item: INewItem) {
          if (seen.breaks && item.text.includes(seen.breaks)) throw new TypeError('broken');
          items.push(item);
          return items.length;
        },
        refresh(_kind: string, id: string) {
          if (seen.breaksRefresh) throw new TypeError('broken');
          seen.refreshed.push(id);
        },
      } as unknown as IThread,
      delivery: { devices: () => seen.devices } as IDelivery,
      turns: {
        startOwn(work: IOwnWork) {
          if (seen.isBusy) return false;
          seen.started.push(work);
          seen.isBusy = true;
          return true;
        },
        view: () => seen.turn,
      } as unknown as ITurns,
      actions: { waiting: () => seen.waiting } as never,
      ...options.ports,
    },
  });
  items.length = 0;

  const refs = new Map<string, string>();
  const call: ICallContext & { call: string } = {
    run: 'run-1',
    turn: 'turn-1',
    call: 'call-1',
    startedAt: 0,
    web: false,
    refs: {
      id: (_kind, ref) => [...refs].find(([, name]) => name === ref)?.[0],
      ref(kind, id) {
        if (!refs.has(id)) refs.set(id, `${kind}${refs.size + 1}`);
        return refs.get(id) ?? '';
      },
    },
  };

  return Object.assign(s, {
    items,
    seen,
    call,
    texts: () => items.map(({ text }) => text),
    /** What was said since the last time somebody asked. */
    said: () => items.splice(0),
    async add(input: Partial<IEntryInput>): Promise<IEntryView> {
      const { status, body } = await s.request<{ entry: IEntryView }>('POST /agenda', {
        body: input,
      });
      if (status !== 200) throw new Error(JSON.stringify(body));
      return body.entry;
    },
    async change(id: string, body: object): Promise<IEntryView> {
      const answer = await s.request<{ entry: IEntryView }>(`PATCH /agenda/${id}`, { body });
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
      return answer.body.entry;
    },
    async remove(id: string): Promise<IEntryView> {
      return (await s.request<{ entry: IEntryView }>(`DELETE /agenda/${id}`)).body.entry;
    },
    /** Presses a button of the latest reminder. */
    async press(answer: string, occurrence = lastOccurrence(items)) {
      return s.request<{ entry: IEntryView }>(`POST /occurrences/${occurrence}`, {
        body: { answer },
      });
    },
    /** The buttons the latest reminder has now. */
    buttons(occurrence = lastOccurrence(items)): string[] {
      const id = items
        .flatMap(({ cards = [] }) => cards)
        .findLast((card) => card.kind === 'entry' && card.occurrence === occurrence);
      const card: TCard | undefined =
        id?.kind === 'entry' ? s.ports.agenda.card(id.id, occurrence) : undefined;
      return card?.kind === 'entry' ? [...(card.answers ?? [])] : [];
    },
    tool(name: string, args: Record<string, unknown>) {
      const tool = s.person.features
        .flatMap((part) => part.tools ?? [])
        .find((one) => one.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return tool.run(args, call);
    },
    /** The titles of what is open. */
    list: async () =>
      (await s.request<{ entries: IEntryView[] }>('GET /agenda')).body.entries.flatMap(
        ({ title, state }) => (state === 'open' ? [title] : []),
      ),
  });
}

function lastOccurrence(items: readonly INewItem[]): string {
  const card = items
    .flatMap(({ cards = [] }) => cards)
    .findLast((one) => one.kind === 'entry' && one.occurrence);
  return card?.kind === 'entry' ? (card.occurrence ?? '') : '';
}
