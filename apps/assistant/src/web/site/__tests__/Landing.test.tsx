// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, type ISessionView } from '../../../shared/contract';
import { LocaleContext } from '../../app/words';
import en from '../../messages/site/en.json';
import { Landing } from '../Landing';
import { siteWords } from '../words';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

async function open(session?: ISessionView) {
  vi.stubGlobal('fetch', (path: string, { method }: RequestInit) => {
    if (method !== 'GET')
      return Promise.resolve(
        Response.json(path.endsWith('/code') ? { requestId: 'one' } : { isNew: false }),
      );
    return session ? Promise.resolve(Response.json(session)) : Promise.reject(new Error('away'));
  });
  const onSignedIn = vi.fn();
  render(
    <LocaleContext value="en">
      <Landing onSignedIn={onSignedIn} />
    </LocaleContext>,
  );
  await act(async () => undefined);
  return onSignedIn;
}
const isShown = (element: HTMLElement) => element.closest('[data-away]') === null;

describe('the first page', () => {
  it.each([undefined, { signedIn: false, signUp: true }])(
    'has the field for the address at its top and at its end',
    async (session) => {
      await open(session);
      const fields = screen.getAllByLabelText(en.signIn.email);
      expect(fields).toHaveLength(2);
      expect(fields.every(isShown)).toBe(true);
    },
  );

  it('opens the desk of somebody who is signed in, on the spot where the field keeps its room', async () => {
    await open({ signedIn: true, signUp: true });
    const ways = screen.getAllByRole('link', { name: en.frame.open });
    expect(ways.filter(isShown).map((way) => way.getAttribute('href'))).toEqual(['/app', '/app']);
    expect(screen.getAllByLabelText(en.signIn.email).some(isShown)).toBe(false);
  });

  it('goes on once the digits were right', async () => {
    const onSignedIn = await open({ signedIn: false, signUp: true });
    const [field] = screen.getAllByLabelText(en.signIn.email);
    if (!field) throw new Error('no field');
    fireEvent.change(field, { target: { value: 'jamie@example.com' } });
    await act(async () => void fireEvent.submit(field));
    const code = screen.getByLabelText(en.signIn.code);
    await act(async () => void fireEvent.change(code, { target: { value: '123456' } }));
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('says when the amounts are fresh again, which the server counts by the days of UTC', () => {
    const at = (zone: string) =>
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: 'numeric', minute: '2-digit' })
        .format(Date.UTC(2026, 11, 20))
        .replace(/^0(?=\d:)/u, '');
    const [korean, english] = [siteWords.ko.free, siteWords.en.free];
    expect(korean.at).toBe(at('Asia/Seoul'));
    for (const text of [korean.text, korean.used]) expect(text).toContain('9');
    expect(english.at).toBe(`${at('UTC')} UTC`.replace('00:00', '0:00'));
    for (const text of [english.text, english.used]) expect(text).toContain('midnight UTC');
  });

  it('states the amounts the server keeps to', async () => {
    await open();
    for (const [{ what }, amount] of [
      [en.free.amounts.messages, LIMITS.messagesPerDay],
      [en.free.amounts.searches, LIMITS.searchesPerDay],
      [en.free.amounts.letters, LIMITS.lettersPerDay],
    ] as const) {
      const row = screen.getByText(what).closest('div');
      expect(row && within(row).getByRole('definition').textContent).toBe(String(amount));
    }
  });
});
