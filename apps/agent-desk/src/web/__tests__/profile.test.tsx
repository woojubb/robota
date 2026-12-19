// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAgentView } from '../../shared/contract';
import en from '../messages/en.json';
import ko from '../messages/ko.json';
import { navigate } from '../site/router';
import { Site } from '../site/Site';
import { agentView, browserGaps, fakeApi, held, refusal } from './fake-api';

const AGENT = '/agents/a1';
const signedIn = () => ({ user: { email: 'mina@example.com' }, signUp: true });
const field = (label: string) => screen.findByLabelText<HTMLInputElement>(label);
const write = async (label: string, value: string) =>
  fireEvent.change(await field(label), { target: { value } });
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const follow = (name: string) => fireEvent.click(screen.getByRole('link', { name }));

async function open(saved: () => unknown = () => agentView()) {
  navigate('/app/agents/a1/profile', { force: true });
  const api = fakeApi({
    'GET /session': signedIn,
    [`GET ${AGENT}`]: () => agentView(),
    [`PATCH ${AGENT}`]: saved,
  });
  render(<Site />);
  await field(en.profile.name);
  return api;
}

describe('the profile of an agent', () => {
  beforeEach(() => {
    browserGaps();
    sessionStorage.clear();
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sends only what was changed, so nothing another tab saved is undone', async () => {
    const elsewhere = { name: 'Harbor Inn', greeting: 'Changed elsewhere.' };
    const api = await open(() => agentView(elsewhere));
    await write(en.profile.name, 'Harbor Inn ');
    await press(en.profile.save);
    await screen.findByText(en.profile.saved);
    expect(api.sent('PATCH', AGENT)).toEqual([{ name: 'Harbor Inn' }]);
    // What was not touched here shows what is saved now.
    expect((await field(en.profile.greeting)).value).toBe('Changed elsewhere.');
  });

  it('keeps what is typed while a save is under way', async () => {
    const answer = held<IAgentView>();
    const api = await open(() => answer.promise);
    await write(en.profile.name, 'Harbor Inn');
    await press(en.profile.save);
    await write(en.profile.purpose, 'Help everyone.');
    await write(en.profile.name, 'Harbor Inn by the sea');
    await act(async () => answer.settle(agentView({ name: 'Harbor Inn' })));
    expect((await field(en.profile.name)).value).toBe('Harbor Inn by the sea');
    expect((await field(en.profile.purpose)).value).toBe('Help everyone.');
    await press(en.profile.save);
    await waitFor(() =>
      expect(api.sent('PATCH', AGENT).at(-1)).toEqual({
        name: 'Harbor Inn by the sea',
        purpose: 'Help everyone.',
      }),
    );
  });

  it('keeps a field that goes back to its old words while a save is under way', async () => {
    const answer = held<IAgentView>();
    await open(() => answer.promise);
    await write(en.profile.name, 'Harbor Inn');
    await press(en.profile.save);
    await write(en.profile.name, 'Harbor House');
    await act(async () => answer.settle(agentView({ name: 'Harbor Inn' })));
    expect((await field(en.profile.name)).value).toBe('Harbor House');
    expect(screen.getByText(en.profile.unsaved)).toBeTruthy();
  });

  it('is not changed by an empty question or a space at the end', async () => {
    await open();
    await press(en.profile.addStarter);
    expect(screen.getByLabelText(en.profile.starter.replace('{number}', '2'))).toBeTruthy();
    await write(en.profile.name, 'Harbor House ');
    expect((await field(en.profile.name)).value).toBe('Harbor House ');
    expect(screen.queryByText(en.profile.unsaved)).toBeNull();
    expect(
      screen.queryByRole('link', { name: `${en.agent.profile} ${en.agent.unsaved}` }),
    ).toBeNull();
    expect(sessionStorage.getItem('desk-drafts')).toBeNull();
  });

  it('changes the language of the site without leaving, and still asks before it is left', async () => {
    await open();
    await write(en.profile.name, 'Harbor Inn');
    fireEvent.click(screen.getByRole('link', { name: ko.common.thisLanguage }));
    expect((await field(ko.profile.name)).value).toBe('Harbor Inn');
    expect(screen.queryByText(ko.profile.leaveTitle)).toBeNull();
    follow(ko.agent.share);
    await screen.findByText(ko.profile.leaveTitle);
    expect(location.pathname).toBe('/app/agents/a1/profile');
    fireEvent.click(screen.getByRole('link', { name: en.common.thisLanguage }));
  });

  it('has the changes again when one comes back, until they are discarded', async () => {
    await open();
    await write(en.profile.name, 'Harbor Inn');
    follow(en.agent.share);
    await press(en.profile.leave);
    await screen.findByText(en.share.publish);
    follow(`${en.agent.profile} ${en.agent.unsaved}`);
    expect((await field(en.profile.name)).value).toBe('Harbor Inn');
    await press(en.profile.discard);
    expect((await field(en.profile.name)).value).toBe('Harbor House');
    expect(sessionStorage.getItem('desk-drafts')).toBeNull();
  });

  it('brings the person back to their text after the session ended', async () => {
    const api = await open(() => refusal('signed_out', 401));
    expect(screen.queryByText(en.signIn.ended)).toBeNull();
    await write(en.profile.name, 'Harbor Inn');
    await press(en.profile.save);
    await screen.findByText(en.signIn.ended);
    expect(location.pathname).toBe('/app/agents/a1/profile');
    api.answers['POST /session/code'] = () => ({ requestId: 'r1' });
    api.answers['POST /session'] = signedIn;
    await write(en.signIn.email, 'mina@example.com');
    await press(en.signIn.sendCode);
    fireEvent.change(await field(en.signIn.code), { target: { value: '123456' } });
    expect((await field(en.profile.name)).value).toBe('Harbor Inn');
  });

  it('lets the owner say which time it is where they are', async () => {
    const api = await open(() => agentView({ timeZone: 'America/New_York' }));
    const zone = await screen.findByLabelText<HTMLSelectElement>(en.profile.timeZone);
    expect(zone.value).toBe('Asia/Seoul');
    fireEvent.change(zone, { target: { value: 'America/New_York' } });
    await press(en.profile.save);
    await screen.findByText(en.profile.saved);
    expect(api.sent('PATCH', AGENT)).toEqual([{ timeZone: 'America/New_York' }]);
  });

  it('says that a name is taken by the service itself', async () => {
    await open(() => refusal('name_reserved', 422));
    await write(en.profile.name, 'Robota Front Desk');
    await press(en.profile.save);
    await screen.findByText(en.errors.name_reserved);
  });
});
