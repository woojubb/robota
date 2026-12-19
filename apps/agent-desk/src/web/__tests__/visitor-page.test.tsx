// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IPublicAgent } from '../../shared/contract';
import en from '../messages/en.json';
import ko from '../messages/ko.json';
import { readSlug, VisitorPage } from '../visitor/VisitorPage';
import { browserGaps, fakeApi, held, refusal } from './fake-api';

const SLUG = 'abcdefghjk';
const agent: IPublicAgent = {
  slug: SLUG,
  name: 'Harbor House',
  greeting: 'Hello.\nAsk me anything.',
  starters: ['Is breakfast included?'],
  locale: 'en',
  accent: 'ocean',
};

const told: string[] = [];
function open(embedded = true, path = `/a/${SLUG}`) {
  location.hash = embedded ? '#full' : '';
  return render(<VisitorPage slug={readSlug(path)} embedded={embedded} messages={{ en, ko }} />);
}
const closeButton = () => screen.queryByRole('button', { name: en.common.close });
const ask = async () =>
  fireEvent.click(await screen.findByRole('button', { name: agent.starters[0] }));

describe('the visitor’s page', () => {
  beforeEach(() => {
    browserGaps();
    sessionStorage.clear();
    localStorage.clear();
    told.length = 0;
    const host = {
      postMessage: ({ robotaDesk }: { robotaDesk: string }) => {
        // Only a page that can be closed may let the website take its own button away.
        if (robotaDesk === 'ready') expect(closeButton()).toBeTruthy();
        told.push(robotaDesk);
      },
    };
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ['while the agent loads', () => held<Response>().promise, en.common.loading],
    ['when the agent is not there', () => refusal('not_found', 404), en.visitor.missingTitle],
    ['when it fails to load', () => refusal('unavailable', 503), en.visitor.failedTitle],
    ['when the agent is there', () => agent, agent.name],
  ])('can be closed on somebody’s website %s', async (_, answer, shown) => {
    fakeApi({ [`GET /public/${SLUG}`]: answer });
    open();
    await screen.findByText(shown);
    expect(told).toContain('ready');
    fireEvent.click(closeButton()!);
    expect(told.at(-1)).toBe('close');
  });

  it('gives the website its button back when the page goes away', () => {
    fakeApi({});
    open().unmount();
    expect(told.at(-1)).toBe('gone');
  });

  it('brings no button of its own where the website’s stays in sight', async () => {
    fakeApi({ [`GET /public/${SLUG}`]: () => refusal('not_found', 404) });
    open(false);
    await screen.findByText(en.visitor.missingTitle);
    expect(closeButton()).toBeNull();
  });

  it('shows the closed page when the agent is unpublished in the middle of a conversation', async () => {
    const { answers } = fakeApi({ [`GET /public/${SLUG}`]: () => agent });
    open();
    await screen.findByText(agent.name);
    answers[`GET /public/${SLUG}`] = () => refusal('not_found', 404);
    await ask();
    await screen.findByText(en.visitor.missingTitle);
    expect(screen.queryByText(en.errors.not_found)).toBeNull();
    // Inside a frame the front page of the service could not be shown.
    expect(screen.getByRole('link', { name: en.visitor.missingLink }).getAttribute('target')).toBe(
      '_blank',
    );
  });

  it('keeps an agent that only lost the conversation, and says so', async () => {
    fakeApi({ [`GET /public/${SLUG}`]: () => agent });
    open();
    await ask();
    await screen.findByText(en.chat.gone);
    expect(screen.getByText(agent.name)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: en.common.startOver })).not.toHaveLength(0);
  });

  it('shows an address that cannot be read as one that leads nowhere', async () => {
    expect(readSlug('/a/abcdefghjk')).toBe('abcdefghjk');
    const { seen } = fakeApi({});
    open(false, '/a/%E0%A4%A');
    await screen.findByText(en.visitor.missingTitle);
    expect(seen).toEqual([]);
  });

  it('keeps the lines of the greeting', async () => {
    fakeApi({ [`GET /public/${SLUG}`]: () => agent });
    const { container } = open();
    await screen.findByText(agent.name);
    expect(container.querySelector('.reply')?.innerHTML).toBe('<p>Hello.<br>Ask me anything.</p>');
  });

  it('asks before a report that was written goes away', async () => {
    fakeApi({ [`GET /public/${SLUG}`]: () => agent });
    open(false);
    const report = await screen.findByRole('button', { name: en.visitor.report });
    const cancel = () => screen.queryByRole('button', { name: en.common.cancel });
    fireEvent.click(report);
    fireEvent.click(cancel()!);
    expect(screen.queryByText(en.visitor.reportTitle)).toBeNull();

    fireEvent.click(report);
    const detail = screen.getByLabelText(en.visitor.reportDetail);
    fireEvent.change(detail, { target: { value: 'It asked for my card.' } });
    fireEvent.click(cancel()!);
    fireEvent.click(await screen.findByRole('button', { name: en.visitor.reportStay }));
    expect((detail as HTMLTextAreaElement).value).toBe('It asked for my card.');
    fireEvent.click(cancel()!);
    fireEvent.click(await screen.findByRole('button', { name: en.visitor.reportLeave }));
    await waitFor(() => expect(screen.queryByText(en.visitor.reportTitle)).toBeNull());
  });
});
