/**
 * The cases' routes, and the answer to a question in the feed. A case is answered as the person sees it:
 * the bookkeeping the agent keeps beside it is not part of what an answer holds.
 */
import { badRequest, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';
import { toFeedItemView } from '../goals/routes.js';

import type { THandlers } from '../base/contract/route.js';
import type { GoalBook } from '../goals/book.js';
import type { ICaseActionSnapshot } from './action.js';
import type { ICaseConnectorBindings } from './authority.js';
import type { CaseBook } from './book.js';
import type { CASE_ROUTES, ICaseView } from './contract.js';
import type { ICaseReactions } from './reactions.js';
import type { ICase } from './types.js';

export interface ICaseRoutesOptions {
  readonly cases: CaseBook;
  /** The feed the questions are shown in. */
  readonly goals: GoalBook;
  readonly caseBindings: ICaseConnectorBindings;
  /** How the questions were answered, by kind of service; read only. */
  readonly reactions: ICaseReactions;
  /**
   * Called with a case once the person's answer is recorded on it. It must not wait for work: an
   * answer is already recorded when this runs, and an error from it never undoes or fails the answer.
   */
  readonly onCaseAnswered: (answered: ICase, snapshot?: ICaseActionSnapshot) => void;
  /** Capture existing authority before accepting the answer; an unavailable snapshot means read-only. */
  readonly captureCaseAction?: (
    caseId: string,
    feedItemId: string,
  ) => Promise<ICaseActionSnapshot | undefined>;
  /**
   * The answer goes ahead read-only once this ends before the capture did; a second when absent. The
   * signal says that nothing waits for it any more.
   */
  readonly captureWait?: (over: AbortSignal) => Promise<void>;
  readonly recoverCaseAnswer?: (feedItemId: string) => Promise<ICase | undefined>;
}

/** How long the authority snapshot may take before the answer goes ahead read-only. */
const SNAPSHOT_WAIT_MS = 1_000;

const captureWaitInRealTime = (over: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, SNAPSHOT_WAIT_MS);
    over.addEventListener('abort', () => clearTimeout(timer), { once: true });
  });

export function toCaseView(found: ICase): ICaseView {
  const { question } = found;
  return {
    id: found.id,
    title: found.title,
    origin: {
      ...(found.origin.connectorId !== undefined && { connectorId: found.origin.connectorId }),
      source: found.origin.source,
    },
    state: found.state,
    notes: found.notes.map(({ at, text: note }) => ({ at, text: note })),
    ...(question !== undefined && {
      question: {
        text: question.text,
        options: question.options,
        allowsReply: question.allowsReply,
        askedAt: question.askedAt,
        feedItemId: question.feedItemId,
      },
    }),
    history: found.history.map(({ at, kind, text: event }) => ({ at, kind, text: event })),
    createdAt: found.createdAt,
    updatedAt: found.updatedAt,
  };
}

export function createCaseRoutes(options: ICaseRoutesOptions): THandlers<typeof CASE_ROUTES> {
  const { cases, goals, caseBindings } = options;
  const captureWait = options.captureWait ?? captureWaitInRealTime;
  return {
    list: { run: async () => ({ cases: (await cases.list()).map(toCaseView) }) },
    reactions: { run: async () => ({ reactions: await options.reactions.summary() }) },
    one: {
      async run({ params }) {
        const found = await cases.get(params.caseId);
        if (found === undefined) throw new RefusedError('no such case', 404);
        return { case: toCaseView(found) };
      },
    },
    binding: {
      async run({ params }) {
        const binding = await caseBindings.get(params.caseId);
        if (binding === undefined) throw new RefusedError('no such case', 404);
        return { binding };
      },
    },
    bind: {
      input(raw) {
        const body = record(raw);
        const revision = text(body, 'revision');
        const connector = body['connectorId'];
        const fence = body['fence'];
        if (fence === true && connector !== undefined) throw badRequest('choose one change');
        if (fence !== undefined && fence !== true) throw badRequest('fence must be true');
        if (fence !== true && connector !== null && typeof connector !== 'string') {
          throw badRequest('connectorId must be a connector id or null');
        }
        return fence === true
          ? { revision, fence: true as const }
          : { revision, connectorId: connector as string | null };
      },
      async run({ params, input }) {
        const binding =
          input.fence === true
            ? await caseBindings.fence(params.caseId, input.revision)
            : await caseBindings.set(params.caseId, input.connectorId ?? null, input.revision);
        if (binding === undefined) throw new RefusedError('no such case', 404);
        return { binding };
      },
    },
    answer: {
      input(raw) {
        const body = record(raw);
        const { choice, reply } = body;
        if (choice !== undefined && typeof choice !== 'string')
          throw badRequest('choice must be a string');
        if (reply !== undefined && typeof reply !== 'string')
          throw badRequest('reply must be a string');
        return {
          ...(choice !== undefined && { choice }),
          ...(reply !== undefined && { reply }),
        };
      },
      async run({ params, input }) {
        const { choice, reply } = input;
        const feedItemId = params.itemId;
        const recoveredCase = await options.recoverCaseAnswer?.(feedItemId);
        if (recoveredCase !== undefined) {
          const recovered = await goals.feedItem(feedItemId);
          if (recovered === undefined) throw new RefusedError('no such feed item', 404);
          const saved = recovered.question?.answer;
          const same =
            (choice !== undefined && reply === undefined && saved?.choice === choice) ||
            (reply !== undefined && choice === undefined && saved?.reply === reply.trim());
          if (!same)
            throw new RefusedError(
              'An earlier answer was saved. Review the recorded answer on this card.',
              409,
            );
          return { item: toFeedItemView(recovered), case: toCaseView(recoveredCase) };
        }
        const item = await goals.feedItem(feedItemId);
        if (item === undefined) throw new RefusedError('no such feed item', 404);
        let snapshot: ICaseActionSnapshot | undefined;
        if (item.question?.state === 'open' && options.captureCaseAction !== undefined) {
          const over = new AbortController();
          try {
            snapshot = await Promise.race([
              options.captureCaseAction(item.question.caseId, feedItemId),
              captureWait(over.signal).then(() => undefined),
            ]);
          } catch {
            // An unavailable authority snapshot leaves this answer read-only.
          } finally {
            over.abort();
          }
        }
        const answered = await cases.answer(feedItemId, input, { context: snapshot });
        try {
          options.onCaseAnswered(answered.case, snapshot);
        } catch {
          // allow-fallback: the answer is recorded; whatever follows it cannot fail the person's answer.
        }
        return { item: toFeedItemView(answered.item), case: toCaseView(answered.case) };
      },
    },
  };
}
