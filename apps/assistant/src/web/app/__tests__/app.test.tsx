// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IStart } from '../../../shared/contract';
import { words as appWords } from '../../messages/app';
import { words as threadWords } from '../../messages/thread';
import { App, localeOf } from '../App';
import { useDesk } from '../desk';
import { standInBrowser } from './browser';
import { changes, item, profile, start } from './person';

vi.mock('../../site', () => ({
  SignIn: ({ onSignedIn }: { onSignedIn: (isNew: boolean) => void }) => (
    <>
      <button onClick={() => onSignedIn(false)}>sign in here</button>
      <button onClick={() => onSignedIn(true)}>sign up here</button>
    </>
  ),
}));
vi.mock('../../agenda', () => ({
  AgendaScreen: () => <p>agenda screen</p>,
  AgendaPanel: () => <p>agenda panel</p>,
  EntryCard: () => null,
  EntryDialog: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>close form</button>
  ),
}));
vi.mock('../../memory', () => ({
  MemoryScreen: () => <p>memory screen</p>,
  MemoryPanel: () => <a href="/app/memory">see all</a>,
}));
vi.mock('../../settings', () => ({
  SettingsScreen: () => {
    const { editEntry, signOut } = useDesk();
    return (
      <>
        <button onClick={() => editEntry({ title: 'a' })}>open form</button>
        <button onClick={() => void signOut()}>sign out</button>
      </>
    );
  },
}));
const notifications = vi.hoisted(() => ({
  settle: vi.fn(async (_who: object) => undefined),
  unsubscribe: vi.fn(async () => undefined),
}));
vi.mock('../../push/browser', () => notifications);
vi.mock('../../actions', () => ({ ActionCard: () => null }));
vi.mock('../../push', () => ({ PushCard: () => null }));

const t = appWords.en;
let browser: ReturnType<typeof standInBrowser>;

type TReply = [status: number, body: unknown] | 'offline' | 'quiet';
/** Answers by method and path; changes are quiet unless a test says something. */
function service(given: Partial<Record<string, TReply | ((body: unknown) => TReply)>>) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', (address: string, { method, signal, body }: RequestInit) => {
    const name = `${method} ${address.split('?')[0]}`;
    asked.push(name);
    const found = given[name] ?? 'quiet';
    const reply = typeof found === 'function' ? found(body) : found;
    if (reply === 'offline') return Promise.reject(new TypeError('no network'));
    if (reply === 'quiet')
      return new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    return Promise.resolve(Response.json(reply[1], { status: reply[0] }));
  });
  return asked;
}
const inside: TReply = [200, { signedIn: true, signUp: true }];
const signedIn = (given: Partial<IStart> = {}) => ({
  'GET /api/session': inside,
  'GET /api/me/start': [200, start(given)] as TReply,
});

const desk = () => screen.findByLabelText<HTMLTextAreaElement>(threadWords.en.box.label);
/** Opens the page of somebody who is signed in, and gives back the box to write in. */
function openDesk() {
  render(<App />);
  return desk();
}
const follow = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole('link', { name })));

beforeEach(() => {
  browser = standInBrowser();
  localStorage.clear();
  history.replaceState(null, '', '/app');
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
  // Where the browser is; the person of these tests keeps the same time.
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    timeZone: 'Asia/Seoul',
  } as Intl.ResolvedDateTimeFormatOptions);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('names the current screen and keeps every destination reachable beside the panels', async () => {
  service(signedIn());
  await openDesk();
  expect(screen.getByRole('heading', { level: 1, name: t.talk })).toBeTruthy();
  for (const name of [t.talk, t.agenda, t.memory, t.settings])
    expect(screen.getByRole('link', { name })).toBeTruthy();
  await follow(t.agenda);
  expect(screen.getByRole('heading', { level: 1, name: t.agenda })).toBeTruthy();
  expect(screen.getByRole('link', { name: t.agenda }).getAttribute('aria-current')).toBe('page');
});

describe('the way into the page', () => {
  it('asks to sign in without a session, and opens the desk afterwards', async () => {
    let session: TReply = [200, { signedIn: false, signUp: true }];
    service({ ...signedIn(), 'GET /api/session': () => session });
    render(<App />);
    const signIn = await screen.findByText('sign in here');
    session = inside;
    fireEvent.click(signIn);
    expect(await desk()).toBeTruthy();
  });

  it('leads somebody back to where they were, and somebody new to the conversation', async () => {
    for (const [button, address] of [
      ['sign in here', '/app/settings'],
      ['sign up here', '/app'],
    ] as const) {
      history.replaceState(null, '', '/app/settings');
      let session: TReply = [200, { signedIn: false, signUp: true }];
      service({ ...signedIn(), 'GET /api/session': () => session });
      render(<App />);
      const signIn = await screen.findByText(button);
      session = inside;
      fireEvent.click(signIn);
      await desk();
      expect(location.pathname).toBe(address);
      cleanup();
    }
  });

  it('says that there is no connection and opens by itself when it is back', async () => {
    let session: TReply = 'offline';
    service({ ...signedIn(), 'GET /api/session': () => session });
    render(<App />);
    expect((await screen.findByRole('heading')).textContent).toBe(t.unreachable.title);
    session = inside;
    fireEvent(window, new Event('online'));
    expect(await desk()).toBeTruthy();
  });

  it('opens also when the connection is back the moment the page says that there is none', async () => {
    let session: TReply = 'offline';
    service({ ...signedIn(), 'GET /api/session': () => session });
    render(<App />);
    await new Promise<void>((resolve) => {
      const said = new MutationObserver(() => {
        if (!screen.queryByText(t.unreachable.title)) return;
        said.disconnect();
        session = inside;
        fireEvent(window, new Event('online'));
        resolve();
      });
      said.observe(document.body, { childList: true, subtree: true });
    });
    expect(await desk()).toBeTruthy();
  });

  it('goes back to signing in when the session has ended', async () => {
    service({
      ...signedIn(),
      'GET /api/me/changes': [401, { error: { code: 'signed_out', message: '' } }],
    });
    render(<App />);
    expect(await screen.findByText('sign in here')).toBeTruthy();
  });

  it('leaves nothing of the person behind when they sign out', async () => {
    const asked = service({ ...signedIn(), 'DELETE /api/session': [200, {}] });
    let sessionAtUnsubscribe = '';
    notifications.unsubscribe.mockImplementationOnce(async () => {
      sessionAtUnsubscribe = asked.includes('DELETE /api/session') ? 'gone' : 'still there';
    });
    fireEvent.change(await openDesk(), { target: { value: 'a secret' } });
    await follow(t.settings);
    fireEvent.click(screen.getByText('sign out'));
    expect(await screen.findByText('sign in here')).toBeTruthy();
    expect(asked).toContain('DELETE /api/session');
    expect(notifications.unsubscribe).toHaveBeenCalledTimes(1);
    expect(sessionAtUnsubscribe).toBe('still there');
    // Whoever comes next begins at the conversation and not where this person was.
    expect(location.pathname).toBe('/app');
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret');
  });

  it('speaks the language of the browser, and that of the person once it knows them', async () => {
    expect(localeOf(['ko-KR', 'en'])).toBe('ko');
    expect(localeOf(['fr-FR', 'en-GB'])).toBe('en');
    expect(localeOf(['fr-FR'])).toBe('en');
    expect(localeOf([])).toBe('ko');
    service(signedIn({ profile: { ...profile, locale: 'ko' } }));
    render(<App />);
    expect(await screen.findByRole('link', { name: appWords.ko.settings })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.lang).toBe('ko'));
  });
});

describe('notifications of this browser', () => {
  it('are put in order once for the person who is there', async () => {
    service(signedIn());
    await openDesk();
    expect(notifications.settle).toHaveBeenCalledTimes(1);
    expect(notifications.settle).toHaveBeenCalledWith(
      expect.objectContaining({ person: 'p1', pushKey: 'key' }),
    );
  });

  it('lead to their item without loading the page again', async () => {
    const worker = new EventTarget();
    vi.stubGlobal('navigator', Object.create(navigator, { serviceWorker: { value: worker } }));
    service(signedIn({ items: [item(1), item(2)] }));
    await openDesk();
    await follow(t.settings);
    const port = { postMessage: vi.fn() };
    const message = (data: unknown) =>
      act(async () => {
        const event = new MessageEvent('message', { data });
        Object.defineProperty(event, 'ports', { value: [port] });
        worker.dispatchEvent(event);
      });
    await message({ open: 'https://elsewhere.example/app' });
    await message('anything');
    expect(location.pathname).toBe('/app/settings');
    expect(port.postMessage).not.toHaveBeenCalled();
    await message({ open: '/app?at=1' });
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(location.pathname + location.search).toBe('/app?at=1');
    expect(document.activeElement?.textContent).toContain('words 1');
  });
});

describe('the screens', () => {
  it('goes between them by address, and back, without losing the conversation', async () => {
    service(signedIn({ items: [item(1)] }));
    const box = await openDesk();
    await waitFor(() => expect(document.title).toBe('Conversation · Desk'));
    await follow('see all');
    expect(location.pathname).toBe('/app/memory');
    expect(document.title).toBe('Memory · Desk');
    expect(screen.getByText('memory screen')).toBeTruthy();
    expect(document.activeElement?.tagName).toBe('MAIN');
    await act(async () => {
      history.back();
      await new Promise((resolve) => addEventListener('popstate', resolve, { once: true }));
    });
    expect(screen.queryByText('memory screen')).toBeNull();
    expect(screen.getByLabelText(threadWords.en.box.label)).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  it('has the lists beside the conversation only where there is room', async () => {
    service(signedIn());
    await openDesk();
    expect(screen.getByText('agenda panel')).toBeTruthy();
    act(() => browser.width('narrow'));
    await waitFor(() => expect(screen.queryByText('agenda panel')).toBeNull());
    await follow(t.agenda);
    expect(screen.getByText('agenda screen')).toBeTruthy();
    act(() => browser.width('wide'));
    // The same list does not stand there twice.
    expect(screen.queryByText('agenda panel')).toBeNull();
    expect(screen.getByText('see all')).toBeTruthy();
  });

  it('opens the form for an entry from any screen', async () => {
    service(signedIn());
    await openDesk();
    await follow(t.settings);
    fireEvent.click(screen.getByText('open form'));
    fireEvent.click(screen.getByText('close form'));
    expect(screen.queryByText('close form')).toBeNull();
  });

  it('counts in the title and reads out once what came while another screen was open', async () => {
    const news: TReply[] = [];
    service({
      ...signedIn({ items: [item(1)] }),
      'GET /api/me/changes': () => news.shift() ?? 'quiet',
    });
    await openDesk();
    await follow(t.settings);
    news.push([200, changes({ items: [item(2, { text: 'It is time' })] })]);
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(document.title).toBe('(1) Settings · Desk'));
    const readOut = () =>
      screen.getAllByRole('status').filter(({ textContent }) => textContent === 'It is time');
    await waitFor(() => expect(readOut()).toHaveLength(1));
    await follow('Conversation 1 new');
    expect(document.title).toBe('Conversation · Desk');
    expect(readOut()).toHaveLength(1);
  });
});

describe('somebody who travels', () => {
  const away = () => signedIn({ profile: { ...profile, zone: 'America/New_York' } });

  it('is asked whether the time of the new place should count', async () => {
    const changed = new Promise<unknown>((resolve) => {
      const change = (body: unknown): TReply => {
        resolve(body);
        return [200, {}];
      };
      service({ ...away(), 'PATCH /api/me/profile': change });
    });
    render(<App />);
    fireEvent.click(await screen.findByText(t.zone.change));
    expect(await changed).toBe(JSON.stringify({ zone: 'Asia/Seoul' }));
  });

  it('is not asked again after they said no', async () => {
    service(away());
    render(<App />);
    fireEvent.click(await screen.findByText(t.zone.keep));
    cleanup();
    await openDesk();
    expect(screen.queryByText(t.zone.keep)).toBeNull();
  });
});
