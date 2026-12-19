/** The ideas' routes. An idea typed here is the person's own: it is added with origin `owner`. */
import { badRequest, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';

import { toGoalView } from '../goals/routes.js';

import type { THandlers } from '../base/contract/route.js';
import type { GoalBook } from '../goals/book.js';
import type { IDEA_ROUTES } from './contract.js';
import type { IdeaBook } from './ideas.js';

export interface IIdeaRoutesOptions {
  readonly ideas: IdeaBook;
  /** An idea the person takes up becomes a goal. */
  readonly goals: GoalBook;
}

export function createIdeaRoutes({
  ideas,
  goals,
}: IIdeaRoutesOptions): THandlers<typeof IDEA_ROUTES> {
  const found = async (id: string) => {
    const idea = await ideas.get(id);
    if (idea === undefined) throw new RefusedError('no such idea', 404);
    return idea;
  };
  return {
    list: {
      input(raw) {
        const query = raw as URLSearchParams;
        const tag = query.get('tag') ?? undefined;
        return {
          ...(tag !== undefined && tag !== '' && { tag }),
          ...(query.get('archived') === '1' && { archived: '1' as const }),
        };
      },
      async run({ input }) {
        return {
          ideas: await ideas.list({
            ...(input.tag !== undefined && { tag: input.tag }),
            includeArchived: input.archived === '1',
          }),
        };
      },
    },
    add: {
      input(raw) {
        const body = record(raw);
        const tags = body['tags'];
        if (
          tags !== undefined &&
          (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string'))
        ) {
          throw badRequest('tags must be a list of words');
        }
        return { text: text(body, 'text'), ...(tags !== undefined && { tags: tags as string[] }) };
      },
      async run({ input }) {
        return {
          idea: await ideas.add({
            text: input.text,
            origin: 'owner',
            ...(input.tags !== undefined && { tags: [...input.tags] }),
          }),
        };
      },
    },
    archive: {
      async run({ params }) {
        const idea = await found(params.ideaId);
        return { idea: await ideas.archive(idea.id) };
      },
    },
    remove: {
      async run({ params }) {
        const idea = await found(params.ideaId);
        await ideas.remove(idea.id);
        return { removed: idea.id };
      },
    },
    makeGoal: {
      async run({ params }) {
        const idea = await found(params.ideaId);
        if (idea.status !== 'open') throw badRequest('This idea was already taken up or archived');
        // The person takes the idea up: it becomes a goal in their words, and the idea says so.
        const firstLine = idea.text.split(/[.!?\n]/u)[0]!.trim();
        const goal = await goals.create({
          title: firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine,
          instructions: idea.text,
        });
        return { idea: await ideas.takeUp(idea.id, `goal:${goal.id}`), goal: toGoalView(goal) };
      },
    },
  };
}
