/**
 * The order of the person's tabs in the menu, kept in the state directory so it follows them across
 * browsers. It holds tab ids only: the fixed menus and `space:<id>` for each space.
 */
import type { IStateFiles } from '../base/host/host.js';

import { RefusedError } from '../base/kernel/refused.js';

const TAB_ID = /^(chat|feed|ideas|goals|library|connectors|browse|space:space-[a-z0-9-]{1,60})$/u;
const MAX_TABS = 200;

export class LayoutRefusedError extends RefusedError {
  constructor(reason: string) {
    super(reason);
    this.name = 'LayoutRefusedError';
  }
}

export interface ILayoutBook {
  tabs(): readonly string[];
  saveTabs(tabs: readonly unknown[]): readonly string[];
}

export function createLayoutBook(files: IStateFiles): ILayoutBook {
  return {
    tabs: () => {
      const text = files.read('layout.json');
      if (text === undefined) return [];
      const parsed = JSON.parse(text) as { tabs?: unknown };
      return Array.isArray(parsed.tabs)
        ? parsed.tabs.filter((tab): tab is string => typeof tab === 'string' && TAB_ID.test(tab))
        : [];
    },
    saveTabs: (tabs) => {
      if (tabs.length > MAX_TABS) throw new LayoutRefusedError('Too many tabs');
      const kept: string[] = [];
      for (const tab of tabs) {
        if (typeof tab !== 'string' || !TAB_ID.test(tab))
          throw new LayoutRefusedError(`Not a tab: ${String(tab)}`);
        if (!kept.includes(tab)) kept.push(tab);
      }
      files.write('layout.json', `${JSON.stringify({ tabs: kept }, null, 2)}\n`);
      return kept;
    },
  };
}
