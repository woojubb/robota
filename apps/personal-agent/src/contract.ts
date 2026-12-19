/**
 * Every route the page and the server agree on, by feature. The page's client and the server's router
 * are both built from this table.
 */
import { BROWSER_ROUTES } from './browser/contract.js';
import { CASE_ROUTES } from './cases/contract.js';
import { CONNECTOR_ROUTES } from './connectors/contract.js';
import { CONVERSATION_ROUTES } from './conversations/contract.js';
import { DELIVERY_ROUTES } from './delivery/contract.js';
import { GOAL_ROUTES } from './goals/contract.js';
import { IDEA_ROUTES } from './ideas/contract.js';
import { KNOWLEDGE_ROUTES } from './knowledge/contract.js';
import { MENU_ROUTES } from './menu/contract.js';
import { SETTINGS_ROUTES } from './settings/contract.js';
import { SPACE_ROUTES } from './spaces/contract.js';
import { TASK_ROUTES } from './tasks/contract.js';

export const CONTRACT = {
  knowledge: KNOWLEDGE_ROUTES,
  goals: GOAL_ROUTES,
  cases: CASE_ROUTES,
  connectors: CONNECTOR_ROUTES,
  ideas: IDEA_ROUTES,
  spaces: SPACE_ROUTES,
  menu: MENU_ROUTES,
  conversations: CONVERSATION_ROUTES,
  browser: BROWSER_ROUTES,
  settings: SETTINGS_ROUTES,
  delivery: DELIVERY_ROUTES,
  tasks: TASK_ROUTES,
} as const;
