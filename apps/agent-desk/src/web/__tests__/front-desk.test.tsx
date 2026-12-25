// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IPublicAgent } from '../../shared/contract';
import en from '../messages/en.json';
import { Landing } from '../site/Landing';
import { createWords, WordsContext } from '../words';
import { fakeApi, held, refusal } from './fake-api';

const agent: IPublicAgent = {
  slug: 'guide',
  name: 'Guide',
  greeting: 'Ask me about the desk.',
  starters: [],
  locale: 'en',
  accent: 'ocean',
};

/** The front page with a guide agent named in it, whose answer comes when the test says so. */
function open() {
  const meta = document.head.appendChild(document.createElement('meta'));
  meta.name = 'desk-guide';
  meta.content = 'en:guide';
  const guide = held<Response>();
  fakeApi({ 'GET /public/guide': () => guide.promise });
  const { container } = render(
    <WordsContext value={createWords('en', en)}>
      <Landing />
    </WordsContext>,
  );
  const front = () => container.querySelector('.front')!;
  return { front, answer: guide.settle };
}

describe('the desk on the front page', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.head.replaceChildren();
  });

  it('waits for the agent in the place of the example, and gives way to it', async () => {
    const { front, answer } = open();
    expect(front().classList).toContain('expecting');
    expect(screen.getByText(en.landing.waiting)).toBeTruthy();
    answer(Response.json(agent));
    await screen.findByText(agent.greeting);
    expect(screen.queryByText(en.landing.waiting)).toBeNull();
    expect(screen.queryByText(en.landing.still)).toBeNull();
    expect(screen.getByText(en.landing.live)).toBeTruthy();
    expect(screen.getByText(en.landing.notice)).toBeTruthy();
  });

  it('shows the example as soon as it is known that no agent comes', async () => {
    const { front, answer } = open();
    answer(refusal('not_found', 404));
    await waitFor(() => expect(front().classList).not.toContain('expecting'));
    expect(front().textContent).toContain(en.landing.example.answer2);
    expect(front().textContent).toContain(en.landing.still);
  });
});
