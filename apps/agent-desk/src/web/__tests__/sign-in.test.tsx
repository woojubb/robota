// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../messages/en.json';
import { CODE_REQUESTS } from '../site/leaving';
import { SignIn } from '../site/app/SignIn';
import { createWords, WordsContext } from '../words';

const EMAIL = 'mina@example.com';
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const refusal = (code: string) => Response.json({ error: { code, message: '' } }, { status: 401 });

interface IOpened {
  email: string;
  code: string;
  requestId: string;
}
const welcome = () => Response.json({ user: { email: EMAIL } });
/** Answers requests for codes with `request-1`, `request-2` and so on, and codes as told. */
function server(open: (body: IOpened) => Response = welcome) {
  const asked: unknown[] = [];
  const opened: IOpened[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body: unknown = JSON.parse(String(init.body));
    if (path === '/api/session') {
      opened.push(body as IOpened);
      return open(body as IOpened);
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
/**
 * Resolves when the page starts to count the seconds; to be called before what makes it count. React
 * starts the timer only after it has put the seconds on the page, in a task of its own, so the page can
 * show them while the clock that moves would not reach it yet.
 */
function counting(): Promise<void> {
  const start = globalThis.setInterval;
  return new Promise((resolve) => {
    const starts = vi.spyOn(globalThis, 'setInterval').mockImplementation((...given) => {
      const timer = start(...given);
      // The waits of the testing library start timers as well, with a shorter period.
      if (given[1] === SECOND) {
        starts.mockRestore();
        resolve();
      }
      return timer;
    });
  });
}
const enterCode = async () => fireEvent.change(await codeBox(), { target: { value: '123456' } });
/** Requests of so long ago each, named `old-0`, `old-1` and so on. */
const keep = (...ago: number[]) =>
  sessionStorage.setItem(
    CODE_REQUESTS,
    JSON.stringify(
      ago.map((ms, index) => ({
        email: EMAIL,
        requestId: `old-${index}`,
        askedAt: Date.now() - ms,
      })),
    ),
  );
const inTab = () =>
  JSON.parse(sessionStorage.getItem(CODE_REQUESTS) ?? '[]') as { requestId: string }[];
const kept = () => inTab().map(({ requestId }) => requestId);
const tried = (opened: IOpened[]) => opened.map(({ requestId }) => requestId);

describe('SignIn', () => {
  beforeEach(() => {
    sessionStorage.clear();
    // The clock stands still, so a countdown reads the same however slow the machine is.
    vi.useFakeTimers({
      toFake: ['Date', 'setInterval', 'clearInterval'],
      now: new Date('2026-12-19T01:00:00Z'),
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says what became of the name and the address an owner knew', () => {
    show();
    for (const word of ['Robota Desk', en.common.brand, 'frontdesk.robota.io'])
      expect(screen.getByText(en.site.moved).textContent).toContain(word);
  });

  it('opens the session with the request the code was mailed for, and then forgets it', async () => {
    const { opened } = server();
    const onSignedIn = show();
    askFor(EMAIL);
    await codeBox();
    expect(inTab()).toMatchObject([{ email: EMAIL, requestId: 'request-1' }]);
    await enterCode();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith({ email: EMAIL }));
    expect(opened).toEqual([{ email: EMAIL, code: '123456', requestId: 'request-1' }]);
    expect(kept()).toEqual([]);
  });

  it.each([
    ['for the first', undefined],
    ['for another', 2 * MINUTE],
  ])('says when a network can get codes again, asked %s', async (_, ago) => {
    vi.stubGlobal('fetch', async () => refusal('codes_daily_limit'));
    if (ago) keep(ago);
    show();
    if (ago) fireEvent.click(await screen.findByRole('button', { name: en.signIn.resend }));
    else askFor(EMAIL);
    const said = await screen.findByText(/all the sign-in codes/u);
    expect(said.textContent).toMatch(/from \d+(?::\d+)?\s[AP]M (?:today|tomorrow)\.$/u);
    // The code of before may still work.
    expect(kept()).toEqual(ago ? ['old-0'] : []);
  });

  it('comes back to the code after a reload, without asking for another one', async () => {
    const { asked, opened } = server();
    keep(MINUTE / 2);
    show();
    await codeBox();
    expect(screen.getByText(/another code in 30 s/u)).toBeTruthy();
    await enterCode();
    await waitFor(() => expect(tried(opened)).toEqual(['old-0']));
    expect(asked).toEqual([]);
  });

  it('starts over once the code can no longer work', () => {
    server();
    keep(10 * MINUTE);
    show();
    expect(screen.getByLabelText(en.signIn.email)).toBeTruthy();
    expect(sessionStorage).toHaveLength(0);
  });

  it('counts down to the next code and then offers it', async () => {
    server();
    show();
    const counts = counting();
    askFor(EMAIL);
    await codeBox();
    await counts;
    expect(screen.getByText(/another code in 60 s/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.signIn.resend })).toBeNull();
    const pass = (seconds: number) => act(() => void vi.advanceTimersByTime(seconds * SECOND));
    pass(1);
    expect(screen.getByText(/another code in 59 s/u)).toBeTruthy();
    pass(58);
    expect(screen.getByText(/another code in 1 s/u)).toBeTruthy();
    pass(1);
    expect(screen.getByRole('button', { name: en.signIn.resend })).toBeTruthy();
  });

  it('uses the newest request after sending another code', async () => {
    const { asked, opened } = server();
    keep(2 * MINUTE);
    show();
    fireEvent.click(await screen.findByRole('button', { name: en.signIn.resend }));
    await screen.findByText(en.signIn.resent);
    expect(asked).toEqual([{ email: EMAIL, locale: 'en' }]);
    expect(kept()).toEqual(['request-1', 'old-0']);
    expect(screen.getByText(/another code in 60 s/u)).toBeTruthy();
    await enterCode();
    await waitFor(() => expect(tried(opened)).toEqual(['request-1']));
  });

  describe('when the newest request brought no mail', () => {
    const only =
      (live: string, code = '123456') =>
      ({ requestId, code: typed }: IOpened) =>
        requestId !== live
          ? refusal('code_expired')
          : typed === code
            ? welcome()
            : refusal('code_wrong');

    it('opens the session with an earlier one whose code still lives', async () => {
      const { opened } = server(only('old-1'));
      keep(MINUTE, 3 * MINUTE, 5 * MINUTE, 11 * MINUTE);
      const onSignedIn = show();
      fireEvent.click(await screen.findByRole('button', { name: en.signIn.resend }));
      await screen.findByText(en.signIn.resent);
      await enterCode();
      await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
      // Newest first, and none after the one that worked.
      expect(tried(opened)).toEqual(['request-1', 'old-0', 'old-1']);
    });

    it('stops at a wrong code, and does not ask again about requests that are over', async () => {
      const { opened } = server(only('old-1', '654321'));
      keep(2 * MINUTE, 3 * MINUTE, 4 * MINUTE);
      const onSignedIn = show();
      await enterCode();
      await screen.findByText(en.errors.code_wrong);
      expect(screen.queryByText(en.errors.code_expired)).toBeNull();
      expect(tried(opened)).toEqual(['old-0', 'old-1']);
      // What is over stays known over a reload too.
      cleanup();
      show();
      fireEvent.change(await codeBox(), { target: { value: '654321' } });
      await waitFor(() => expect(tried(opened)).toEqual(['old-0', 'old-1', 'old-1']));
      expect(onSignedIn).not.toHaveBeenCalled();
    });

    it('says that a code is of no use only after every live request was tried', async () => {
      const { opened } = server(() => refusal('code_expired'));
      keep(2 * MINUTE, 9 * MINUTE, 10 * MINUTE);
      show();
      await enterCode();
      await screen.findByText(en.errors.code_expired);
      expect(tried(opened)).toEqual(['old-0', 'old-1']);
      expect(kept()).toEqual([]);
      // There is nothing left to try, so nothing is asked.
      await enterCode();
      await screen.findByText(en.errors.code_expired);
      expect(opened).toHaveLength(2);
    });

    it('stops at any other refusal, and goes on from there the next time', async () => {
      let busy = true;
      const { opened } = server(({ requestId }) => {
        if (requestId === 'old-0') return refusal('code_expired');
        return busy ? refusal('rate_limited') : welcome();
      });
      keep(2 * MINUTE, 3 * MINUTE, 4 * MINUTE);
      const onSignedIn = show();
      await enterCode();
      await screen.findByText(en.errors.rate_limited);
      busy = false;
      await enterCode();
      await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
      expect(tried(opened)).toEqual(['old-0', 'old-1', 'old-1']);
    });

    it('also after another address was typed by mistake', async () => {
      const { asked, opened } = server(only('request-1'));
      const onSignedIn = show();
      for (const address of [EMAIL, 'mino@example.com']) {
        askFor(address);
        await codeBox();
        fireEvent.click(screen.getByRole('button', { name: en.signIn.change }));
      }
      askFor(EMAIL);
      await enterCode();
      await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
      expect(asked).toHaveLength(2);
      expect(tried(opened)).toEqual(['request-1']);
    });
  });

  it('forgets the requests in the tab with the address, but not for the same address a moment later', async () => {
    const { asked, opened } = server();
    show();
    askFor(EMAIL);
    await codeBox();
    fireEvent.click(screen.getByRole('button', { name: en.signIn.change }));
    expect(kept()).toEqual([]);
    // Asking again within the minute would bring no mail.
    askFor(EMAIL.toUpperCase());
    await codeBox();
    expect(asked).toHaveLength(1);
    expect(kept()).toEqual(['request-1']);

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
    expect(kept()).toEqual(['old-0']);
    code = 'code_expired';
    await enterCode();
    await screen.findByText(en.errors.code_expired);
    expect(kept()).toEqual([]);
    expect(screen.getByRole('button', { name: en.signIn.resend })).toBeTruthy();
  });
});
