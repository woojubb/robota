/**
 * The whole path of the person's answer to a case's question: kept in an outbox before the case and the
 * feed are written, queued as the case's next turn with the authority captured for it, and recovered
 * when an agent stopped half way. The outbox is a record, opened before the goals, so that removing a
 * case's goal can first settle what was answered on that case; it is handed the goal book it recovers
 * into on each call.
 */
import { caseTurnPrompt } from './turn-prompt.js';
import { CaseRefusedError } from './book.js';

import type { IStateFiles } from '../base/host/host.js';
import type { GoalBook, IGoalBookOptions } from '../goals/book.js';
import type { ICase, ICaseStore } from './types.js';
import type { ICaseAnswerEvent, ICaseBookOptions } from './book.js';
import type { ICaseActionSnapshot } from './action.js';

const FEED_ID = /^feed-[a-z0-9]{1,40}$/u;
const CASE_ID = /^case-[a-z0-9]{1,40}$/u;
const OWNER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.live$/u;
type TStoredAnswer = ICaseAnswerEvent & { readonly ownerId: string };

/** Make the case's goal due: one goal for each case, created by its first answer and run again by each later one. */
export async function queueCaseTurn(
  goals: GoalBook,
  answered: ICase,
  ownerId: string,
): Promise<void> {
  if (answered.lastAnsweredFeedItemId === undefined) return;
  await goals.enqueueCaseAnswer({
    caseId: answered.id,
    feedItemId: answered.lastAnsweredFeedItemId,
    ownerId,
    title: `Case: ${answered.title}`,
    instructions: caseTurnPrompt(),
  });
}

/** The authority captured when an answer was accepted, kept in memory for that answer's turn only. */
export interface ICaseAnswerSnapshots {
  /** Keep only the authority captured for the answer that was actually accepted. */
  remember(answered: ICase, snapshot: ICaseActionSnapshot | undefined): void;
  /** The authority kept for this answer, forgotten as it is handed over: a turn uses it once. */
  take(answerId: string): ICaseActionSnapshot | undefined;
}

export function createCaseAnswerSnapshots(): ICaseAnswerSnapshots {
  const answers = new Map<string, ICaseActionSnapshot>();
  return {
    remember(answered, snapshot) {
      const feedId = answered.lastAnsweredFeedItemId;
      if (feedId === undefined) return;
      answers.delete(feedId);
      if (snapshot?.caseId === answered.id && snapshot.feedItemId === feedId) {
        answers.set(feedId, snapshot);
        if (answers.size > 1_000) answers.delete(answers.keys().next().value!);
      }
    },
    take(answerId) {
      const snapshot = answers.get(answerId);
      answers.delete(answerId);
      return snapshot;
    },
  };
}

export type TCaseAnswerOutbox = ReturnType<typeof createCaseAnswerOutbox>;

export function createCaseAnswerOutbox(options: {
  /** The state directory: the outbox lives in it, and the case, feed and goal files in their folders. */
  readonly root: IStateFiles;
  readonly cases: ICaseStore;
  readonly ownerId: string;
  readonly withCaseLock: <T>(work: () => Promise<T>) => Promise<T>;
}) {
  const outbox = options.root.folder('case-answer-outbox', { lazy: true });
  const caseFolder = (caseId: string): IStateFiles => {
    if (!CASE_ID.test(caseId)) throw new Error('Invalid case id');
    return outbox.folder(caseId, { lazy: true });
  };
  const recordOf = (caseId: string, id: string): { folder: IStateFiles; name: string } => {
    if (!FEED_ID.test(id)) throw new Error('Invalid case answer id');
    return { folder: caseFolder(caseId), name: `${id}.json` };
  };
  const caseDirectories = (): readonly string[] => {
    try {
      return outbox.list().filter((name) => CASE_ID.test(name));
    } catch {
      throw new Error('Case answer recovery records cannot be inspected');
    }
  };
  const has = (id: string, caseId?: string): boolean => {
    for (const candidate of caseId === undefined ? caseDirectories() : [caseId]) {
      try {
        const { folder, name } = recordOf(candidate, id);
        if (folder.inspect(name) !== undefined) return true;
      } catch {
        throw new Error('A case answer recovery record cannot be inspected');
      }
    }
    return false;
  };
  const read = (caseId: string, id: string): TStoredAnswer | undefined => {
    try {
      const { folder, name } = recordOf(caseId, id);
      const text = folder.read(name);
      if (text === undefined) return undefined;
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
      const event = value as TStoredAnswer;
      const question = event.before?.question;
      const card = event.item?.question;
      const choice = event.answer?.choice;
      const reply = event.answer?.reply;
      if (
        event.before?.id !== caseId ||
        typeof event.ownerId !== 'string' ||
        !OWNER_ID.test(event.ownerId) ||
        event.before.state !== 'open' ||
        !Array.isArray(event.before.history) ||
        question?.feedItemId !== id ||
        event.item?.id !== id ||
        card?.caseId !== caseId ||
        card.state !== 'open' ||
        card.text !== question.text ||
        card.allowsReply !== question.allowsReply ||
        JSON.stringify(card.options) !== JSON.stringify(question.options) ||
        event.after?.id !== event.before.id ||
        event.after.lastAnsweredFeedItemId !== id ||
        typeof event.after.updatedAt !== 'string' ||
        !(
          (typeof choice === 'string' && reply === undefined && card.options.includes(choice)) ||
          (typeof reply === 'string' &&
            choice === undefined &&
            card.allowsReply &&
            reply.trim() === reply &&
            reply !== '')
        )
      )
        throw new Error();
      const { question: _question, ...rest } = event.before;
      const expected: ICase = {
        ...rest,
        lastAnsweredFeedItemId: id,
        history: [
          ...event.before.history,
          { at: event.after.updatedAt, kind: 'answered', text: choice ?? reply! },
        ],
        updatedAt: event.after.updatedAt,
      };
      if (JSON.stringify(event.after) !== JSON.stringify(expected)) throw new Error();
      return event;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new Error('A case answer recovery record cannot be read');
    }
  };
  const forget = (caseId: string, id: string): void => {
    const { folder, name } = recordOf(caseId, id);
    if (!has(id, caseId)) return;
    folder.remove(name);
    outbox.removeEmptyFolder(caseId);
  };
  const persistCase = async (): Promise<void> => {
    options.root.folder('cases').flush('cases.json');
  };
  const complete = (caseId: string, id: string): void => {
    if (!has(id, caseId)) return;
    options.root.folder('cases').flush('cases.json');
    options.root.folder('goals').flush('feed.json');
    options.root.folder('goals').flush('goals.json');
    forget(caseId, id);
  };
  const prepare = async (event: ICaseAnswerEvent): Promise<void> => {
    outbox.ensure();
    const folder = caseFolder(event.before.id);
    folder.ensure();
    const { name } = recordOf(event.before.id, event.item.id);
    if (has(event.item.id)) throw new Error('The case answer needs recovery');
    folder.write(name, `${JSON.stringify({ ...event, ownerId: options.ownerId })}\n`);
  };
  const recoverUnlocked = async (
    goals: GoalBook,
    onlyId?: string,
    onlyCase?: string,
  ): Promise<readonly ICase[]> => {
    const records: { caseId: string; id: string }[] = [];
    for (const caseId of onlyCase === undefined ? caseDirectories() : [onlyCase]) {
      try {
        const ids =
          onlyId === undefined
            ? caseFolder(caseId)
                .list()
                .filter((name) => name.endsWith('.json'))
                .map((name) => name.slice(0, -5))
            : has(onlyId, caseId)
              ? [onlyId]
              : [];
        records.push(...ids.map((id) => ({ caseId, id })));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        if (onlyId !== undefined || onlyCase !== undefined) throw error;
      }
    }
    if (onlyId !== undefined && records.length > 1)
      throw new Error('A case answer recovery record is ambiguous');
    const delivered: ICase[] = [];
    for (const { caseId, id } of records) {
      try {
        const event = read(caseId, id);
        if (event === undefined) continue;
        let current = await options.cases.get(event.before.id);
        const card = await goals.feedItem(id);
        if (
          JSON.stringify(current) === JSON.stringify(event.before) &&
          card?.question?.caseId === event.before.id &&
          card.question.state === 'answered' &&
          card.question.answer?.choice === event.answer.choice &&
          card.question.answer?.reply === event.answer.reply
        ) {
          await options.cases.put(event.after);
          await persistCase();
          current = event.after;
        }
        const prefix = (expected: ICase): boolean =>
          current !== undefined &&
          current.id === expected.id &&
          current.createdAt === expected.createdAt &&
          JSON.stringify(current.history.slice(0, expected.history.length)) ===
            JSON.stringify(expected.history);
        if (prefix(event.before) && !prefix(event.after)) {
          const later = current!.history.slice(event.before.history.length);
          if (
            later.some((entry) => entry.kind === 'answered') ||
            card?.question?.caseId !== current!.id ||
            (current!.question?.feedItemId !== id && current!.state !== 'closed') ||
            !['open', 'withdrawn'].includes(card.question.state)
          )
            throw new Error('The case answer requires manual recovery');
          if (current!.state === 'closed' && card.question.state === 'open')
            await goals.withdrawQuestion(id);
          forget(caseId, id);
          continue;
        }
        if (
          !prefix(event.after) ||
          (current!.lastAnsweredFeedItemId !== id &&
            !current!.history
              .slice(event.after.history.length)
              .some((entry) => entry.kind === 'answered')) ||
          card?.question === undefined ||
          card.question.caseId !== event.before.id
        )
          throw new Error('The case answer requires manual recovery');
        if (card.question.state === 'open') {
          await goals.answerQuestion(id, event.answer);
        } else if (
          card.question.state !== 'answered' ||
          card.question.answer?.choice !== event.answer.choice ||
          card.question.answer?.reply !== event.answer.reply
        ) {
          throw new Error('The case answer requires manual recovery');
        }
        if (current!.state === 'closed' && current!.lastAnsweredFeedItemId === id) {
          const closed = current!.history.at(-1);
          if (closed?.kind === 'closed') await goals.resolveQuestion(id, closed.text);
        }
        if (current!.lastAnsweredFeedItemId === id) {
          await queueCaseTurn(goals, current!, event.ownerId);
        } else {
          const latest = current!.lastAnsweredFeedItemId;
          const goal = (await goals.list()).find((item) => item.caseId === caseId);
          if (
            latest === undefined ||
            (goal?.pendingCaseAnswer?.feedItemId !== latest &&
              goal?.lastCaseAnswerId !== latest &&
              !has(latest, caseId))
          )
            throw new Error('The newer case answer requires manual recovery');
        }
        complete(caseId, id);
        delivered.push(current!);
      } catch (error) {
        if (onlyId !== undefined || onlyCase !== undefined) throw error;
        // Keep a damaged record in place; unrelated cases can still recover and run.
      }
    }
    return delivered;
  };
  const recover = (goals: GoalBook, onlyId?: string): Promise<readonly ICase[]> =>
    options.withCaseLock(() => recoverUnlocked(goals, onlyId));
  /**
   * The goal book's removal: a case's goal goes only after the answers accepted on that case are
   * queued or forgotten, under the case lock, so a removal never strands an answer the person gave.
   */
  const withRemoveLock: NonNullable<IGoalBookOptions['withRemoveLock']> = async (
    id,
    work,
    goals,
  ) => {
    const goal = await goals.get(id);
    if (goal?.caseId === undefined) return work();
    const { caseId } = goal;
    return options.withCaseLock(async () => {
      await recoverUnlocked(goals, undefined, caseId);
      await work();
    });
  };
  const hasOwner = (ownerId: string): boolean => {
    try {
      for (const caseId of caseDirectories()) {
        for (const name of caseFolder(caseId).list()) {
          if (!name.endsWith('.json')) continue;
          try {
            if (read(caseId, name.slice(0, -5))?.ownerId === ownerId) return true;
          } catch {
            return true;
          }
        }
      }
      return false;
    } catch {
      return true;
    }
  };
  return { prepare, complete, persistCase, recover, withRemoveLock, has, hasOwner };
}

/**
 * What the case book calls while it records an answer, what recovery and the runner ask of the answers,
 * and the authority kept for each answer's turn, over the goals the turns are queued in.
 */
export function createCaseAnswering(options: {
  readonly goals: GoalBook;
  readonly outbox: TCaseAnswerOutbox;
  readonly ownerId: string;
}) {
  const { goals, outbox, ownerId } = options;
  const snapshots = createCaseAnswerSnapshots();
  const hooks: NonNullable<ICaseBookOptions['answerHooks']> = {
    before: async (feedItemId) => {
      if (outbox.has(feedItemId))
        throw new CaseRefusedError('This answer is waiting for recovery; try again');
    },
    prepare: outbox.prepare,
    persistCase: outbox.persistCase,
    committed: async (event, context) => {
      snapshots.remember(event.after, context as ICaseActionSnapshot | undefined);
      await queueCaseTurn(goals, event.after, ownerId);
      outbox.complete(event.after.id, event.item.id);
    },
  };
  return {
    hooks,
    snapshots,
    recover: (onlyId?: string): Promise<readonly ICase[]> => outbox.recover(goals, onlyId),
    /** Whether an accepted answer still waits to be recorded; a record that cannot be read waits too. */
    pending: (feedItemId: string, caseId: string): boolean => {
      try {
        return outbox.has(feedItemId, caseId);
      } catch {
        return true;
      }
    },
  };
}
