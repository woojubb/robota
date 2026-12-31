// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IEntryView } from '../../../shared/contract';
import { standInBrowser } from '../../app/__tests__/browser';
import { Shell } from '../../app/Shell';
import { renderOnDesk } from '../../dev/render';
import { NOW, sampleEntries } from '../../dev/sample-desk';
import { words } from '../../messages/thread';
import { AgendaScreen } from '..';

const entries = sampleEntries('en');
const groups = () =>
  screen.getAllByRole('region').map((region) => [
    region.getAttribute('aria-label'),
    ...within(region)
      .getAllByRole('listitem')
      .map((row) => row.textContent),
  ]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the agenda', () => {
  it('stands day by day with how often each comes, what was left first and tasks without a date last', () => {
    renderOnDesk(<AgendaScreen />);
    expect(groups()).toEqual([
      ['Not finished yet', '9:00Call the clinicTodayDone'],
      ['Tomorrow', '8:00Morning briefingDaily', '9:00Gather the tax papersOnce'],
      ['Monday', '15:00DentistI tell you ahead: Monday, 2:00 PMOnce'],
      ['Thursday', '19:00YogaWeekly'],
      ['December 31', '10:00Compare insurance renewals and tell meOnce'],
      ['To do, no date', 'Take the winter quilt to the cleanersTo doDone'],
      ['Finished or deleted', 'Buy milkFinishedTake back', 'Send the parcelDeletedTake back'],
    ]);
  });

  it("counts the days of the person's own zone and moves on with them", () => {
    const { desk, update } = renderOnDesk(<AgendaScreen />, { entries: [entries.tax] });
    update({ profile: { ...desk.profile, zone: 'America/Los_Angeles' } });
    // Nine in the morning of the 20th in Seoul is four in the afternoon of the 19th there, where it is the 18th.
    expect(groups()).toEqual([['Tomorrow', '16:00Gather the tax papersOnce']]);
  });

  it('says on which days a week comes when there are several', () => {
    const twice: IEntryView = { ...entries.yoga, repeat: { every: 'week', days: [2, 4] } };
    renderOnDesk(<AgendaScreen />, { entries: [twice] });
    expect(groups()).toEqual([['Thursday', '19:00YogaEvery Tue, Thu']]);
  });

  it('keeps a task for a day in that day, and leaves it only when the day is over', () => {
    const task = (id: string, date: string): IEntryView => ({
      ...entries.quilt,
      id,
      title: id,
      date,
    });
    renderOnDesk(<AgendaScreen />, {
      entries: [task('late', '2026-12-18'), task('now', '2026-12-19'), task('next', '2026-12-20')],
    });
    expect(groups()).toEqual([
      ['Not finished yet', 'lateYesterdayDone'],
      ['Today', 'nowTo do'],
      ['Tomorrow', 'nextTo do'],
    ]);
  });

  it('stands at the time something was put off to', () => {
    const later = { ...entries.left, at: '2026-12-19T00:00:00Z', speaksAt: '2026-12-19T01:20:00Z' };
    renderOnDesk(<AgendaScreen />, { entries: [later] });
    expect(groups()[0]).toEqual([
      'Today',
      '10:20Call the clinicI will tell you again: 10:20 AM.Once',
    ]);
  });

  it('opens an entry on a press, and an empty form for a new one', () => {
    const editEntry = vi.fn();
    renderOnDesk(<AgendaScreen />, { editEntry });
    fireEvent.click(screen.getByRole('button', { name: 'Yoga' }));
    fireEvent.click(screen.getByRole('button', { name: 'Write one' }));
    expect(editEntry.mock.calls).toEqual([[entries.yoga], [{}]]);
  });

  it('finishes a task and takes a deleted one back', async () => {
    const refresh = vi.fn();
    const { calls } = renderOnDesk(
      <AgendaScreen />,
      { refresh },
      { 'PATCH /agenda/:id': () => ({ entry: entries.quilt }) },
    );
    const takeBack = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Take back Send the parcel',
    });
    // The buttons rest while a change is on its way.
    const over = () => waitFor(() => expect(takeBack.disabled).toBe(false));
    fireEvent.click(
      screen.getByRole('button', { name: 'Take the winter quilt to the cleaners: done' }),
    );
    expect(takeBack.disabled).toBe(true);
    await over();
    expect(refresh).toHaveBeenCalledTimes(1);
    fireEvent.click(takeBack);
    await over();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([
      { route: 'PATCH /agenda/:id', params: ['e7'], body: { state: 'done' } },
      { route: 'PATCH /agenda/:id', params: ['e9'], body: { state: 'open' } },
    ]);
  });

  it('offers for a day only to take something back', () => {
    const updatedAt = new Date(NOW - 25 * 3_600_000).toISOString();
    renderOnDesk(<AgendaScreen />, { entries: [{ ...entries.gone, updatedAt }] });
    expect(screen.queryByText('Send the parcel')).toBeNull();
    expect(screen.getByText(/^Nothing planned yet/u)).toBeTruthy();
  });
});

describe('the agenda beside the conversation', () => {
  let browser: ReturnType<typeof standInBrowser>;
  const next = { title: entries.briefing.title, at: '2026-12-20T08:00:00+09:00' };
  const reminder = () => screen.queryByRole('link', { name: /^Next /u });

  beforeEach(() => {
    browser = standInBrowser();
    history.replaceState(null, '', '/app');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the next ones with their day, and a repeating one with its own', () => {
    renderOnDesk(<Shell />);
    const agenda = within(screen.getByRole('region', { name: 'Agenda' }));
    expect(agenda.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      '9:00Call the clinicToday',
      '8:00Morning briefingDaily',
      '9:00Gather the tax papersTomorrow',
      '15:00DentistMonday',
      '19:00YogaEvery Thu',
      '10:00Compare insurance renewals and tell meDecember 31',
    ]);
    expect(agenda.getByRole('link', { name: 'Show all' }).getAttribute('href')).toBe('/app/agenda');
  });

  it('restores the reminder whenever the matching occurrence is no longer shown', () => {
    const { update } = renderOnDesk(<Shell />, { next });
    expect(screen.getByRole('button', { name: next.title })).toBeTruthy();
    expect(reminder()).toBeNull();
    act(() => browser.width('narrow'));
    expect(reminder()?.textContent).toContain(next.title);
    act(() => browser.width('wide'));
    expect(reminder()).toBeNull();

    const late = Array.from({ length: 6 }, (_, index) => ({ ...entries.left, id: String(index) }));
    update({ entries: [...late, entries.briefing] });
    expect(screen.queryByRole('button', { name: next.title })).toBeNull();
    expect(reminder()?.textContent).toContain(next.title);
    update({ entries: [...late.slice(1), entries.briefing] });
    expect(reminder()).toBeNull();
  });

  it('keeps a changed title, a different instant and the empty state in the conversation', () => {
    const { update } = renderOnDesk(<Shell />, { next });
    update({ entries: [{ ...entries.briefing, title: 'Edited' }] });
    expect(reminder()?.textContent).toContain(next.title);
    update({ entries: [{ ...entries.briefing, at: '2026-12-20T08:00:10+09:00' }] });
    expect(reminder()?.textContent).toContain(next.title);
    update({ next: undefined });
    expect(screen.getByText(words.en.noNext)).toBeTruthy();
  });

  it('matches a postponed occurrence only at the time actually displayed', () => {
    const entry = { ...entries.left, at: '2026-12-19T00:00:00Z', speaksAt: '2026-12-19T01:20:00Z' };
    const { update } = renderOnDesk(<Shell />, {
      entries: [entry],
      next: { title: entry.title, at: entry.at },
    });
    expect(reminder()?.textContent).toContain(entry.title);
    update({ next: { title: entry.title, at: entry.speaksAt } });
    expect(reminder()).toBeNull();
  });
});
