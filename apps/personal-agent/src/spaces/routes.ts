/** The spaces' routes. A space is shown with the pinned pages that still exist and the opening it makes. */
import { optionalText, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';

import type { THandlers } from '../base/contract/route.js';
import type { KnowledgeWiki } from '../knowledge/wiki.js';
import type { ILayoutBook } from '../menu/layout.js';
import type { SPACE_ROUTES, ISpaceView } from './contract.js';
import type { ISpace, SpaceBook } from './spaces.js';

export interface ISpaceRoutesOptions {
  readonly spaces: SpaceBook;
  /** The pages a space pins are read here. */
  readonly wiki: KnowledgeWiki;
  /** A removed space leaves the person's tab order too. */
  readonly layout: ILayoutBook;
}

export function createSpaceRoutes({
  spaces,
  wiki,
  layout,
}: ISpaceRoutesOptions): THandlers<typeof SPACE_ROUTES> {
  /** A space as the page shows it: its pinned pages that still exist, and the opening they make. */
  const view = async (space: ISpace): Promise<ISpaceView> => {
    const pinned = (await Promise.all(space.pages.map((pageId) => wiki.read(pageId))))
      .filter((page) => page !== undefined)
      .map((page) => ({ id: page.id, title: page.title }));
    return { ...space, pinned, opening: spaces.opening(space, pinned) };
  };
  const exists = async (id: string): Promise<void> => {
    if ((await spaces.get(id)) === undefined) throw new RefusedError('no such space', 404);
  };
  const named = (raw: unknown) => {
    const body = record(raw);
    return { name: text(body, 'name'), instructions: optionalText(body, 'instructions') };
  };
  const written = (input: { readonly name: string; readonly instructions?: string }) => ({
    name: input.name,
    instructions: input.instructions ?? '',
  });
  const pinning = (raw: unknown) => ({ pageId: text(record(raw), 'pageId') });
  return {
    list: {
      async run() {
        return { spaces: await Promise.all((await spaces.list()).map((space) => view(space))) };
      },
    },
    create: {
      input: named,
      async run({ input }) {
        return { space: await view(await spaces.create(written(input))) };
      },
    },
    update: {
      async input(raw, params) {
        await exists(params.spaceId);
        return named(raw);
      },
      async run({ params, input }) {
        return { space: await view(await spaces.update(params.spaceId, written(input))) };
      },
    },
    pin: {
      async input(raw, params) {
        await exists(params.spaceId);
        return pinning(raw);
      },
      async run({ params, input }) {
        if ((await wiki.read(input.pageId)) === undefined)
          throw new RefusedError('no such page', 404);
        return { space: await view(await spaces.pin(params.spaceId, input.pageId)) };
      },
    },
    unpin: {
      async input(raw, params) {
        await exists(params.spaceId);
        return pinning(raw);
      },
      async run({ params, input }) {
        return { space: await view(await spaces.unpin(params.spaceId, input.pageId)) };
      },
    },
    remove: {
      async run({ params }) {
        await exists(params.spaceId);
        await spaces.remove(params.spaceId);
        // A removed space leaves the person's tab order too.
        layout.saveTabs(layout.tabs().filter((tab) => tab !== `space:${params.spaceId}`));
        return { removed: params.spaceId };
      },
    },
  };
}
