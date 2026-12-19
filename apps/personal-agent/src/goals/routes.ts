/**
 * The goals' routes and the feed's. A goal, a run and a feed item are answered as the person sees them:
 * the fields the agent keeps to run a goal (the connector or case it serves, the answer it is about to
 * act on, who owns a turn) are not part of what an answer holds.
 */
import { badRequest, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';

import type { THandlers } from '../base/contract/route.js';
import type { GoalBook } from './book.js';
import type { GOAL_ROUTES, IFeedItemView, IGoalRunView, IGoalView } from './contract.js';
import type { IGoalRunner } from './runner.js';
import type { IFeedItem, IGoal, IGoalRun } from './types.js';

export interface IGoalRoutesOptions {
  readonly goals: GoalBook;
  /** The goal runner, once the agent is running; approvals and "run now" need it. */
  readonly runner: () => IGoalRunner | undefined;
}

export function toGoalView(goal: IGoal): IGoalView {
  return {
    id: goal.id,
    title: goal.title,
    instructions: goal.instructions,
    ...(goal.everyMinutes !== undefined && { everyMinutes: goal.everyMinutes }),
    readOnly: goal.readOnly,
    status: goal.status,
    ...(goal.nextRunAt !== undefined && { nextRunAt: goal.nextRunAt }),
    ...(goal.lastRunAt !== undefined && { lastRunAt: goal.lastRunAt }),
    createdAt: goal.createdAt,
  };
}

function toRunView(run: IGoalRun): IGoalRunView {
  return {
    id: run.id,
    startedAt: run.startedAt,
    ...(run.endedAt !== undefined && { endedAt: run.endedAt }),
    ...(run.outcome !== undefined && { outcome: run.outcome }),
    ...(run.report !== undefined && { report: run.report }),
    actions: run.actions.map(({ at, tool, detail, outcome }) => ({ at, tool, detail, outcome })),
  };
}

/** A feed item as the page shows it; `launchId` is read from the goal's typed mark, never from the item's words. */
export function toFeedItemView(item: IFeedItem, launchId?: string): IFeedItemView {
  const { approval, question } = item;
  return {
    id: item.id,
    at: item.at,
    kind: item.kind,
    title: item.title,
    body: item.body,
    ...(item.goalId !== undefined && { goalId: item.goalId }),
    ...(launchId !== undefined && { launchId }),
    ...(approval !== undefined && {
      approval: { tool: approval.tool, detail: approval.detail, state: approval.state },
    }),
    ...(question !== undefined && {
      question: {
        caseId: question.caseId,
        text: question.text,
        options: question.options,
        allowsReply: question.allowsReply,
        state: question.state,
        ...(question.answer !== undefined && { answer: question.answer }),
        ...(question.resolution !== undefined && { resolution: question.resolution }),
      },
    }),
  };
}

export function createGoalRoutes({
  goals,
  runner,
}: IGoalRoutesOptions): THandlers<typeof GOAL_ROUTES> {
  const found = async (id: string): Promise<IGoal> => {
    const goal = await goals.get(id);
    if (goal === undefined) throw new RefusedError('no such goal', 404);
    return goal;
  };
  const settle = (approve: boolean) => ({
    async run({ params }: { readonly params: { readonly itemId: string } }) {
      const running = runner();
      // Until the agent has started there is nothing to answer an approval; the route waits for it.
      if (running === undefined) throw new RefusedError('The agent is still starting', 503);
      return { item: toFeedItemView(await running.answer(params.itemId, approve)) };
    },
  });
  return {
    list: { run: async () => ({ goals: (await goals.list()).map(toGoalView) }) },
    create: {
      input(raw) {
        const body = record(raw);
        const everyMinutes = body['everyMinutes'];
        if (everyMinutes !== undefined && typeof everyMinutes !== 'number')
          throw badRequest('everyMinutes must be a number');
        return {
          title: text(body, 'title'),
          instructions: text(body, 'instructions'),
          ...(everyMinutes !== undefined && { everyMinutes }),
          readOnly: body['readOnly'] === true,
        };
      },
      run: async ({ input }) => ({ goal: toGoalView(await goals.create(input)) }),
    },
    one: {
      async run({ params }) {
        const goal = await found(params.goalId);
        return { goal: toGoalView(goal), runs: (await goals.runs(goal.id)).map(toRunView) };
      },
    },
    pause: {
      async run({ params }) {
        const goal = await found(params.goalId);
        return { goal: toGoalView(await goals.pause(goal.id)) };
      },
    },
    resume: {
      async run({ params }) {
        const goal = await found(params.goalId);
        return { goal: toGoalView(await goals.resume(goal.id)) };
      },
    },
    stop: {
      async run({ params }) {
        const goal = await found(params.goalId);
        await goals.remove(goal.id);
        return { stopped: goal.id };
      },
    },
    run: {
      async run({ params }) {
        const goal = await found(params.goalId);
        const resumed = await goals.resume(goal.id);
        await runner()?.runDue();
        return { goal: toGoalView((await goals.get(goal.id)) ?? resumed) };
      },
    },
    feed: {
      async run() {
        const items = (await goals.feed()).filter((item) => !item.dismissed);
        // An item of a goal a started task made carries that launch's id, so the page can link the report
        // and its card to each other.
        const launches = new Map(
          (await goals.list()).flatMap((goal): [string, string][] =>
            goal.launch === undefined ? [] : [[goal.id, goal.launch.id]],
          ),
        );
        return {
          items: items.map((item) =>
            toFeedItemView(item, item.goalId === undefined ? undefined : launches.get(item.goalId)),
          ),
        };
      },
    },
    approve: settle(true),
    deny: settle(false),
    dismiss: {
      async run({ params }) {
        await goals.dismiss(params.itemId);
        return { dismissed: params.itemId };
      },
    },
  };
}
