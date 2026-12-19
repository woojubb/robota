import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createStateFiles } from '../../base/host/node/state-files.js';
import { createCaseAnswerOutbox } from '../answering.js';

import type { IStateFiles } from '../../base/host/host.js';
import type { GoalBook } from '../../goals/book.js';
import type { ICaseAnswerEvent } from '../book.js';
import type { ICaseStore } from '../types.js';

const CASE = 'case-a1';
const ANSWER = 'feed-b2';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'case-answer-outbox-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The same folder, with the flushes and removals asked of it written down in order. */
function watched(files: IStateFiles, label: string, log: string[]): IStateFiles {
  return new Proxy(files, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (property === 'folder')
        return (name: string, options?: { lazy?: boolean }) =>
          watched(target.folder(name, options), `${label}/${name}`, log);
      if (property === 'flush' || property === 'remove')
        return (name?: string) => {
          log.push(`${label}: ${String(property)} ${name ?? ''}`.trim());
          return (value as (name?: string) => void).call(target, name);
        };
      return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
    },
  });
}

const event = {
  before: { id: CASE, history: [] },
  item: { id: ANSWER },
  after: { id: CASE },
  answer: { choice: 'yes' },
} as unknown as ICaseAnswerEvent;

function outbox(files: IStateFiles, ownerId = 'a.live') {
  return createCaseAnswerOutbox({
    root: files,
    cases: {} as ICaseStore,
    goals: {} as GoalBook,
    ownerId,
    withCaseLock: (work) => work(),
    deliver: async () => undefined,
  });
}

function writeState(names: readonly string[]): void {
  for (const name of names) {
    mkdirSync(join(root, name.split('/')[0]!), { recursive: true });
    writeFileSync(join(root, name), '{}\n');
  }
}

describe('the record of an accepted case answer', () => {
  it('writes the case, the feed and the goals to the disk again before it forgets the record', async () => {
    writeState(['cases/cases.json', 'goals/feed.json', 'goals/goals.json']);
    const log: string[] = [];
    const answers = outbox(watched(createStateFiles(root, { tighten: false }), '', log));
    await answers.prepare(event);
    expect(answers.has(ANSWER, CASE)).toBe(true);
    log.length = 0;
    answers.complete(CASE, ANSWER);
    expect(log).toEqual([
      '/cases: flush cases.json',
      '/goals: flush feed.json',
      '/goals: flush goals.json',
      `/case-answer-outbox/${CASE}: remove ${ANSWER}.json`,
    ]);
    expect(answers.has(ANSWER, CASE)).toBe(false);
  });

  it('keeps the record when a file it relies on cannot be written to the disk again', async () => {
    writeState(['cases/cases.json', 'goals/feed.json']);
    const answers = outbox(createStateFiles(root, { tighten: false }));
    await answers.prepare(event);
    expect(() => answers.complete(CASE, ANSWER)).toThrow();
    expect(answers.has(ANSWER, CASE)).toBe(true);
  });

  it('is found and finished by another agent that starts over the same state', async () => {
    writeState(['cases/cases.json', 'goals/feed.json', 'goals/goals.json']);
    await outbox(createStateFiles(root, { tighten: false }), 'a.live').prepare(event);
    const taken = outbox(createStateFiles(root, { tighten: false }), 'b.live');
    expect(taken.has(ANSWER)).toBe(true);
    expect(taken.hasOwner('a.live')).toBe(true);
    taken.complete(CASE, ANSWER);
    expect(taken.has(ANSWER)).toBe(false);
    expect(createStateFiles(join(root, 'case-answer-outbox'), { lazy: true }).list()).toEqual([]);
  });

  it('refuses a second answer for the same question until the first is recovered', async () => {
    const answers = outbox(createStateFiles(root, { tighten: false }));
    await answers.prepare(event);
    await expect(answers.prepare(event)).rejects.toThrow('The case answer needs recovery');
  });
});
