// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleContext } from '../../app/words';
import en from '../../messages/site/en.json';
import ko from '../../messages/site/ko.json';
import { SignIn } from '../index';

const { signIn } = en;
const ADDRESS = 'jamie@example.com';

interface ICall {
  path: string;
  method: string;
  body?: Record<string, string>;
}
type TAnswer = [status: number, body: unknown];
const refusal = (status: number, code: string): TAnswer => [
  status,
  { error: { code, message: code } },
];

let calls: ICall[];
let signUp: boolean;
let codeAnswers: TAnswer[];
let sessionAnswers: TAnswer[];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-19T01:00:00Z') });
  sessionStorage.clear();
  calls = [];
  signUp = true;
  codeAnswers = [];
  sessionAnswers = [];
  let requests = 0;
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, string>) : undefined;
    if (method === 'GET') return Promise.resolve(Response.json({ signedIn: false, signUp }));
    calls.push({ path, method, ...(body ? { body } : {}) });
    const [status, answer] =
      path === '/api/session/code'
        ? (codeAnswers.shift() ?? [202, { requestId: `request-${++requests}` }])
        : (sessionAnswers.shift() ?? [200, { isNew: true }]);
    return Promise.resolve(Response.json(answer, { status }));
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Lets the answers that are under way arrive. */
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const open = async (locale: 'ko' | 'en' = 'en') => {
  const onSignedIn = vi.fn();
  render(
    <LocaleContext value={locale}>
      <SignIn onSignedIn={onSignedIn} />
    </LocaleContext>,
  );
  await settle();
  return onSignedIn;
};
const giveAddress = async (address = ADDRESS) => {
  fireEvent.change(screen.getByLabelText(signIn.email), { target: { value: address } });
  fireEvent.click(screen.getByRole('button', { name: signIn.start }));
  await settle();
};
const digits = () => screen.getByLabelText<HTMLInputElement>(signIn.code);
const type = async (value: string) => {
  fireEvent.change(digits(), { target: { value } });
  await settle();
};

it.each([
  ['en', en],
  ['ko', ko],
] as const)(
  'shows whoever looks for the visitor service where it is, in %s',
  async (locale, words) => {
    await open(locale);
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'frontdesk.robota.io' });
    expect(link.href).toBe('https://frontdesk.robota.io/app');
    const line = link.closest('p')!;
    expect(line.textContent).toBe(
      words.signIn.visitors.replace('{address}', 'frontdesk.robota.io'),
    );
    // Below the form, so that it keeps nobody from signing in.
    const form = screen.getByRole('button', { name: words.signIn.start }).closest('form')!;
    expect(form.compareDocumentPosition(line)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  },
);

describe('asking for the digits', () => {
  it('sends the address with the language of the page and goes on to the digits', async () => {
    await open('ko');
    fireEvent.change(screen.getByLabelText(ko.signIn.email), { target: { value: ` ${ADDRESS} ` } });
    fireEvent.click(screen.getByRole('button', { name: ko.signIn.start }));
    await settle();
    expect(calls).toEqual([
      { method: 'POST', path: '/api/session/code', body: { email: ADDRESS, locale: 'ko' } },
    ]);
    expect(document.activeElement).toBe(screen.getByLabelText(ko.signIn.code));
  });

  it('asks nobody when the address cannot be one', async () => {
    await open();
    await giveAddress('jamie');
    expect(calls).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe(signIn.wrong.email);
  });

  it.each([
    ['codes_daily_limit', signIn.wrong.codes_daily_limit],
    ['rate_limited', signIn.wrong.rate_limited],
    ['invalid', signIn.wrong.email],
    ['conflict', signIn.wrong.unavailable],
  ])('says in words what %s means', async (code, words) => {
    codeAnswers.push(refusal(429, code));
    await open();
    await giveAddress();
    expect(screen.getByRole('alert').textContent).toBe(words);
  });

  it('says kindly that nobody new is taken, and where to write', async () => {
    signUp = false;
    await open();
    expect(screen.getByRole('link', { name: 'contact@robota.io' })).toBeTruthy();
    expect(screen.getByRole('button', { name: signIn.start })).toBeTruthy();
    await giveAddress();
    expect(screen.getByRole('link', { name: 'contact@robota.io' })).toBeTruthy();
  });
});

describe('typing the digits', () => {
  it('signs in by itself with the last digit, and tells the zone of the browser', async () => {
    const onSignedIn = await open();
    await giveAddress();
    await type('12345');
    expect(calls).toHaveLength(1);
    await type('123456');
    expect(calls[1]).toEqual({
      method: 'POST',
      path: '/api/session',
      body: {
        email: ADDRESS,
        requestId: 'request-1',
        code: '123456',
        locale: 'en',
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith(true);
    expect(sessionStorage.length).toBe(0);
  });

  it('takes digits that are pasted with other characters, over what was typed', async () => {
    const onSignedIn = await open();
    await giveAddress();
    await type('9');
    fireEvent.paste(digits(), { clipboardData: { getData: () => 'Code: 123 456.' } });
    await settle();
    expect(calls[1]?.body?.['code']).toBe('123456');
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('says at the digits that they were wrong, and takes new ones', async () => {
    sessionAnswers.push(refusal(401, 'code_wrong'));
    const onSignedIn = await open();
    await giveAddress();
    await type('111111');
    const said = screen.getByRole('alert');
    expect(said.textContent).toBe(signIn.wrong.code_wrong);
    expect(digits().getAttribute('aria-describedby')).toBe(said.id);
    expect(digits().value).toBe('');
    expect(document.activeElement).toBe(digits());
    await type('123456');
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('sends again after a minute, and the digits of the mail before still work', async () => {
    const onSignedIn = await open();
    await giveAddress();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /60/u }).disabled).toBe(true);
    await settle(60_000);
    fireEvent.click(screen.getByRole('button', { name: signIn.again }));
    await settle();
    expect(screen.getByRole('status').textContent).toBe(signIn.sentAgain);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /60/u }).disabled).toBe(true);
    // The second request brought no mail, so nothing can be opened with it.
    sessionAnswers.push(refusal(401, 'code_expired'));
    await type('123456');
    expect(calls.slice(2).map(({ body }) => body?.['requestId'])).toEqual([
      'request-2',
      'request-1',
    ]);
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('says that the digits no longer work when no request is left', async () => {
    sessionAnswers.push(refusal(401, 'code_expired'));
    await open();
    await giveAddress();
    await type('123456');
    expect(screen.getByRole('alert').textContent).toBe(signIn.wrong.code_expired);
  });

  it('goes back for another address, and does not mail the first one twice within the minute', async () => {
    await open();
    await giveAddress();
    fireEvent.click(screen.getByRole('button', { name: signIn.other }));
    await giveAddress('other@example.com');
    fireEvent.click(screen.getByRole('button', { name: signIn.other }));
    await giveAddress();
    expect(calls.map(({ body }) => body?.['email'])).toEqual([ADDRESS, 'other@example.com']);
    await type('123456');
    expect(calls[2]?.body).toMatchObject({ email: ADDRESS, requestId: 'request-1' });
  });
});

describe('a reload while the mail is read', () => {
  it('comes back to the digits for ten minutes', async () => {
    await open();
    await giveAddress();
    cleanup();
    await settle(9 * 60_000);
    const onSignedIn = await open();
    await type('123456');
    expect(calls[1]?.body?.['requestId']).toBe('request-1');
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('starts anew after that, and after something else stands in its place', async () => {
    await open();
    await giveAddress();
    cleanup();
    await settle(10 * 60_000);
    await open();
    expect(screen.getByLabelText(signIn.email)).toBeTruthy();
    cleanup();
    sessionStorage.setItem('sign-in-codes', '[{"email":1}]');
    await open();
    expect(screen.getByLabelText(signIn.email)).toBeTruthy();
  });
});
