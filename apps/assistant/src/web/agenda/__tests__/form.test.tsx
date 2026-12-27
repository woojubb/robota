// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, type IEntryInput, type IEntryView } from '../../../shared/contract';
import { CallError } from '../../app/client';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { NOW, sampleEntries } from '../../dev/sample-desk';
import { EntryDialog } from '..';

const entries = sampleEntries('en');
/** By the beginning of its label, which the words under the field belong to. */
const at = (label: string) =>
  screen.getByLabelText<HTMLInputElement>((text) => text.startsWith(label));
const write = (label: string, value: string) => fireEvent.change(at(label), { target: { value } });
const pick = (name: string) => fireEvent.click(screen.getByLabelText(name));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** What stands under a field as wrong there. */
const wrongAt = (label: string): string => {
  const field = at(label);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  return document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
};

type TEntry = IEntryView | Partial<IEntryInput>;
/** The dialog as the page has it: there until it closes itself. */
function Opened({ entry }: { entry: TEntry }) {
  const [isOpen, setOpen] = useState(true);
  return isOpen ? <EntryDialog entry={entry} onClose={() => setOpen(false)} /> : null;
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

function open(entry: TEntry, refusal?: CallError['code'], more: readonly IEntryView[] = []) {
  const answer = () => {
    if (refusal) throw new CallError(refusal);
    return { entry: entries.tax };
  };
  const shown = renderOnDesk(
    <Opened entry={entry} />,
    { entries: more },
    {
      'POST /agenda': answer,
      'PATCH /agenda/:id': answer,
      'DELETE /agenda/:id': answer,
      'PATCH /profile': () => ({ profile: shown.desk.profile }),
    },
  );
  return shown;
}

beforeAll(dialogGaps);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('writing an entry', () => {
  it('preserves the end of a long request and requires an edit before scheduling a repeated lookup', async () => {
    const title = '🚆'.repeat(LIMITS.titleChars) + ' next week';
    const { calls } = open({ kind: 'remind', title });
    expect(at('What is it?').value).toBe(title);
    expect(wrongAt('What is it?')).toContain(String(LIMITS.titleChars));
    fireEvent.submit(at('What is it?').closest('form')!);
    expect(calls).toEqual([]);
    write('What is it?', 'Check train tickets');
    pick('Look it up for me');
    write('Repeat', 'weekday');
    press('Save');
    await closed();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      route: 'POST /agenda',
      body: { kind: 'look', title: 'Check train tickets', repeat: { every: 'weekday' } },
    });
  });

  it('needs little: a title, at the next full hour today', async () => {
    const { calls } = open({});
    write('What is it?', '  Call mother ');
    expect(screen.getByText('I will speak up: Today, 10:00 AM.')).toBeTruthy();
    press('Save');
    await closed();
    expect(calls).toEqual([
      {
        route: 'POST /agenda',
        body: {
          kind: 'remind',
          title: 'Call mother',
          date: '2026-12-19',
          time: '10:00',
          repeat: null,
        },
      },
    ]);
  });

  it('asks an appointment how long before, and says when that is', async () => {
    const { calls } = open({ title: 'Dentist', date: '2026-12-22', time: '15:00' });
    pick('Appointment');
    expect(screen.getByText('I will tell you ahead: Tuesday, 2:00 PM.')).toBeTruthy();
    write('When should I tell you?', '1440');
    expect(screen.getByText('I will tell you ahead: Monday, 3:00 PM.')).toBeTruthy();
    press('Save');
    await closed();
    expect(calls[0]?.body).toMatchObject({ kind: 'appointment', leadMinutes: 1_440 });
  });

  it('says so when an appointment is too near to be told as early as that', () => {
    open({ kind: 'appointment', title: 'Dentist', date: '2026-12-19', time: '10:30' });
    expect(screen.getByText(/so I will tell you 10 minutes before/u)).toBeTruthy();
    write('Time', '09:45');
    expect(screen.getByText(/I will only note it down/u)).toBeTruthy();
  });

  it('repeats on chosen days, beginning with the day of the date', async () => {
    const { calls } = open({ title: 'Yoga', date: '2026-12-22', time: '19:00' });
    write('Repeat', 'week');
    write('Day', '2026-12-24');
    pick('Tue');
    expect(screen.getByText('I will speak up: Thursday, 7:00 PM.')).toBeTruthy();
    press('Save');
    await closed();
    expect(calls[0]?.body).toMatchObject({ repeat: { every: 'week', days: [2, 4] } });
  });

  it('asks a task for nothing but its title', async () => {
    const { calls } = open({});
    pick('Just a task');
    expect(screen.queryByLabelText('Time')).toBeNull();
    expect(at('Day').value).toBe('');
    write('What is it?', 'Buy milk');
    press('Save');
    await closed();
    expect(calls[0]?.body).toEqual({ kind: 'todo', title: 'Buy milk' });
  });

  it('says at the field what is missing, and sends nothing', () => {
    const { calls } = open({});
    press('Save');
    expect(wrongAt('What is it?')).toBe('Write what it is.');
    write('What is it?', 'Call');
    write('Time', '');
    press('Save');
    expect(wrongAt('Time')).toBe('Pick a time.');
    write('Time', '11:00');
    write('Repeat', 'week');
    pick('Sat');
    press('Save');
    expect(screen.getByRole('alert').textContent).toBe('Pick at least one day.');
    expect(calls).toEqual([]);
  });

  it('says at the day or at the time that it has passed, before asking and when refused', async () => {
    const { calls } = open({ title: 'Call', date: '2026-12-18', time: '11:00' });
    press('Save');
    expect(wrongAt('Day')).toMatch(/^That day has passed/u);
    write('Day', '2026-12-19');
    write('Time', '09:30');
    press('Save');
    expect(wrongAt('Time')).toMatch(/^That time has passed/u);
    expect(calls).toEqual([]);
    cleanup();
    open({ title: 'Call', date: '2026-12-19', time: '09:42' }, 'past');
    press('Save');
    await waitFor(() => expect(wrongAt('Time')).toMatch(/^That time has passed/u));
  });

  it('says what is full, and how to go on', async () => {
    open({ title: 'Call' }, 'full');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/up to 300 entries/u);
    cleanup();
    const look = { ...entries.insurance, repeat: { every: 'day' } as const };
    const looks = Array.from({ length: LIMITS.repeatingLooks }, (_, n) => ({
      ...look,
      id: `l${n}`,
    }));
    open({ kind: 'look', title: 'News', repeat: { every: 'day' } }, 'full', looks);
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Make this one happen once/u);
  });
});

describe('changing an entry', () => {
  it('gives a task a day, takes it away again, or makes a reminder of it', async () => {
    const task: IEntryView = { ...entries.quilt, date: '2026-12-22' };
    const bodyAfter = async (change: () => void) => {
      const { calls } = open(task);
      change();
      press('Save');
      await closed();
      cleanup();
      expect(calls).toHaveLength(1);
      return calls[0]?.body;
    };
    expect(await bodyAfter(() => write('Day', '2026-12-23'))).toEqual({
      kind: 'todo',
      date: '2026-12-23',
    });
    expect(await bodyAfter(() => write('Day', ''))).toEqual({ kind: 'todo' });
    expect(await bodyAfter(() => pick('Remind me'))).toEqual({
      kind: 'remind',
      time: '10:00',
      repeat: null,
    });
  });

  it('sends only what is different', async () => {
    const { calls } = open(entries.yoga);
    expect(at('Day').value).toBe('2026-12-24');
    write('Time', '20:00');
    press('Save');
    await closed();
    expect(calls).toEqual([
      { route: 'PATCH /agenda/:id', params: ['e5'], body: { time: '20:00' } },
    ]);
  });

  it('renames one whose time has passed without touching the time', async () => {
    const { calls } = open(entries.left);
    write('What is it?', 'Call the dentist');
    press('Save');
    await closed();
    expect(calls[0]?.body).toEqual({ title: 'Call the dentist' });
  });

  it('finishes or deletes it, and cannot finish what repeats', async () => {
    const { calls } = open(entries.tax);
    press('Done');
    await closed();
    expect(calls[0]).toMatchObject({ route: 'PATCH /agenda/:id', body: { state: 'done' } });
    cleanup();
    const repeating = open(entries.yoga);
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    press('Delete');
    await closed();
    expect(repeating.calls[0]).toMatchObject({ route: 'DELETE /agenda/:id', params: ['e5'] });
  });

  it('changes only the time of the briefing, which is a setting', async () => {
    const { calls } = open(entries.briefing);
    write('Time', '07:30');
    press('Save');
    await closed();
    expect(calls).toEqual([
      { route: 'PATCH /profile', body: { briefing: { on: true, at: '07:30' } } },
    ]);
  });
});
