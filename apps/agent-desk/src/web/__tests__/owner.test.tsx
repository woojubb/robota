// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IConversationDetail, ILeftMessage } from '../../shared/contract';
import en from '../messages/en.json';
import { navigate } from '../site/router';
import { Site } from '../site/Site';
import { agentView, browserGaps, fakeApi, refusal } from './fake-api';

const AGENT = '/agents/a1';
const EMAIL = 'mina@example.com';
const AT = '2026-12-03T00:00:00.000Z';
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

function open(path: string, answers: Parameters<typeof fakeApi>[0] = {}) {
  navigate(path, { force: true });
  const api = fakeApi({
    'GET /session': () => ({ user: { email: EMAIL }, signUp: true }),
    [`GET ${AGENT}`]: () => agentView({ unreadMessages: 3 }),
    ...answers,
  });
  render(<Site />);
  return api;
}

beforeEach(() => {
  browserGaps();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the conversations of an agent', () => {
  const summary = { id: 'c1', opening: 'Late?', messages: 4, startedAt: AT, lastAt: AT };
  const detail: IConversationDetail = {
    ...summary,
    turns: [
      {
        text: 'Late?',
        reply: 'Yes.',
        cut: true,
        steps: [{ kind: 'search', query: 'late check-in', titles: ['Check-in and keys'] }],
        at: AT,
      },
      { text: 'Parking?', steps: [], error: 'paused', at: AT },
      {
        text: 'Tell them',
        reply: 'Done.',
        steps: [
          { kind: 'search', query: 'owner', titles: [], all: true },
          { kind: 'message', sent: true },
        ],
        at: AT,
      },
      { text: 'Or not', reply: 'Fine.', steps: [{ kind: 'message', sent: false }], at: AT },
    ],
  };
  const path = `${AGENT}/conversations`;

  it('show what was looked up, what went wrong and whether a message was sent', async () => {
    open('/app/agents/a1/conversations?c=c1', { [`GET ${path}/c1`]: () => detail });
    await screen.findByText('Parking?');
    const turns = [...document.querySelectorAll('.transcript > li')].map((item) =>
      within(item as HTMLElement),
    );
    expect(turns[0]!.getByText(/late check-in/u)).toBeTruthy();
    expect(turns[0]!.getByText('Check-in and keys')).toBeTruthy();
    expect(turns[0]!.getByText(en.conversations.cut)).toBeTruthy();
    expect(turns[1]!.getByText(new RegExp(en.conversations.errors.paused, 'u'))).toBeTruthy();
    expect(turns[2]!.getByText(en.conversations.messageSent)).toBeTruthy();
    expect(turns[2]!.getByText(en.chat.readAll)).toBeTruthy();
    expect(turns[3]!.getByText(en.conversations.messageNotSent)).toBeTruthy();
  });

  it('can be deleted one by one, after a question', async () => {
    const api = open('/app/agents/a1/conversations?c=c1', {
      [`GET ${path}/c1`]: () => detail,
      [`GET ${path}`]: () => ({ conversations: [] }),
      [`DELETE ${path}/c1`]: () => ({}),
    });
    await press(en.conversations.delete);
    expect(screen.getByRole('dialog').textContent).toContain(en.conversations.deleteText);
    expect(api.sent('DELETE', `${path}/c1`)).toHaveLength(0);
    await press(en.conversations.deleteKeep);
    await press(en.conversations.delete);
    api.answers[`GET ${AGENT}`] = () => agentView({ unreadMessages: 2 });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: en.conversations.deleteGo }),
    );
    await screen.findByText(en.conversations.empty);
    expect(api.sent('DELETE', `${path}/c1`)).toHaveLength(1);
    expect(location.search).toBe('');
    // What was left in it is gone as well.
    await waitFor(() => expect(document.querySelector('.badge')?.textContent).toBe('2'));
  });
});

describe('the messages left for the owner', () => {
  const message = (id: string, read = false): ILeftMessage => ({
    id,
    name: `Visitor ${id}`,
    contact: 'dana@example.com',
    note: 'Call me',
    read,
    conversationId: 'c1',
    createdAt: AT,
  });
  const path = `${AGENT}/messages`;

  it('come page by page, and the number beside the tab counts all of them', async () => {
    const api = open('/app/agents/a1/messages', {
      [`GET ${path}`]: () => ({ messages: [message('1'), message('2', true)], next: 'n 1' }),
      [`GET ${path}?before=n%201`]: () => ({ messages: [message('3'), message('4')] }),
      [`PUT ${path}/1/read`]: () => ({}),
    });
    const badge = () => document.querySelector('.badge')?.textContent;
    await screen.findByText('Visitor 1');
    expect(badge()).toBe('3');
    await press(en.messages.markRead);
    await waitFor(() => expect(badge()).toBe('2'));
    await press(en.messages.more);
    await screen.findByText('Visitor 4');
    expect(badge()).toBe('2');
    expect(screen.queryByRole('button', { name: en.messages.more })).toBeNull();
    expect(api.sent('GET', path)).toHaveLength(1);
  });
});

describe('sharing an agent', () => {
  it('says which websites the button works on', async () => {
    open('/app/agents/a1/share');
    expect((await screen.findByText(/<\/body>/u)).textContent).toContain('https://');
    expect(en.landing.faq.site.a).toContain('https://');
  });

  it('says so when the browser does not let it copy', async () => {
    const writeText = vi.fn(() => Promise.reject(new Error('refused')));
    vi.stubGlobal('navigator', { ...navigator, languages: ['en'], clipboard: { writeText } });
    open('/app/agents/a1/share');
    fireEvent.click((await screen.findAllByRole('button', { name: en.share.copy }))[0]!);
    await screen.findByText(en.share.copyRefused);
    expect(getSelection()?.toString()).toContain('/a/abcdefghjk');
    // Browsers have no clipboard at all for pages without a secure address.
    cleanup();
    vi.stubGlobal('navigator', { languages: ['en'] });
    open('/app/agents/a1/share');
    fireEvent.click((await screen.findAllByRole('button', { name: en.share.copy }))[0]!);
    await screen.findByText(en.share.copyRefused);
  });
});

describe('making an agent', () => {
  const none = { 'GET /agents': () => ({ agents: [], messagesToday: 0 }) };
  const purpose = () => screen.findByLabelText<HTMLTextAreaElement>(en.create.purpose);
  const write = (element: Element, value: string) =>
    fireEvent.change(element, { target: { value } });

  it('says when one can make agents again, and keeps what was written', async () => {
    open('/app/new', { ...none, 'POST /agents': () => refusal('agents_daily_limit') });
    write(await screen.findByLabelText(en.create.name), 'Harbor House');
    write(await purpose(), 'Help our guests.');
    await press(en.create.submit);
    const said = await screen.findByText(/all the agents you can make in a day/u);
    expect(said.textContent).toMatch(/from \d+(?::\d+)?\s[AP]M (?:today|tomorrow)\.$/u);
    expect((await purpose()).value).toBe('Help our guests.');
  });

  it('asks before an example takes the place of the owner’s own words', async () => {
    open('/app/new', none);
    const { guests, shop } = en.create;
    await press(guests.label);
    expect((await purpose()).value).toBe(guests.text);
    await press(shop.label);
    expect((await purpose()).value).toBe(shop.text);
    write(await purpose(), 'My own words.');
    await press(guests.label);
    expect((await purpose()).value).toBe('My own words.');
    await press(en.create.replaceKeep);
    expect((await purpose()).value).toBe('My own words.');
    await press(guests.label);
    await press(en.create.replaceGo);
    expect((await purpose()).value).toBe(guests.text);
  });

  it('keeps what was written over a reload, and tells the server which time it is here', async () => {
    const api = open('/app/new', { ...none, 'POST /agents': () => agentView() });
    write(await screen.findByLabelText(en.create.name), 'Harbor House');
    write(await purpose(), 'Help our guests.');
    cleanup();
    render(<Site />);
    expect((await purpose()).value).toBe('Help our guests.');
    await press(en.create.submit);
    await waitFor(() => expect(location.pathname).toBe('/app/agents/a1/knowledge'));
    expect(api.sent('POST', '/agents')).toEqual([
      {
        name: 'Harbor House',
        purpose: 'Help our guests.',
        locale: 'en',
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    ]);
    expect(sessionStorage.getItem('desk-drafts')).toBeNull();
  });
});

describe('a tab with unsaved text', () => {
  const drafts = () => sessionStorage.getItem('desk-drafts');
  const begin = async (answers: Parameters<typeof fakeApi>[0] = {}) => {
    const api = open('/app/agents/a1/knowledge', answers);
    const text = await screen.findByLabelText(en.knowledge.entryText);
    fireEvent.change(text, { target: { value: 'Behind the house.' } });
    await screen.findByRole('button', { name: en.knowledge.discard });
    expect(drafts()).toContain('Behind the house.');
    return api;
  };
  const signInAs = async (email: string) => {
    fireEvent.change(await screen.findByLabelText(en.signIn.email), { target: { value: email } });
    await press(en.signIn.sendCode);
    fireEvent.change(await screen.findByLabelText(en.signIn.code), { target: { value: '123456' } });
  };
  const asSomeone = (email: string) => ({
    'POST /session/code': () => ({ requestId: 'r1' }),
    'POST /session': () => ({ user: { email }, signUp: true }),
    'GET /agents': () => ({ agents: [], messagesToday: 0 }),
  });

  it('is told when the person signs out in another one, and keeps nothing', async () => {
    await begin();
    localStorage.removeItem('desk-mark');
    act(
      () => void dispatchEvent(new StorageEvent('storage', { key: 'desk-mark', newValue: null })),
    );
    await screen.findByText(en.signIn.elsewhere);
    expect(sessionStorage).toHaveLength(0);
    expect(screen.queryByText(en.signIn.ended)).toBeNull();
  });

  it('keeps nothing either when it is opened again after the person signed out', async () => {
    await begin();
    cleanup();
    // Others signed in since, perhaps the same person.
    localStorage.setItem('desk-mark', 'of-a-later-time');
    dispatchEvent(new Event('pageshow'));
    expect(sessionStorage).toHaveLength(0);
  });

  it('makes another one ask before it signs out', async () => {
    const api = open('/app/account', { 'DELETE /session': () => ({}) });
    localStorage.setItem('desk-unsaved another-tab', '1');
    await press(en.account.signOut);
    expect(screen.getByText(en.account.signOutText)).toBeTruthy();
    expect(api.sent('DELETE', '/session')).toEqual([]);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: en.account.signOut }),
    );
    await waitFor(() => expect(location.pathname).toBe('/'));
    expect(localStorage.getItem('desk-unsaved another-tab')).toBeNull();
  });

  it('is no business of another person who signs in there', async () => {
    const api = await begin(asSomeone('dana@example.com'));
    api.answers['POST /agents/a1/knowledge'] = () => refusal('signed_out', 401);
    fireEvent.change(screen.getByLabelText(en.knowledge.entryTitle), { target: { value: 'P' } });
    await press(en.knowledge.add);
    expect(api.sent('POST', '/agents/a1/knowledge')).toEqual([
      { title: 'P', text: 'Behind the house.' },
    ]);
    await screen.findByText(en.signIn.ended);
    await signInAs('dana@example.com');
    // Not at the first person's agent, and not asked about the first person's text.
    await waitFor(() => expect(location.pathname).toBe('/app'));
    await screen.findByText(en.create.first);
    const leaving = new Event('beforeunload', { cancelable: true });
    dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    api.answers['DELETE /session'] = () => ({});
    fireEvent.click(screen.getByRole('link', { name: en.site.account }));
    await press(en.account.signOut);
    expect(screen.queryByText(en.account.signOutText)).toBeNull();
    await waitFor(() => expect(location.pathname).toBe('/'));
    // Signing out leaves nothing behind, whoever wrote it.
    expect(drafts()).toBeNull();
  });
});

describe('what the browser keeps of a person', () => {
  const kept = () => [Object.keys(localStorage), Object.keys(sessionStorage)];
  const language = [['desk-language'], []];
  const signInAndWrite = async () => {
    localStorage.setItem('desk-language', 'en');
    const user = { user: { email: EMAIL }, signUp: true };
    const api = open('/app/agents/a1/knowledge', {
      'GET /session': () => ({ user: null, signUp: true }),
      'POST /session/code': () => ({ requestId: 'r1' }),
      'POST /session': () => user,
      'DELETE /session': () => ({}),
      'DELETE /account': () => ({}),
    });
    fireEvent.change(await screen.findByLabelText(en.signIn.email), { target: { value: EMAIL } });
    await press(en.signIn.sendCode);
    fireEvent.change(await screen.findByLabelText(en.signIn.code), { target: { value: '123456' } });
    const text = await screen.findByLabelText(en.knowledge.entryText);
    fireEvent.change(text, { target: { value: 'Behind the house.' } });
    // What every tab can read, and what stays when they are closed, never names the person.
    expect(JSON.stringify(localStorage)).not.toContain(EMAIL);
    fireEvent.click(screen.getByRole('link', { name: en.site.account }));
    return api;
  };

  it('is nothing but the language once they signed out', async () => {
    await signInAndWrite();
    await press(en.account.signOut);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: en.account.signOut }),
    );
    await waitFor(() => expect(location.pathname).toBe('/'));
    expect(kept()).toEqual(language);
  });

  it('is nothing but the language once the account is deleted', async () => {
    await signInAndWrite();
    await press(en.account.deleteButton);
    const confirm = screen.getByLabelText(en.account.deleteConfirm.replace('{email}', EMAIL));
    fireEvent.change(confirm, { target: { value: EMAIL } });
    await press(en.account.deleteButton);
    await screen.findByText(en.account.deletedTitle);
    expect(kept()).toEqual(language);
  });
});

describe('the account', () => {
  it('ends with a word that everything is deleted', async () => {
    const api = open('/app/account', { 'DELETE /account': () => ({}) });
    await press(en.account.deleteButton);
    const confirm = screen.getByLabelText(en.account.deleteConfirm.replace('{email}', EMAIL));
    fireEvent.change(confirm, { target: { value: EMAIL } });
    await press(en.account.deleteButton);
    await screen.findByText(en.account.deletedTitle);
    expect(api.sent('DELETE', '/account')).toHaveLength(1);
    expect(screen.queryByLabelText(en.signIn.email)).toBeNull();
  });
});

describe('while no new accounts are made', () => {
  const closed = { 'GET /session': () => ({ user: null, signUp: false }) };

  it('says so on the front page and where one signs in, and that existing ones work', async () => {
    open('/en', closed);
    expect(await screen.findAllByText(en.landing.closed)).not.toHaveLength(0);
    expect(screen.queryByText(en.landing.makeNote)).toBeNull();
    cleanup();
    open('/app', closed);
    await screen.findByText(en.signIn.closed);
    expect(screen.getByLabelText(en.signIn.email)).toBeTruthy();
  });

  it('says nothing about it otherwise', async () => {
    open('/app', { 'GET /session': () => ({ user: null, signUp: true }) });
    await screen.findByLabelText(en.signIn.email);
    expect(screen.queryByText(en.signIn.closed)).toBeNull();
  });
});

describe('an address that cannot be read', () => {
  it('is shown as one that leads nowhere', async () => {
    open('/app/agents/%E0%A4%A/share');
    await screen.findByText(en.site.missingTitle);
  });
});
