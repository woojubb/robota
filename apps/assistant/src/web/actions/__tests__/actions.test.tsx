// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IActionView, TActionState } from '../../../shared/contract';
import { CallError } from '../../app/client';
import type { IDesk, IDeskActions } from '../../app/desk';
import { renderOnDesk } from '../../dev/render';
import { NOW, sampleDesk, sampleLetter } from '../../dev/sample-desk';
import { ActionCard } from '..';

const letter = sampleLetter('en');
const action = (state: TActionState, change: Partial<IActionView> = {}): IActionView => ({
  id: 'a1',
  kind: 'letter',
  state,
  letter,
  createdAt: new Date(NOW).toISOString(),
  expiresAt: '2026-12-30T00:41:00.000Z',
  ...change,
});
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const write = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

function show(
  shown: IActionView,
  answer: () => IActionView | Promise<IActionView> = () => action('doing'),
  change: Partial<IDesk & IDeskActions> = {},
) {
  return renderOnDesk(<ActionCard card={{ kind: 'action', action: shown }} />, change, {
    'POST /actions/:id': async () => ({ action: await answer() }),
    'POST /messages': () => ({ rev: 1 }),
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a mail that waits', () => {
  it('shows in whose name, to whom and the exact words, and until when it waits', () => {
    show(action('waiting'));
    const text = document.body.textContent;
    for (const part of ['Jiwoo, jiwoo@example.com', letter.to, letter.subject, letter.body])
      expect(text).toContain(part);
    expect(text).toContain('I will wait until December 30.');
    expect(text).not.toContain('never gave me this address');
  });

  it('names only the address of a person who gave no name', () => {
    const { profile } = sampleDesk('en').desk;
    show(action('waiting'), undefined, { profile: { ...profile, callMe: undefined } });
    expect(screen.getByText('jiwoo@example.com')).toBeTruthy();
    expect(screen.getByText(/The mail states this address/u)).toBeTruthy();
  });

  it('is sent once however often it is pressed', async () => {
    let arrive = (_action: IActionView): void => undefined;
    const answer = new Promise<IActionView>((resolve) => (arrive = resolve));
    const { calls } = show(action('waiting'), () => answer);
    press('Send');
    press('Send');
    arrive(action('doing'));
    expect(await screen.findByText('Sending.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(calls).toEqual([
      { route: 'POST /actions/:id', params: ['a1'], body: { approve: true } },
    ]);
  });

  it('is changed in the card, and the changed words are the ones sent', async () => {
    const { calls } = show(action('waiting'));
    press('Change');
    write('Subject', 'Saturday');
    press('Send');
    expect(await screen.findByText('Sending.')).toBeTruthy();
    expect(calls[0]?.body).toEqual({ approve: true, letter: { ...letter, subject: 'Saturday' } });
  });

  it('can be put back as it was', async () => {
    const { calls } = show(action('waiting'));
    press('Change');
    write('Text', 'something else');
    press('Undo changes');
    expect(document.body.textContent).toContain(letter.body);
    press('Send');
    expect(await screen.findByText('Sending.')).toBeTruthy();
    expect(calls[0]?.body).toEqual({ approve: true });
  });

  it('says at the field what keeps it from being sent', () => {
    const { calls } = show(action('waiting'));
    press('Change');
    write('To', 'minsu');
    press('Send');
    expect(screen.getByRole('alert').textContent).toBe('Please check the email address.');
    expect(calls).toEqual([]);
  });

  it('marks in words an address the person never gave, until they write another one', () => {
    show(action('waiting', { letter: { ...letter, unfamiliar: true } }));
    expect(screen.getByText(/You never gave me this address yourself/u)).toBeTruthy();
    press('Change');
    write('To', 'min.su@example.com');
    expect(screen.queryByText(/You never gave me this address yourself/u)).toBeNull();
  });

  it('is not sent on the other button', async () => {
    const { calls } = show(action('waiting'), () => action('declined'));
    press('Do not send');
    expect(await screen.findByText('Not sent.')).toBeTruthy();
    expect(calls[0]?.body).toEqual({ approve: false });
  });

  it.each([
    ['person_daily_limit', /^Up to 3 emails a day, and 1 in the first 24 hours/u],
    ['offline', /it will not go out twice/u],
    ['conflict', /already decided in another window/u],
  ] as const)('explains a refusal and stays (%s)', async (code, said) => {
    show(action('waiting'), () => {
      throw new CallError(code);
    });
    press('Send');
    expect((await screen.findByRole('alert')).textContent).toMatch(said);
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });
});

describe('what became of a mail', () => {
  it('is said in plain words for every state, and only an open question or a failure offers another', () => {
    const said = (['doing', 'done', 'declined', 'expired', 'refused', 'unknown'] as const).map(
      (state) => {
        show(action(state));
        const row = [
          screen.getByRole('status').textContent,
          screen.queryByRole('button', { name: 'Write it again as a new email' }) !== null,
        ];
        cleanup();
        return row;
      },
    );
    expect(said).toEqual([
      ['Sending.', false],
      ['Sent. If the address is wrong, it will not arrive.', false],
      ['Not sent.', true],
      ['The time ran out, so it was not sent.', true],
      ['It could not be sent. The conversation says why.', true],
      [expect.stringMatching(/^It is not certain .* It may have gone out/u), true],
    ]);
  });

  it('asks the assistant for a new one with the same words, once', async () => {
    const { calls } = show(action('unknown'));
    press('Write it again as a new email');
    expect(await screen.findByText(/I asked for a new email/u)).toBeTruthy();
    expect(calls).toHaveLength(1);
    const { id, text } = calls[0]?.body as { id: string; text: string };
    // By this the server knows that the person did not type the address in it.
    expect(id).toMatch(/^letter-[\da-f-]{36}$/u);
    for (const part of [letter.to, letter.subject, letter.body]) expect(text).toContain(part);
  });
});

describe('many at once', () => {
  const titles = Array.from({ length: 9 }, (_, n) => `Entry ${n + 1}`);
  const many = (
    change: Partial<NonNullable<IActionView['many']>>,
    state: TActionState = 'waiting',
  ) =>
    action(state, {
      kind: 'many',
      letter: undefined,
      many: { what: 'entries', does: 'remove', titles, ...change },
    });

  it('names them all before anything is deleted', async () => {
    const { calls } = show(many({}), () => many({}, 'done'));
    expect(screen.getByRole('heading').textContent).toBe('Delete 9 agenda entries?');
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    press('Show 3 more');
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(titles);
    press('Delete');
    expect((await screen.findByText('Deleted.')).tagName).toBe('H3');
    expect(calls[0]?.body).toEqual({ approve: true });
  });

  it('says what every one of them would become', () => {
    const change = { date: '2026-12-22', time: '09:00', repeat: null, leadMinutes: 60 };
    show(many({ does: 'change', titles: ['Dentist', 'Yoga', 'Call'], change }));
    expect(screen.getByText('All of them will become').parentElement?.textContent).toBe(
      'All of them will becomeDayTuesday, December 22Time9:00 AMRepeatOnceReminder1 h before',
    );
    cleanup();
    show(many({ does: 'change', change: { repeat: { every: 'week', days: [1, 3] } } }));
    expect(screen.getByText('Every Mon, Wed')).toBeTruthy();
  });

  it('hides nothing of a change: finishing them, and what cannot be read as a time', () => {
    const change = { done: true, time: 'soon' } as NonNullable<IActionView['many']>['change'];
    show(many({ does: 'change', ...(change ? { change } : {}) }));
    expect(screen.getByText('All of them will become').parentElement?.textContent).toBe(
      'All of them will becomeTimesoonStateFinished',
    );
  });

  it('leaves them on the other button', async () => {
    show(many({ what: 'memories' }), () => many({ what: 'memories' }, 'declined'));
    press('Leave them');
    expect(await screen.findByText('Left as they were.')).toBeTruthy();
  });
});
