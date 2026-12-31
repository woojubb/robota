// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IProfile } from '../../../shared/contract';
import { CallError } from '../../app/client';
import type { IDesk, IDeskActions } from '../../app/desk';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { NOW, sampleDesk } from '../../dev/sample-desk';
import { words } from '../../messages/settings';
import { SettingsScreen } from '..';

const { profile } = sampleDesk('en').desk;
const toggle = (name: string) => screen.getByRole('switch', { name });
const isOn = (name: string) => toggle(name).getAttribute('aria-checked') === 'true';
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Said beside the setting once the server has the last change of it. */
const saved = () => screen.findByText('Saved');

function open(
  change: Partial<IDesk & IDeskActions> = {},
  answer: () => { profile: IProfile } | Promise<{ profile: IProfile }> = () => ({ profile }),
) {
  return renderOnDesk(<SettingsScreen />, change, { 'PATCH /profile': answer });
}

beforeAll(dialogGaps);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    timeZone: 'Asia/Seoul',
  } as Intl.ResolvedDateTimeFormatOptions);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(['en', 'ko'] as const)('links to keyboard destinations in %s without changing any setting', (locale) => {
  const { calls } = open({ profile: { ...profile, locale } });
  const { jump, first, browser, mine } = words[locale];
  for (const [name, title] of [
    [jump.general, first.title],
    [jump.connections, browser.title],
    [jump.account, mine.title],
  ] as const) {
    const link = screen.getByRole<HTMLAnchorElement>('link', { name });
    const target = screen.getByRole('heading', { name: title });
    expect(document.getElementById(link.hash.slice(1))).toBe(target);
    target.focus();
    expect(document.activeElement).toBe(target);
  }
  expect(calls).toEqual([]);
});

describe('the browser server', () => {
  const t = words.en.browser;

  it('disables test rendering when the server does not offer it', () => {
    open();
    expect(screen.getByText(t.restricted)).toBeTruthy();
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: t.server }).disabled).toBe(true);
    expect(screen.getByRole<HTMLOptionElement>('option', { name: t.test }).disabled).toBe(true);
  });

  it.each(['en', 'ko'] as const)('names the recipient in %s and saves only the explicit choice', async (locale) => {
    const allowed = { ...profile, locale, testBrowserAllowed: true };
    const selected = { ...allowed, browserHost: 'test' as const };
    const { calls, update } = open({ profile: allowed }, () => ({ profile: selected }));
    const labels = words[locale].browser;
    expect(screen.getByText(labels.notice)).toBeTruthy();
    const selector = screen.getByRole<HTMLSelectElement>('combobox', { name: labels.server });
    expect(selector.value).toBe('managed');
    choose(labels.server, 'test');
    expect(await screen.findByText(words[locale].saved)).toBeTruthy();
    expect(calls).toEqual([{ route: 'PATCH /profile', body: { browserHost: 'test' } }]);
    update({ profile: selected });
    expect(selector.value).toBe('test');
  });

  it('lets a person leave a revoked test host and detects an old server ignoring a change', async () => {
    const selected = { ...profile, browserHost: 'test' as const };
    const { calls } = open({ profile: selected }, () => ({ profile: selected }));
    expect(screen.getByText(t.paused)).toBeTruthy();
    const selector = screen.getByRole<HTMLSelectElement>('combobox', { name: t.server });
    expect(selector.disabled).toBe(false);
    choose(t.server, 'managed');
    await waitFor(() => expect(selector.value).toBe('test'));
    expect(calls).toEqual([{ route: 'PATCH /profile', body: { browserHost: 'managed' } }]);
    expect(screen.queryByText('Saved')).toBeNull();
  });
});

describe('a setting', () => {
  it('is saved the moment it is changed, and shown as saved', async () => {
    const refresh = vi.fn();
    const { calls } = open({ refresh });
    fireEvent.click(toggle('Morning briefing'));
    expect(isOn('Morning briefing')).toBe(false);
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(calls).toEqual([
      { route: 'PATCH /profile', body: { briefing: { on: false, at: '08:00' } } },
    ]);
    expect(refresh).toHaveBeenCalled();
  });

  it('goes back and says so when it was not kept', async () => {
    open({}, () => {
      throw new CallError('offline');
    });
    fireEvent.click(toggle('Quiet hours'));
    expect(isOn('Quiet hours')).toBe(false);
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /^Not saved, so it is as it was\. The connection broke\./u,
    );
    expect(isOn('Quiet hours')).toBe(true);
  });

  it('ends as it was chosen last, however the answers come', async () => {
    const happened: string[] = [];
    const { calls } = open({}, async () => {
      happened.push('asked');
      // Whatever else is sent without waiting for this answer is asked before it.
      await new Promise((resolve) => setImmediate(resolve));
      happened.push('answered');
      return { profile };
    });
    fireEvent.click(toggle('Quiet hours'));
    fireEvent.click(toggle('Quiet hours'));
    expect(await saved()).toBeTruthy();
    expect(happened).toEqual(['asked', 'answered', 'asked', 'answered']);
    expect(isOn('Quiet hours')).toBe(true);
    expect(calls.map(({ body }) => (body as { quiet: { on: boolean } }).quiet.on)).toEqual([
      false,
      true,
    ]);
  });

  it('follows what was changed on another device', () => {
    const { update } = open();
    update({ profile: { ...profile, speech: 'casual', mailReminders: false } });
    expect(screen.getByLabelText<HTMLInputElement>('Casual').checked).toBe(true);
    expect(isOn('Get missed notifications by mail')).toBe(false);
  });
});

describe('the settings', () => {
  it('say that a time one set still rings in quiet hours, and change those hours', async () => {
    const { calls } = open();
    expect(
      screen.getByText('From 11:00 PM to 8:00 AM. What you set a time for still rings.'),
    ).toBeTruthy();
    choose('From', '22:30');
    await saved();
    expect(calls[0]?.body).toEqual({ quiet: { on: true, from: '22:30', to: '08:00' } });
  });

  it('keep a time that is not on the half hour among the choices', () => {
    open({ profile: { ...profile, briefing: { on: true, at: '07:10' } } });
    expect(screen.getByLabelText<HTMLSelectElement>('Time of the briefing').value).toBe('07:10');
  });

  it('show in a sentence how the assistant will talk', () => {
    open();
    expect(screen.getByText('“I will let you know tomorrow at 9.”')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Casual'));
    expect(screen.getByText('“Got it, tomorrow at 9.”')).toBeTruthy();
  });

  it('take a new name, or none', async () => {
    const { calls } = open();
    const field = screen.getByLabelText('Call me');
    fireEvent.change(field, { target: { value: ' Mina ' } });
    press('Save');
    await saved();
    expect(calls[0]?.body).toEqual({ callMe: 'Mina' });
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    await saved();
    expect(calls[1]?.body).toEqual({ callMe: '' });
  });

  it('offer the zone of this computer when it is another, and take it on one press', async () => {
    const { calls, update } = open();
    expect(screen.queryByText(/^This computer is on/u)).toBeNull();
    update({ profile: { ...profile, zone: 'America/New_York' } });
    expect(screen.getByText(/^This computer is on Seoul time/u)).toBeTruthy();
    press('Change to Seoul time');
    await saved();
    expect(calls[0]?.body).toEqual({ zone: 'Asia/Seoul' });
  });

  it('name each language in itself', async () => {
    const { calls } = open();
    const korean = new Intl.DisplayNames(['ko'], { type: 'language' }).of('ko') ?? '';
    fireEvent.click(screen.getByLabelText(korean));
    await saved();
    expect(calls[0]?.body).toEqual({ locale: 'ko' });
  });
});

describe("the person's own data", () => {
  it('is downloaded as one file named after the day', async () => {
    const named = new Promise<string>((resolve) => {
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(
        this: HTMLAnchorElement,
      ) {
        resolve(this.download);
      });
    });
    const file = vi.fn((_blob: Blob) => 'blob:1');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: file, revokeObjectURL: vi.fn() }));
    renderOnDesk(<SettingsScreen />, {}, { 'GET /export': () => ({ profile: { zone: 'UTC' } }) });
    press('Download');
    expect(await named).toBe('desk-2026-12-19.json');
    expect(file.mock.calls.map(([blob]) => blob.type)).toEqual(['application/json']);
  });

  it('goes for good only after the address was typed', async () => {
    const left = new Promise<string>((resolve) => {
      open({ leave: async (confirm) => resolve(confirm) });
    });
    press('Delete the account and everything in it');
    const confirm = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Delete everything and leave',
    });
    const field = screen.getByLabelText('To delete it, type jiwoo@example.com.');
    fireEvent.change(field, { target: { value: 'jiwoo' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'Jiwoo@example.com ' } });
    fireEvent.click(confirm);
    expect(await left).toBe('jiwoo@example.com');
  });

  it('is left alone by signing out', async () => {
    const signOut = vi.fn(() => Promise.resolve());
    const { calls } = open({ signOut });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Sign out' });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });
});
