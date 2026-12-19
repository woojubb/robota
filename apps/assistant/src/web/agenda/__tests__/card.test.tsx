// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CallError } from '../../app/client';
import { renderOnDesk } from '../../dev/render';
import { NOW, sampleEntries } from '../../dev/sample-desk';
import { EntryCard } from '..';

const entries = sampleEntries('en');
const buttons = () => screen.queryAllByRole('button').map((button) => button.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('what was written into the agenda', () => {
  it('says when, what and how often, and can be changed or deleted before its time', () => {
    const editEntry = vi.fn();
    renderOnDesk(<EntryCard card={{ kind: 'entry', entry: entries.yoga }} />, { editEntry });
    expect(screen.getByRole('article').textContent).toBe(
      'Thursday, 7:00 PMWeeklyYogaChange the timeDelete',
    );
    press('Change the time');
    expect(editEntry).toHaveBeenCalledWith(entries.yoga);
  });

  it('goes on a press and comes back on another', async () => {
    const updatedAt = new Date(NOW + 1_000).toISOString();
    renderOnDesk(
      <EntryCard card={{ kind: 'entry', entry: entries.tax }} />,
      {},
      {
        'DELETE /agenda/:id': () => ({ entry: { ...entries.tax, state: 'gone', updatedAt } }),
        'PATCH /agenda/:id': () => ({ entry: { ...entries.tax, updatedAt } }),
      },
    );
    press('Delete');
    expect(await screen.findByText('Deleted.')).toBeTruthy();
    expect(buttons()).toEqual(['Take back']);
    press('Take back');
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('has no buttons once its time has passed', () => {
    renderOnDesk(<EntryCard card={{ kind: 'entry', entry: entries.left }} />);
    expect(screen.getByRole('article').textContent).toBe('Today, 9:00 AMCall the clinic');
  });
});

describe('a reminder that was just told', () => {
  const told = (answers?: ('done' | 'hour' | 'tomorrow')[], entry = entries.left) => (
    <EntryCard card={{ kind: 'entry', entry, occurrence: 'o1', ...(answers ? { answers } : {}) }} />
  );

  it('has exactly the buttons it was given', () => {
    renderOnDesk(told(['done', 'tomorrow']));
    expect(buttons()).toEqual(['Done', 'Tomorrow']);
  });

  it('says when it is told again after it was put off', async () => {
    const { calls } = renderOnDesk(
      told(['done', 'hour', 'tomorrow']),
      {},
      {
        'POST /occurrences/:id': () => ({
          entry: { ...entries.left, speaksAt: '2026-12-19T01:20:00.000Z' },
        }),
      },
    );
    press('In an hour');
    expect(await screen.findByText('I will tell you again: 10:20 AM.')).toBeTruthy();
    // It can still be done in the meantime.
    expect(buttons()).toEqual(['Done']);
    expect(calls).toEqual([
      { route: 'POST /occurrences/:id', params: ['o1'], body: { answer: 'hour' } },
    ]);
  });

  it('says what holds after the page was opened again', () => {
    const { unmount } = renderOnDesk(
      told(['done'], { ...entries.left, speaksAt: '2026-12-20T00:00:00.000Z' }),
    );
    expect(buttons()).toEqual(['Done']);
    expect(screen.getByRole('status').textContent).toBe(
      'I will tell you again: Tomorrow, 9:00 AM.',
    );
    unmount();
    renderOnDesk(told(undefined, { ...entries.left, state: 'done' }));
    expect(screen.getByRole('status').textContent).toBe('Finished.');
  });

  it('says nothing of the next time while a repeating one still waits for its answer', () => {
    renderOnDesk(told(['done', 'hour'], entries.yoga));
    expect(screen.queryByRole('status')).toBeNull();
    expect(buttons()).toEqual(['Done', 'In an hour']);
  });

  it('goes on with the next time of a repeating one that was done', async () => {
    renderOnDesk(
      told(['done'], entries.yoga),
      {},
      { 'POST /occurrences/:id': () => ({ entry: entries.yoga }) },
    );
    press('Done');
    expect(await screen.findByText('I will tell you next: Thursday, 7:00 PM.')).toBeTruthy();
  });

  it('keeps its buttons when the answer did not arrive, and says so', async () => {
    renderOnDesk(
      told(['done']),
      {},
      {
        'POST /occurrences/:id': () => {
          throw new CallError('offline');
        },
      },
    );
    press('Done');
    expect((await screen.findByRole('alert')).textContent).toMatch(/connection broke/u);
    expect(buttons()).toEqual(['Done']);
  });
});
