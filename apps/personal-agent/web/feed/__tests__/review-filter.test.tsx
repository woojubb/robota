// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { FeedView } from '../Feed.js';

import type { IPersonalApi } from '../../shell/client.js';

afterEach(cleanup);

it('focuses outstanding decisions without losing a draft or answering on the user’s behalf', async () => {
  const meta = { at: '2026-10-22T16:15:00Z', body: 'A note' };
  const ask = { text: 'What time?', allowsReply: true, options: [], caseId: 'example' };
  const act = vi.fn();
  const api = {
    feed: async () => [
      { ...meta, id: '1', title: 'Trip', kind: 'question', question: { ...ask, state: 'open' } },
      {
        ...meta,
        id: '2',
        title: 'Closed',
        kind: 'question',
        question: { ...ask, state: 'withdrawn' },
      },
      {
        ...meta,
        id: '3',
        title: 'Draft',
        kind: 'approval',
        approval: { state: 'pending', detail: 'Review' },
      },
      { ...meta, id: '4', title: 'Daily notes', kind: 'report' },
      {
        ...meta,
        id: '5',
        title: 'Expired request',
        kind: 'approval',
        approval: { state: 'expired', detail: 'Read' },
      },
    ],
    answerFeed: act,
    answerQuestion: act,
  } as unknown as IPersonalApi;
  render(<FeedView api={api} onOpenGoal={act} />);
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'At noon' } });
  fireEvent.click(screen.getByRole('button', { name: /Needs you.*2/ }));
  expect(screen.getByText('Draft')).toBeTruthy();
  expect(screen.queryByText('Daily notes')).toBeNull();
  expect(screen.queryByText('Expired request')).toBeNull();
  expect(screen.queryByText('Closed')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /All activity/ }));
  expect(screen.getByText('Daily notes')).toBeTruthy();
  expect(screen.getByDisplayValue('At noon')).toBe(input);
  expect(act).not.toHaveBeenCalled();
});
