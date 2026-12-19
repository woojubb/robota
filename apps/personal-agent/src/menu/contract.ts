/** The menu's routes: the order of the person's tabs. */
import { answers, get, post, takes } from '../base/contract/route.js';

export interface ITabsView {
  readonly tabs: readonly string[];
}

export const MENU_ROUTES = {
  tabs: get('layout', answers<ITabsView>()),
  save: post('layout', answers<ITabsView>(), takes<{ readonly tabs: readonly unknown[] }>()),
};
