/** The ideas' routes: what the person jots down and what becomes of it. */
import { answers, get, post, takes } from '../base/contract/route.js';

export interface IIdeaView {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
  readonly origin: 'owner' | 'agent';
  readonly status: 'open' | 'taken-up' | 'archived';
  readonly takenUpAs?: string;
  readonly createdAt: string;
}

export interface INewIdea {
  readonly text: string;
  readonly tags?: readonly string[];
}

/** What the person asks to see: the ideas of one tag, and whether archived ones are among them. */
export interface IIdeaFilter {
  readonly tag?: string;
  readonly includeArchived: boolean;
}

/** The goal an idea became; its shape is the goals' own. */
export interface IIdeaGoalView {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
}

export const IDEA_ROUTES = {
  list: get('ideas', answers<{ readonly ideas: readonly IIdeaView[] }>(), takes<IIdeaFilter>()),
  add: post('ideas', answers<{ readonly idea: IIdeaView }>(), takes<INewIdea>()),
  archive: post('ideas/:ideaId/archive', answers<{ readonly idea: IIdeaView }>()),
  remove: post('ideas/:ideaId/remove', answers<{ readonly removed: string }>()),
  makeGoal: post(
    'ideas/:ideaId/make-goal',
    answers<{ readonly idea: IIdeaView; readonly goal: IIdeaGoalView }>(),
  ),
};
