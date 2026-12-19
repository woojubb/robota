/** The menu's routes: the order of the person's tabs. */
import { badRequest, record } from '../base/kernel/fields.js';

import type { THandlers } from '../base/contract/route.js';
import type { MENU_ROUTES } from './contract.js';
import type { ILayoutBook } from './layout.js';

export function createMenuRoutes(layout: ILayoutBook): THandlers<typeof MENU_ROUTES> {
  return {
    tabs: { run: async () => ({ tabs: layout.tabs() }) },
    save: {
      input(raw) {
        const tabs = record(raw)['tabs'];
        if (!Array.isArray(tabs)) throw badRequest('tabs must be a list');
        return { tabs };
      },
      run: async ({ input }) => ({ tabs: layout.saveTabs(input.tabs) }),
    },
  };
}
