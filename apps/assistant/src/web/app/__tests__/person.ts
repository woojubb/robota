/** A person as the server gives them, and a server that answers what a test tells it to. */
import { vi } from 'vitest';

import type { IChanges, IItem, IProfile, IStart } from '../../../shared/contract';
import type { TCall } from '../client';

export const profile: IProfile = {
  email: 'jiwoo@example.com',
  locale: 'en',
  zone: 'Asia/Seoul',
  speech: 'polite',
  briefing: { on: false, at: '08:00' },
  quiet: { on: true, from: '23:00', to: '08:00' },
  mailReminders: true,
  browserHost: 'managed',
  testBrowserAllowed: false,
  devices: 0,
};

export function item(pos: number, given: Partial<IItem> = {}): IItem {
  return {
    pos,
    id: `i${pos}`,
    who: 'assistant',
    cause: 'answer',
    text: `words ${pos}`,
    at: new Date(Date.UTC(2026, 11, 19, 0, pos)).toISOString(),
    ...given,
  };
}

export function start(given: Partial<IStart> = {}): IStart {
  return {
    rev: 10,
    items: [],
    lists: { agenda: 1, memory: 1, profile: 1 },
    person: 'p1',
    profile,
    entries: [],
    memories: [],
    pushKey: 'key',
    messagesLeft: 100,
    more: false,
    ...given,
  };
}

export function changes(given: Partial<IChanges> = {}): IChanges {
  return {
    rev: 11,
    messagesLeft: 100,
    items: [],
    lists: { agenda: 1, memory: 1, profile: 1 },
    ...given,
  };
}

type TAnswer = (input: {
  params?: readonly string[];
  query?: Record<string, string>;
  body?: never;
  signal?: AbortSignal;
}) => unknown;

/** Routes without an answer of their own never come back, like a long request does. */
export function server(answers: Partial<Record<string, TAnswer>>) {
  const call = vi.fn((route: string, input: Parameters<TAnswer>[0] = {}) => {
    const answer = answers[route];
    if (answer) return Promise.resolve().then(() => answer(input));
    return new Promise((_resolve, reject) => {
      input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  return {
    call: call as unknown as TCall,
    of: (route: string) => call.mock.calls.filter(([name]) => name === route),
  };
}
