/**
 * The goals' routes and the feed's: what the person asks the agent to keep doing, what it reports back,
 * and the approvals and questions it puts to them. A goal is shown by the fields the person works with;
 * what the agent keeps to run it (the connector or case it serves, the answer it is about to act on)
 * never reaches the page.
 */
import { answers, get, post, takes } from '../base/contract/route.js';

export type TGoalStatus = 'active' | 'running' | 'waiting' | 'paused' | 'done' | 'failed';

export interface IGoalView {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly everyMinutes?: number;
  readonly readOnly: boolean;
  readonly status: TGoalStatus;
  readonly nextRunAt?: string;
  readonly lastRunAt?: string;
  readonly createdAt: string;
}

export interface IGoalRunView {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly outcome?: 'done' | 'failed' | 'interrupted';
  readonly report?: string;
  readonly actions: readonly {
    readonly at: string;
    readonly tool: string;
    readonly detail: string;
    readonly outcome: string;
  }[];
}

export interface IFeedQuestionView {
  readonly caseId: string;
  readonly text: string;
  readonly options: readonly string[];
  readonly allowsReply: boolean;
  /** Open until the person answers; withdrawn when the agent closed the case first. */
  readonly state: 'open' | 'answered' | 'withdrawn';
  readonly answer?: { readonly choice?: string; readonly reply?: string; readonly at: string };
  /** How the case closed, when it closed right after this answer. */
  readonly resolution?: string;
}

export interface IFeedItemView {
  readonly id: string;
  readonly at: string;
  readonly kind: 'report' | 'approval' | 'notice' | 'question';
  readonly title: string;
  readonly body: string;
  readonly goalId?: string;
  /** Present on an item of a goal a started task made: the launch it belongs to. */
  readonly launchId?: string;
  readonly approval?: {
    readonly tool: string;
    readonly detail: string;
    readonly state: 'pending' | 'approved' | 'denied' | 'expired';
  };
  readonly question?: IFeedQuestionView;
}

export interface INewGoal {
  readonly title: string;
  readonly instructions: string;
  readonly everyMinutes?: number;
  readonly readOnly?: boolean;
}

export const GOAL_ROUTES = {
  list: get('goals', answers<{ readonly goals: readonly IGoalView[] }>()),
  create: post('goals', answers<{ readonly goal: IGoalView }>(), takes<INewGoal>()),
  one: get(
    'goals/:goalId',
    answers<{ readonly goal: IGoalView; readonly runs: readonly IGoalRunView[] }>(),
  ),
  pause: post('goals/:goalId/pause', answers<{ readonly goal: IGoalView }>()),
  resume: post('goals/:goalId/resume', answers<{ readonly goal: IGoalView }>()),
  stop: post('goals/:goalId/stop', answers<{ readonly stopped: string }>()),
  run: post('goals/:goalId/run', answers<{ readonly goal: IGoalView }>()),
  feed: get('feed', answers<{ readonly items: readonly IFeedItemView[] }>()),
  // Approving or denying settles a turn that was already admitted, so a pause does not refuse it, and it
  // needs the agent that holds the turn.
  approve: post('feed/:itemId/approve', answers<{ readonly item: IFeedItemView }>(), undefined, {
    admission: 'settles',
    needsAgent: true,
  }),
  deny: post('feed/:itemId/deny', answers<{ readonly item: IFeedItemView }>(), undefined, {
    admission: 'settles',
    needsAgent: true,
  }),
  dismiss: post('feed/:itemId/dismiss', answers<{ readonly dismissed: string }>()),
};
