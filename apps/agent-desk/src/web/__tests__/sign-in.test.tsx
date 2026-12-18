// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../messages/en.json';
import { keepCodeRequest, keptCodeRequest } from '../site/app/code-request';
import { SignIn } from '../site/app/SignIn';
import { createWords, WordsContext } from '../words';

const EMAIL = 'mina@example.com';
const MINUTE = 60_000;
const refusal = (code: string) => Response.json({ error: { code, message: '' } }, { status: 401 });

/** Answers requests for codes with `request-1`, `request-2` and so on, and codes as told. */
function server(open: () => Response = () => Response.json({ user: { email: EMAIL } })) {
  const asked: unknown[] = [];
  const opened: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body: unknown = JSON.parse(String(init.body));
    if (path === '/api/session') {
      opened.push(body);
      return open();
    }
    asked.push(body);
    return Response.json({ requestId: `request-${asked.length}` }, { status: 202 });
  });
  return { asked, opened };
}

function show() {
  const onSignedIn = vi.fn();
  render(
    <WordsContext value={createWords('en', en)}>
      <SignIn onSignedIn={onSignedIn} />
    </WordsContext>,
  );
  return onSignedIn;
}
const askFor = (email: string) => {
  fireEvent.change(screen.getByLabelText(en.signIn.email), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: en.signIn.sendCode }));
};
const codeBox = () => screen.findByLabelText(en.signIn.code);
const enterCode = async () => fireEvent.change(await codeBox(), { target: { value: '123456' } });
const keep = (ago: number) =>
  keepCodeRequest({ email: EMAIL, requestId: 'request-0', askedAt: Date.now() - ago });

describe('SignIn', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens the session with the request the code was mailed for, and then forgets it', async () => {
    const { opened } = server();
    const onSignedIn = show();
    askFor(EMAIL);
    await codeBox();
    expect(keptCodeRequest()).toMatchObject({ email: EMAIL, requestId: 'request-1' });
    await enterCode();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith({ email: EMAIL }));
    expect(opened).toEqual([{ email: EMAIL, code: '123456', requestId: 'request-1' }]);
    expect(keptCodeRequest()).toBeUndefined();
  });

  it('comes back to the code after a reload, without asking for another one', async () => {
    const { asked, opened } = server();
    keep(MINUTE / 2);
    show();
    await codeBox();
    expect(screen.getByText(/another code in (?:30|29) s/u)).toBeTruthy();
    await enterCode();
    await waitFor(() => expect(opened).toMatchObject([{ requestId: 'request-0' }]));
    expect(asked).toEqual([]);
  });

  it('starts over once the code can no longer work', () => {
    server();
    keep(10 * MINUTE);
    show();
    expect(screen.getByLabelText(en.signIn.email)).toBeTruthy();
    expect(sessionStorage).toHaveLength(0);
  });

  it('uses the newest request after sending another code', async () => {
    const { asked, opened } = server();
    keep(2 * MINUTE);
    show();
    fireEvent.click(await screen.findByRole('button', { name: en.signIn.resend }));
    await screen.findByText(en.signIn.resent);
    expect(asked).toEqual([{ email: EMAIL, locale: 'en' }]);
    expect(keptCodeRequest()?.requestId).toBe('request-1');
    expect(screen.getByText(/another code in (?:60|59) s/u)).toBeTruthy();
    await enterCode();
    await waitFor(() => expect(opened).toMatchObject([{ requestId: 'request-1' }]));
  });

  it('drops the request with the address, but not for the same address a moment later', async () => {
    const { asked, opened } = server();
    show();
    askFor(EMAIL);
    await codeBox();
    fireEvent.click(screen.getByRole('button', { name: en.signIn.change }));
    expect(keptCodeRequest()).toBeUndefined();
    // Asking again within the minute would bring no mail and make the one on its way useless.
    askFor(EMAIL.toUpperCase());
    await codeBox();
    expect(asked).toHaveLength(1);
    expect(keptCodeRequest()?.requestId).toBe('request-1');

    fireEvent.click(screen.getByRole('button', { name: en.signIn.change }));
    askFor('dana@example.com');
    await codeBox();
    await enterCode();
    await waitFor(() =>
      expect(opened).toMatchObject([{ email: 'dana@example.com', requestId: 'request-2' }]),
    );
  });

  it('keeps the request after a wrong code and lets go of an expired one', async () => {
    let code = 'code_wrong';
    server(() => refusal(code));
    keep(2 * MINUTE);
    show();
    await enterCode();
    await screen.findByText(en.errors.code_wrong);
    expect(keptCodeRequest()?.requestId).toBe('request-0');
    code = 'code_expired';
    await enterCode();
    await screen.findByText(en.errors.code_expired);
    await waitFor(() => expect(keptCodeRequest()).toBeUndefined());
    expect(screen.getByRole('button', { name: en.signIn.resend })).toBeTruthy();
  });
});
