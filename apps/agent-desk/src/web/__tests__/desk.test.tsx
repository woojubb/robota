// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, type IAgentList, type IAgentSummary } from '../../shared/contract';
import en from '../messages/en.json';
import { Desk } from '../site/app/Desk';
import { createWords, WordsContext } from '../words';

const agent = (part: Partial<IAgentSummary>): IAgentSummary => ({
  id: 'a1',
  slug: 'abcdefghjk',
  name: 'Harbor House',
  accent: 'ocean',
  published: true,
  suspended: false,
  messagesToday: 0,
  unreadMessages: 0,
  knowledgeEntries: 1,
  updatedAt: '2026-12-19T00:00:00.000Z',
  ...part,
});

async function open(list: IAgentList) {
  vi.stubGlobal('fetch', async () => Response.json(list));
  render(
    <WordsContext value={createWords('en', en)}>
      <Desk />
    </WordsContext>,
  );
  return (await screen.findByText(en.desk.total)).closest('[role=row]')!;
}
const agents = [
  agent({ messagesToday: 37 }),
  agent({ id: 'a2', name: 'Kiln Street', messagesToday: 4 }),
];
const reached = () =>
  screen.queryByText(
    new RegExp(`have given all ${LIMITS.ownerMessagesPerDay} answers for today`, 'u'),
  );

describe('Desk', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps each agent’s editor separate from its inbox when messages arrive', async () => {
    await open({ agents: [agent({ unreadMessages: 2 })], messagesToday: 0 });
    expect(screen.getByRole('link', { name: 'Harbor House' }).getAttribute('href')).toBe(
      '/app/agents/a1/knowledge',
    );
    const messages = screen.getByRole('link', { name: /Harbor House.*New messages.*2/u });
    expect(messages.getAttribute('href')).toBe('/app/agents/a1/messages');
  });

  it('shows what all agents answered today beside each one', async () => {
    const total = await open({ agents, messagesToday: 41 });
    expect(total.textContent).toContain(`41 of up to ${LIMITS.ownerMessagesPerDay}`);
    expect(screen.getByText(`37 of up to ${LIMITS.agentMessagesPerDay}`)).toBeTruthy();
    // The day can end before that many.
    expect(screen.getByText(en.desk.sooner)).toBeTruthy();
    expect(screen.queryByText(en.desk.totalDeleted)).toBeNull();
    expect(reached()).toBeNull();
  });

  it('tells owners that the service moved', async () => {
    await open({ agents, messagesToday: 41 });
    expect(screen.getByText(en.site.moved)).toBeTruthy();
  });

  it('explains a total above the rows, and why visitors are refused once it is used up', async () => {
    const total = await open({ agents, messagesToday: LIMITS.ownerMessagesPerDay });
    expect(total.textContent).toContain(en.desk.totalDeleted);
    expect(reached()).toBeTruthy();
  });
});
