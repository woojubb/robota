/**
 * The routes whose feature has not declared its own yet: the goals' and the feed, the cases, the
 * delivery and notifications, the tasks and the connectors. The shared loopback GUI server reaches the
 * API only for the browser holding the access cookie, and only with the write header for anything that
 * changes state, so this module decides what, not who. Each feature that takes its routes leaves here.
 */
import { RefusedError } from '../kernel/refused.js';
import { badRequest, record, text } from '../kernel/fields.js';

import type { TPersonalApi } from './router.js';

import type { ILoopbackGuiApiRequest, ILoopbackGuiApiResponse } from '@robota-sdk/agent-local-host';
import type { CaseBook } from '../../cases/book.js';
import type { GoalBook } from '../../goals/book.js';
import type { ICase } from '../../cases/types.js';
import type { ICaseReactions } from '../../cases/reactions.js';
import type { IGoalRunner } from '../../goals/runner.js';
import type { ICaseConnectorBindings } from '../../cases/authority.js';
import type { TConnectorsApi } from '../../connectors/connection.js';
import type { ICaseActionSnapshot } from '../../cases/action.js';

export interface IPersonalApiOptions {
  readonly goals: GoalBook;
  readonly cases: CaseBook;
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
  readonly recoverCaseAnswer?: (feedItemId: string) => Promise<ICase | undefined>;
  /** The goal runner, once the agent is running; approvals and "run now" need it. */
  readonly runner: () => IGoalRunner | undefined;
  /** The connectors' routes: connect, disconnect, what each may do. */
  readonly connectors: TConnectorsApi;
}

const ok = (body: unknown): ILoopbackGuiApiResponse => ({ status: 200, body });
const fail = (status: number, error: string): ILoopbackGuiApiResponse => ({
  status,
  body: { error },
});

export function createPersonalApi(options: IPersonalApiOptions): TPersonalApi {
  const { goals, cases } = options;

  const routes = async (request: ILoopbackGuiApiRequest): Promise<ILoopbackGuiApiResponse> => {
    const { method, segments } = request;
    const [area, collection, id] = segments;

    if (area === 'goals' && collection === undefined) {
      if (method === 'GET') return ok({ goals: await goals.list() });
      if (method === 'POST') {
        const body = record(request.body);
        const everyMinutes = body['everyMinutes'];
        if (everyMinutes !== undefined && typeof everyMinutes !== 'number')
          throw badRequest('everyMinutes must be a number');
        const goal = await goals.create({
          title: text(body, 'title')!,
          instructions: text(body, 'instructions')!,
          ...(everyMinutes !== undefined && { everyMinutes }),
          readOnly: body['readOnly'] === true,
        });
        return ok({ goal });
      }
    }
    if (area === 'goals' && collection !== undefined) {
      const goal = await goals.get(collection);
      if (goal === undefined) return fail(404, 'no such goal');
      if (id === undefined && method === 'GET')
        return ok({ goal, runs: await goals.runs(goal.id) });
      if (method === 'POST' && id === 'pause') return ok({ goal: await goals.pause(goal.id) });
      if (method === 'POST' && id === 'resume') return ok({ goal: await goals.resume(goal.id) });
      if (method === 'POST' && id === 'stop') {
        await goals.remove(goal.id);
        return ok({ stopped: goal.id });
      }
      if (method === 'POST' && id === 'run') {
        const resumed = await goals.resume(goal.id);
        await options.runner()?.runDue();
        return ok({ goal: (await goals.get(goal.id)) ?? resumed });
      }
    }
    if (area === 'feed' && collection === undefined && method === 'GET') {
      const items = (await goals.feed()).filter((item) => !item.dismissed);
      // An item of a goal a started task made carries that launch's id, read from the typed mark on the
      // goal and never from the item's words, so the page can link the report and its card to each other.
      const launches = new Map(
        (await goals.list()).flatMap((goal): [string, string][] =>
          goal.launch === undefined ? [] : [[goal.id, goal.launch.id]],
        ),
      );
      return ok({
        items: items.map((item) => {
          const launchId = item.goalId === undefined ? undefined : launches.get(item.goalId);
          return launchId === undefined ? item : { ...item, launchId };
        }),
      });
    }
    if (area === 'feed' && collection !== undefined && method === 'POST') {
      if (id === 'approve' || id === 'deny') {
        const runner = options.runner();
        if (runner === undefined) return fail(409, 'the agent is not running goals');
        try {
          return ok({ item: await runner.answer(collection, id === 'approve') });
        } catch (error) {
          throw badRequest(error instanceof Error ? error.message : String(error));
        }
      }
      if (id === 'dismiss') {
        await goals.dismiss(collection);
        return ok({ dismissed: collection });
      }
      if (id === 'answer') {
        const body = record(request.body);
        const { choice, reply } = body;
        if (choice !== undefined && typeof choice !== 'string')
          throw badRequest('choice must be a string');
        if (reply !== undefined && typeof reply !== 'string')
          throw badRequest('reply must be a string');
        const recoveredCase = await options.recoverCaseAnswer?.(collection);
        if (recoveredCase !== undefined) {
          const recovered = await goals.feedItem(collection);
          if (recovered === undefined) return fail(404, 'no such feed item');
          const saved = recovered.question?.answer;
          const same =
            (choice !== undefined && reply === undefined && saved?.choice === choice) ||
            (reply !== undefined && choice === undefined && saved?.reply === reply.trim());
          if (!same)
            return fail(
              409,
              'An earlier answer was saved. Review the recorded answer on this card.',
            );
          return ok({ item: recovered, case: recoveredCase });
        }
        const item = await goals.feedItem(collection);
        if (item === undefined) return fail(404, 'no such feed item');
        let snapshot: ICaseActionSnapshot | undefined;
        if (item.question?.state === 'open' && options.captureCaseAction !== undefined) {
          let cancelTimeout = (): void => undefined;
          try {
            snapshot = await Promise.race([
              options.captureCaseAction(item.question.caseId, collection),
              new Promise<undefined>((resolve) => {
                const timer = setTimeout(resolve, 1_000);
                cancelTimeout = () => clearTimeout(timer);
              }),
            ]);
          } catch {
            // An unavailable authority snapshot leaves this answer read-only.
          } finally {
            cancelTimeout();
          }
        }
        const answered = await cases.answer(
          collection,
          {
            ...(choice !== undefined && { choice }),
            ...(reply !== undefined && { reply }),
          },
          { context: snapshot },
        );
        try {
          options.onCaseAnswered(answered.case, snapshot);
        } catch {
          // allow-fallback: the answer is recorded; whatever follows it cannot fail the person's answer.
        }
        return ok({ item: answered.item, case: answered.case });
      }
    }
    if (area === 'cases' && collection === undefined && method === 'GET') {
      return ok({ cases: await cases.list() });
    }
    if (area === 'cases' && collection === 'reactions' && id === undefined && method === 'GET') {
      return ok({ reactions: await options.reactions.summary() });
    }
    if (area === 'cases' && collection !== undefined && id === undefined && method === 'GET') {
      const found = await cases.get(collection);
      return found === undefined ? fail(404, 'no such case') : ok({ case: found });
    }
    if (area === 'cases' && collection !== undefined && id === 'connector') {
      if (method === 'GET') {
        const binding = await options.caseBindings.get(collection);
        return binding === undefined ? fail(404, 'no such case') : ok({ binding });
      }
      if (method === 'POST') {
        const body = record(request.body);
        const revision = text(body, 'revision')!;
        const connector = body['connectorId'];
        const fence = body['fence'];
        if (fence === true && connector !== undefined) throw badRequest('choose one change');
        if (fence !== undefined && fence !== true) throw badRequest('fence must be true');
        if (fence !== true && connector !== null && typeof connector !== 'string') {
          throw badRequest('connectorId must be a connector id or null');
        }
        const binding =
          fence === true
            ? await options.caseBindings.fence(collection, revision)
            : await options.caseBindings.set(collection, connector as string | null, revision);
        return binding === undefined ? fail(404, 'no such case') : ok({ binding });
      }
    }

    if (area === 'connectors') {
      const answered = await options.connectors(request);
      if (answered !== undefined) return answered;
    }
    return fail(404, 'not found');
  };

  return async (request) => {
    try {
      return await routes(request);
    } catch (error) {
      if (error instanceof RefusedError) return fail(error.status, error.message);
      throw error;
    }
  };
}
