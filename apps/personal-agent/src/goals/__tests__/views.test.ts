/**
 * What the page is shown of a goal, a feed item and a case: the fields the person works with, and none
 * of what the agent keeps to run them (who owns a turn, which answer a goal is about to act on, the
 * connector or case a goal serves, the card a question was shown on).
 */
import { describe, expect, it } from 'vitest';

import { toCaseView } from '../../cases/routes.js';
import { toFeedItemView, toGoalView } from '../routes.js';

import type { ICase } from '../../cases/types.js';
import type { IFeedItem, IGoal } from '../types.js';

describe('the views the page is shown', () => {
  it('show a goal without the bookkeeping of the turns it gives on a case, a connector or a launch', () => {
    const goal: IGoal = {
      id: 'goal-1',
      title: 'Watch the weather',
      instructions: 'Look at the forecast.',
      everyMinutes: 60,
      readOnly: true,
      connectorId: 'connector-1',
      caseId: 'case-1',
      launch: { id: 'launch-1' },
      pendingCaseAnswer: { feedItemId: 'feed-1', ownerId: 'owner-1' },
      activeCaseRun: { runId: 'run-1', ownerId: 'owner-1', answerId: 'feed-1' },
      lastCaseAnswerId: 'feed-0',
      status: 'active',
      nextRunAt: '2026-01-01T00:00:00.000Z',
      lastRunAt: '2025-12-31T00:00:00.000Z',
      createdAt: '2025-12-01T00:00:00.000Z',
      updatedAt: '2025-12-31T00:00:00.000Z',
    };
    expect(Object.keys(toGoalView(goal)).sort()).toEqual([
      'createdAt',
      'everyMinutes',
      'id',
      'instructions',
      'lastRunAt',
      'nextRunAt',
      'readOnly',
      'status',
      'title',
    ]);
  });

  it('show a feed item without the run it came from and whether it was set aside, and with its launch when told', () => {
    const item: IFeedItem = {
      id: 'feed-1',
      at: '2026-01-01T00:00:00.000Z',
      kind: 'approval',
      title: 'Open a page',
      body: 'The agent wants to open a page.',
      goalId: 'goal-1',
      runId: 'run-1',
      approval: { tool: 'BrowserOpen', detail: 'https://example.com', state: 'pending' },
      dismissed: false,
    };
    expect(Object.keys(toFeedItemView(item)).sort()).toEqual([
      'approval',
      'at',
      'body',
      'goalId',
      'id',
      'kind',
      'title',
    ]);
    expect(toFeedItemView(item, 'launch-1')).toMatchObject({ launchId: 'launch-1' });
  });

  it('show a case without the card its last answer was given on and the urgency its question was asked with', () => {
    const found: ICase = {
      id: 'case-1',
      title: 'A mail',
      origin: { connectorId: 'connector-1', source: 'mail:1' },
      state: 'open',
      notes: [{ at: '2026-01-01T00:00:00.000Z', text: 'It is about a trip.' }],
      question: {
        text: 'Is this you?',
        options: ['Yes'],
        allowsReply: true,
        askedAt: '2026-01-01T00:00:00.000Z',
        feedItemId: 'feed-1',
        urgency: 'now',
      },
      lastAnsweredFeedItemId: 'feed-0',
      history: [{ at: '2026-01-01T00:00:00.000Z', kind: 'asked', text: 'Is this you?' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const view = toCaseView(found);
    expect(Object.keys(view).sort()).toEqual([
      'createdAt',
      'history',
      'id',
      'notes',
      'origin',
      'question',
      'state',
      'title',
      'updatedAt',
    ]);
    expect(Object.keys(view.question ?? {}).sort()).toEqual([
      'allowsReply',
      'askedAt',
      'feedItemId',
      'options',
      'text',
    ]);
  });
});
