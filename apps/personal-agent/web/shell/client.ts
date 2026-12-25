/**
 * The personal agent's API as this page sees it: JSON under `api/`, relative to the page, so it rides
 * the access cookie of the session path the page was served from. A request that changes something
 * carries the header the server requires of writes. Every method, path and shape comes from the
 * features' route tables; this file says how a request travels and what the page calls each route.
 */

import { createCaller } from '@robota-sdk/service-kit/contract';
import type { IRoute } from '../../src/base/contract/route.js';

import { BROWSER_ROUTES } from '../../src/browser/contract.js';
import { CASE_ROUTES } from '../../src/cases/contract.js';
import { CONNECTOR_ROUTES } from '../../src/connectors/contract.js';
import { CONVERSATION_ROUTES } from '../../src/conversations/contract.js';
import { DELIVERY_ROUTES } from '../../src/delivery/contract.js';
import { GOAL_ROUTES } from '../../src/goals/contract.js';
import { IDEA_ROUTES } from '../../src/ideas/contract.js';
import { KNOWLEDGE_ROUTES } from '../../src/knowledge/contract.js';
import { MENU_ROUTES } from '../../src/menu/contract.js';
import { SETTINGS_ROUTES } from '../../src/settings/contract.js';
import { SPACE_ROUTES } from '../../src/spaces/contract.js';
import { TASK_ROUTES } from '../../src/tasks/contract.js';
import type { IBrowserScreenshotView, IBrowserWatchView } from '../../src/browser/contract.js';
import type {
  ICaseConnectorBinding,
  ICaseView,
  TQuestionAnswer,
} from '../../src/cases/contract.js';
import type {
  IConnectorCatalogView,
  IConnectorStatusView,
  IConnectorView,
  IConnectorsListing,
  IDisconnectAnswer,
  IReplaceTokenAnswer,
  TConnectorAuth,
  TConnectorKind,
  TToolAccess,
} from '../../src/connectors/contract.js';
import type { ISideChatView } from '../../src/conversations/contract.js';
import type {
  IBrowserNotificationView,
  IDeliverySettingsView,
  IDeliveryStatusView,
  IPushStatusView,
  IWebhookView,
  TWebhookFormat,
} from '../../src/delivery/contract.js';
import type { IFeedItemView, IGoalRunView, IGoalView } from '../../src/goals/contract.js';
import type { IIdeaView } from '../../src/ideas/contract.js';
import type {
  ILintReport,
  ILogEntry,
  IPageSummary,
  IPageView,
  ISearchResult,
} from '../../src/knowledge/contract.js';
import type { IProviderSettings, ISettings } from '../../src/settings/contract.js';
import type { ISpaceView } from '../../src/spaces/contract.js';
import type {
  IOfferPreferencesAnswer,
  IOfferPreferencesView,
  ITaskDefinitionView,
  ITaskLaunchStatusView,
  ITaskOfferDecisionView,
  ITaskOfferView,
  ITaskOffersView,
  ITaskStartAnswer,
  TTaskOfferDecisionRequest,
  TTaskStartValues,
} from '../../src/tasks/contract.js';
import type { TCaseActionChange } from '../../src/connectors/contract.js';

export const API_WRITE_HEADER = 'x-robota-api';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type TFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What an idea's action answers: the idea as it is now, the goal it became, or the id of the one removed. */
type TIdeaActionAnswer = {
  readonly idea?: IIdeaView;
  readonly goal?: IGoalView;
  readonly removed?: string;
};

export interface IPersonalApi {
  listPages(): Promise<readonly IPageSummary[]>;
  getPage(id: string): Promise<IPageView>;
  createPage(input: { title: string; kind: string; text: string }): Promise<{ pageId: string }>;
  addClaim(
    pageId: string,
    input: { text: string; supersedes?: string },
  ): Promise<{ claimId: string }>;
  forgetClaim(claimId: string): Promise<{ removed: number }>;
  forgetPage(pageId: string): Promise<{ removed: number }>;
  log(): Promise<readonly ILogEntry[]>;
  lint(): Promise<ILintReport>;
  search(query: string): Promise<readonly ISearchResult[]>;
  settings(): Promise<ISettings>;
  /** The person's delivery limits, today's pushes against them, and what waits for the digest. */
  delivery(): Promise<IDeliveryStatusView>;
  /** Save the limits; the agent refuses a value that is not valid, in words the page shows. */
  saveDelivery(settings: IDeliverySettingsView): Promise<IDeliveryStatusView>;
  /** Whether a notification address is set, its host and format; the address is never sent back. */
  webhook(): Promise<IWebhookView>;
  /** Keep the address the person typed; it goes with this one request and is not kept by the page. */
  saveWebhook(input: { url: string; format: TWebhookFormat }): Promise<IWebhookView>;
  removeWebhook(): Promise<IWebhookView>;
  /** Send the fixed test message to the address alone; the agent refuses in words that name no address. */
  testWebhook(): Promise<{ ok: true }>;
  /**
   * What arrived for this page after the last message it saw (`after`); with none, from now on. Asking is
   * what tells the agent a page is open to take a push.
   */
  notifications(after?: number): Promise<{
    readonly messages: readonly IBrowserNotificationView[];
    readonly latest: number;
  }>;
  /** How many browsers are subscribed to be notified while the page is closed. */
  pushStatus(endpoint?: string): Promise<IPushStatusView>;
  /** The public key a browser subscribes with. */
  pushKey(): Promise<{ readonly publicKey: string }>;
  /**
   * Tell the agent this browser subscribed, as the browser gives it (`PushSubscription.toJSON()`); the
   * agent refuses in words the page shows.
   */
  subscribePush(subscription: PushSubscriptionJSON): Promise<IPushStatusView>;
  /** Tell the agent this browser no longer takes pushes. */
  unsubscribePush(endpoint: string): Promise<IPushStatusView>;
  /** Remove all browsers from this agent, including ones on an old origin. */
  clearPushSubscriptions(): Promise<IPushStatusView>;
  goals(): Promise<readonly IGoalView[]>;
  goal(id: string): Promise<{ goal: IGoalView; runs: readonly IGoalRunView[] }>;
  createGoal(input: {
    title: string;
    instructions: string;
    everyMinutes?: number;
    readOnly: boolean;
  }): Promise<{ goal: IGoalView }>;
  goalAction(id: string, action: 'pause' | 'resume' | 'run' | 'stop'): Promise<unknown>;
  feed(): Promise<readonly IFeedItemView[]>;
  ideas(tag?: string): Promise<readonly IIdeaView[]>;
  spaces(): Promise<readonly ISpaceView[]>;
  saveSpace(input: {
    id?: string;
    name: string;
    instructions: string;
  }): Promise<{ space: ISpaceView }>;
  removeSpace(id: string): Promise<unknown>;
  sideChats(): Promise<readonly ISideChatView[]>;
  /** The work the person can browse, each with whether the agent can run it now. */
  taskDefinitions(): Promise<readonly ITaskDefinitionView[]>;
  /**
   * The offers made to the person, the ones they set aside, and anything the agent could not read.
   * Reading the list is how the agent learns the offers were shown; nothing else is recorded.
   */
  taskOffers(): Promise<ITaskOffersView>;
  /** One offer, as the agent judges it now. Asking is how the agent learns the person opened it. */
  taskOffer(offerId: string): Promise<ITaskOfferView>;
  /**
   * Dismiss an offer, snooze it until a time, or bring it back. None of these starts anything, and
   * the agent refuses any other decision.
   */
  decideTaskOffer(
    offerId: string,
    request: TTaskOfferDecisionRequest,
  ): Promise<ITaskOfferDecisionView>;
  /** What the person chose about suggestions. */
  offerPreferences(): Promise<IOfferPreferencesAnswer>;
  /** Change what the person chose: only the parts named, refused whole when any part is not valid. */
  changeOfferPreferences(change: Partial<IOfferPreferencesView>): Promise<IOfferPreferencesAnswer>;
  /**
   * Start a task the agent said is ready, from an offer when `offerId` is given. One key is one
   * request: sending the same key again, for whatever reason, answers the same launch and goal.
   */
  startTask(
    definitionId: string,
    request: {
      readonly idempotencyKey: string;
      readonly inputs: TTaskStartValues;
      readonly offerId?: string;
    },
  ): Promise<ITaskStartAnswer>;
  /** The launches the person made, newest first, each with where it stands. */
  taskLaunches(): Promise<readonly ITaskLaunchStatusView[]>;
  /** One launch with where it stands now. */
  taskLaunch(launchId: string): Promise<ITaskLaunchStatusView>;
  /** Choose the account for a request that waits for setup, by the connector's id. */
  chooseLaunchAccount(launchId: string, connectorId: string): Promise<ITaskLaunchStatusView>;
  /** Start a request that waits for a look, on exactly the access it showed, named by its digest. */
  confirmLaunch(launchId: string, reviewDigest: string): Promise<ITaskLaunchStatusView>;
  /** Cancel a request that waits for setup or a look; it never starts. */
  cancelLaunch(launchId: string): Promise<ITaskLaunchStatusView>;
  browser(): Promise<IBrowserWatchView>;
  browserScreenshot(): Promise<IBrowserScreenshotView | null>;
  stopBrowser(): Promise<unknown>;
  /** The person's tab order: fixed tab ids and `space:<id>`. */
  tabs(): Promise<readonly string[]>;
  saveTabs(tabs: readonly string[], signal?: AbortSignal): Promise<{ tabs: readonly string[] }>;
  recordSideChat(input: {
    id: string;
    parentId?: string;
    title: string;
  }): Promise<{ sideChat: ISideChatView }>;
  removeSideChat(id: string): Promise<unknown>;
  pinPage(spaceId: string, pageId: string, pinned: boolean): Promise<{ space: ISpaceView }>;
  addIdea(input: { text: string; tags: readonly string[] }): Promise<{ idea: IIdeaView }>;
  ideaAction(id: string, action: 'archive' | 'remove' | 'make-goal'): Promise<TIdeaActionAnswer>;
  answerFeed(id: string, action: 'approve' | 'deny' | 'dismiss'): Promise<unknown>;
  /** Answer a question in the feed; the answer is recorded on its case. */
  answerQuestion(
    itemId: string,
    answer: TQuestionAnswer,
  ): Promise<{ item: IFeedItemView; case: ICaseView }>;
  /** Open cases first, then the ones closed last. */
  cases(signal?: AbortSignal): Promise<readonly ICaseView[]>;
  caseThread(id: string, signal?: AbortSignal): Promise<ICaseView>;
  caseConnector(id: string, signal?: AbortSignal): Promise<ICaseConnectorBinding>;
  setCaseConnector(
    id: string,
    connectorId: string | null,
    revision: string,
    signal?: AbortSignal,
  ): Promise<ICaseConnectorBinding>;
  fenceCaseConnector(
    id: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<ICaseConnectorBinding>;
  connectors(signal?: AbortSignal): Promise<IConnectorsListing>;
  connector(
    id: string,
    signal?: AbortSignal,
    refresh?: boolean,
  ): Promise<{ connector: IConnectorView }>;
  connectorInventory(signal?: AbortSignal): Promise<IConnectorsListing>;
  connectorCaseActionScope(
    id: string,
    signal?: AbortSignal,
  ): Promise<{ connector: IConnectorView }>;
  fenceCaseActionRequests(
    signal?: AbortSignal,
  ): Promise<IConnectorsListing & { fenced: readonly string[] }>;
  openConnectorCaseActions(
    id: string,
    signal?: AbortSignal,
  ): Promise<{ connector: IConnectorView }>;
  /** Services to suggest when adding a connector, matching what was typed. */
  connectorCatalog(query: string): Promise<IConnectorCatalogView>;
  addConnector(input: {
    title: string;
    kind: TConnectorKind;
    endpoint: string;
    auth?: TConnectorAuth;
    tokenHeader?: string;
    clientId?: string;
    scopes?: readonly string[];
    authorizationParams?: Readonly<Record<string, string>>;
  }): Promise<{ connector: IConnectorView }>;
  /**
   * Sign in. With OAuth the page sends its own origin and opens the returned address in the person's
   * browser; with a token it sends the token instead. What the person typed (a client secret or a
   * token) goes with this one request and is not kept by the page.
   */
  connectConnector(
    id: string,
    input: { origin?: string; clientSecret?: string; token?: string },
  ): Promise<{ status: IConnectorStatusView }>;
  /**
   * Replace the token a connected service is using with a new one, without disconnecting. The agent
   * tries the new token apart from the one in use and swaps only when the service accepts it; the
   * answer says which, and why not.
   */
  replaceConnectorToken(id: string, token: string): Promise<IReplaceTokenAnswer>;
  disconnectConnector(id: string, forgetPulled?: boolean): Promise<IDisconnectAnswer>;
  removeConnector(id: string, forgetPulled?: boolean): Promise<IDisconnectAnswer>;
  /** How many library claims came from this connector. */
  connectorPulled(id: string): Promise<{ count: number }>;
  /** Keep the connector in sync every so many minutes, or stop with `null`. */
  setConnectorSync(id: string, everyMinutes: number | null): Promise<{ connector: IConnectorView }>;
  /**
   * What the person wants to be asked about for this connector, in their own words; empty text
   * returns it to the default. The agent refuses a text that looks like a secret or is too long.
   */
  setConnectorAttention(id: string, text: string): Promise<{ connector: IConnectorView }>;
  /** The person's decision about one tool; `null` returns it to what the service claims. */
  decideConnectorTool(
    id: string,
    tool: string,
    decision: TToolAccess | null,
  ): Promise<{ connector: IConnectorView }>;
  setConnectorCaseAction(
    id: string,
    tool: string,
    allowed: boolean,
    revision: string,
    signal?: AbortSignal,
  ): Promise<{ connector: IConnectorView }>;
  resetConnectorCaseActions(
    id: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<{ connector: IConnectorView }>;
  fenceConnectorCaseActions(
    id: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<{ connector: IConnectorView }>;
  saveProvider(provider: IProviderSettings): Promise<{ saved: true; restartRequired: boolean }>;
}

export function createPersonalApi(
  fetchImpl: TFetch = (input, init) => fetch(input, init),
): IPersonalApi {
  const call = createCaller(async (method, path, body, signal) => {
    const write = method !== 'GET';
    const response = await fetchImpl(`api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: write ? { 'content-type': 'application/json', [API_WRITE_HEADER]: '1' } : {},
      ...(signal !== undefined && { signal }),
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const parsed = (await response.json().catch(() => null)) as { error?: string } | null;
    if (!response.ok)
      throw new ApiError(response.status, parsed?.error ?? `Request failed (${response.status})`);
    return parsed;
  });
  const forSignal = (signal: AbortSignal | undefined) => (signal === undefined ? {} : { signal });
  const connectorOf = (connectorId: string) => ({ params: { connectorId } });
  const caseActions = (
    connectorId: string,
    input: TCaseActionChange,
    signal: AbortSignal | undefined,
  ) =>
    call(CONNECTOR_ROUTES.changeCaseActions, {
      ...connectorOf(connectorId),
      input,
      ...forSignal(signal),
    });
  return {
    listPages: async () => (await call(KNOWLEDGE_ROUTES.pages, {})).pages,
    getPage: async (pageId) => (await call(KNOWLEDGE_ROUTES.page, { params: { pageId } })).page,
    createPage: (input) => call(KNOWLEDGE_ROUTES.file, { input }),
    addClaim: (pageId, input) => call(KNOWLEDGE_ROUTES.addClaim, { params: { pageId }, input }),
    forgetClaim: (claimId) => call(KNOWLEDGE_ROUTES.forget, { input: { claimId } }),
    forgetPage: (pageId) => call(KNOWLEDGE_ROUTES.forget, { input: { pageId } }),
    log: async () => (await call(KNOWLEDGE_ROUTES.log, {})).entries,
    lint: () => call(KNOWLEDGE_ROUTES.lint, {}),
    search: async (query) => (await call(KNOWLEDGE_ROUTES.search, { input: { q: query } })).results,
    settings: () => call(SETTINGS_ROUTES.read, {}),
    delivery: () => call(DELIVERY_ROUTES.status, {}),
    saveDelivery: (settings) => call(DELIVERY_ROUTES.save, { input: settings }),
    webhook: () => call(DELIVERY_ROUTES.webhook, {}),
    saveWebhook: (input) => call(DELIVERY_ROUTES.saveWebhook, { input }),
    removeWebhook: () => call(DELIVERY_ROUTES.removeWebhook, {}),
    testWebhook: () => call(DELIVERY_ROUTES.testWebhook, {}),
    notifications: (after) =>
      call(DELIVERY_ROUTES.notifications, { input: after === undefined ? {} : { after } }),
    pushStatus: (endpoint) =>
      endpoint === undefined
        ? call(DELIVERY_ROUTES.pushStatus, {})
        : call(DELIVERY_ROUTES.checkPush, { input: { endpoint } }),
    pushKey: () => call(DELIVERY_ROUTES.pushKey, {}),
    subscribePush: (subscription) => call(DELIVERY_ROUTES.subscribe, { input: subscription }),
    unsubscribePush: (endpoint) => call(DELIVERY_ROUTES.unsubscribe, { input: { endpoint } }),
    clearPushSubscriptions: () => call(DELIVERY_ROUTES.clearPush, {}),
    saveProvider: (provider) => call(SETTINGS_ROUTES.saveProvider, { input: provider }),
    goals: async () => (await call(GOAL_ROUTES.list, {})).goals,
    goal: (goalId) => call(GOAL_ROUTES.one, { params: { goalId } }),
    createGoal: (input) => call(GOAL_ROUTES.create, { input }),
    goalAction: (goalId, action) => {
      const route: IRoute<`goals/:goalId/${typeof action}`, undefined, unknown> =
        GOAL_ROUTES[action];
      return call(route, { params: { goalId } });
    },
    feed: async () => (await call(GOAL_ROUTES.feed, {})).items,
    ideas: async (tag) =>
      (await call(IDEA_ROUTES.list, { input: tag === undefined ? {} : { tag } })).ideas,
    addIdea: (input) => call(IDEA_ROUTES.add, { input }),
    spaces: async () => (await call(SPACE_ROUTES.list, {})).spaces,
    saveSpace: ({ id: spaceId, ...input }) =>
      spaceId === undefined
        ? call(SPACE_ROUTES.create, { input })
        : call(SPACE_ROUTES.update, { params: { spaceId }, input }),
    removeSpace: (spaceId) => call(SPACE_ROUTES.remove, { params: { spaceId } }),
    sideChats: async () => (await call(CONVERSATION_ROUTES.list, {})).sideChats,
    recordSideChat: (input) => call(CONVERSATION_ROUTES.add, { input }),
    taskDefinitions: async () => (await call(TASK_ROUTES.definitions, {})).definitions,
    taskOffers: () => call(TASK_ROUTES.offers, {}),
    taskOffer: async (offerId) => (await call(TASK_ROUTES.offer, { params: { offerId } })).offer,
    decideTaskOffer: async (offerId, request) =>
      (await call(TASK_ROUTES.decide, { params: { offerId }, input: request })).offer,
    offerPreferences: () => call(TASK_ROUTES.preferences, {}),
    changeOfferPreferences: (change) => call(TASK_ROUTES.changePreferences, { input: change }),
    startTask: (definitionId, request) =>
      call(TASK_ROUTES.start, { params: { definitionId }, input: request }),
    taskLaunches: async () => (await call(TASK_ROUTES.launches, {})).launches,
    taskLaunch: async (launchId) =>
      (await call(TASK_ROUTES.launch, { params: { launchId } })).launch,
    chooseLaunchAccount: async (launchId, connectorId) =>
      (await call(TASK_ROUTES.account, { params: { launchId }, input: { connectorId } })).launch,
    confirmLaunch: async (launchId, reviewDigest) =>
      (await call(TASK_ROUTES.confirm, { params: { launchId }, input: { reviewDigest } })).launch,
    cancelLaunch: async (launchId) =>
      (await call(TASK_ROUTES.cancel, { params: { launchId }, input: {} })).launch,
    browser: () => call(BROWSER_ROUTES.watch, {}),
    browserScreenshot: async () => (await call(BROWSER_ROUTES.screenshot, {})).screenshot,
    stopBrowser: () => call(BROWSER_ROUTES.stop, {}),
    tabs: async () => (await call(MENU_ROUTES.tabs, {})).tabs,
    saveTabs: (tabs, signal) => call(MENU_ROUTES.save, { input: { tabs }, ...forSignal(signal) }),
    removeSideChat: (chatId) => call(CONVERSATION_ROUTES.remove, { params: { chatId } }),
    pinPage: (spaceId, pageId, pinned) =>
      call(SPACE_ROUTES[pinned ? 'pin' : 'unpin'], { params: { spaceId }, input: { pageId } }),
    ideaAction: (ideaId, action) => {
      const route: IRoute<`ideas/:ideaId/${typeof action}`, undefined, TIdeaActionAnswer> =
        IDEA_ROUTES[action === 'make-goal' ? 'makeGoal' : action];
      return call(route, { params: { ideaId } });
    },
    answerFeed: (itemId, action) => {
      const route: IRoute<`feed/:itemId/${typeof action}`, undefined, unknown> =
        GOAL_ROUTES[action];
      return call(route, { params: { itemId } });
    },
    answerQuestion: (itemId, answer) =>
      call(CASE_ROUTES.answer, { params: { itemId }, input: answer }),
    cases: async (signal) => (await call(CASE_ROUTES.list, forSignal(signal))).cases,
    caseThread: async (caseId, signal) =>
      (await call(CASE_ROUTES.one, { params: { caseId }, ...forSignal(signal) })).case,
    caseConnector: async (caseId, signal) =>
      (await call(CASE_ROUTES.binding, { params: { caseId }, ...forSignal(signal) })).binding,
    setCaseConnector: async (caseId, connectorId, revision, signal) =>
      (
        await call(CASE_ROUTES.bind, {
          params: { caseId },
          input: { connectorId, revision },
          ...forSignal(signal),
        })
      ).binding,
    fenceCaseConnector: async (caseId, revision, signal) =>
      (
        await call(CASE_ROUTES.bind, {
          params: { caseId },
          input: { fence: true, revision },
          ...forSignal(signal),
        })
      ).binding,
    connectors: (signal) => call(CONNECTOR_ROUTES.list, forSignal(signal)),
    connectorCatalog: (query) => call(CONNECTOR_ROUTES.catalog, { input: { query } }),
    addConnector: (input) => call(CONNECTOR_ROUTES.create, { input }),
    connectConnector: (connectorId, { origin, clientSecret, token }) =>
      call(CONNECTOR_ROUTES.connect, {
        ...connectorOf(connectorId),
        input: {
          ...(origin !== undefined && { origin }),
          ...(clientSecret !== undefined && clientSecret !== '' && { clientSecret }),
          ...(token !== undefined && token !== '' && { token }),
        },
      }),
    replaceConnectorToken: (connectorId, token) =>
      call(CONNECTOR_ROUTES.token, { ...connectorOf(connectorId), input: { token } }),
    disconnectConnector: (connectorId, forgetPulled = false) =>
      call(CONNECTOR_ROUTES.disconnect, {
        ...connectorOf(connectorId),
        input: { forgetPulled },
      }),
    removeConnector: (connectorId, forgetPulled = false) =>
      call(CONNECTOR_ROUTES.remove, { ...connectorOf(connectorId), input: { forgetPulled } }),
    connectorPulled: (connectorId) => call(CONNECTOR_ROUTES.pulled, connectorOf(connectorId)),
    connector: (connectorId, signal, refresh = false) =>
      call(CONNECTOR_ROUTES.one, {
        ...connectorOf(connectorId),
        input: refresh ? { refresh: '1' } : {},
        ...forSignal(signal),
      }),
    connectorInventory: (signal) => call(CONNECTOR_ROUTES.caseActionSummary, forSignal(signal)),
    connectorCaseActionScope: (connectorId, signal) =>
      call(CONNECTOR_ROUTES.caseActions, {
        ...connectorOf(connectorId),
        ...forSignal(signal),
      }),
    setConnectorSync: (connectorId, everyMinutes) =>
      call(CONNECTOR_ROUTES.sync, { ...connectorOf(connectorId), input: { everyMinutes } }),
    setConnectorAttention: (connectorId, text) =>
      call(CONNECTOR_ROUTES.attention, { ...connectorOf(connectorId), input: { text } }),
    decideConnectorTool: (connectorId, tool, decision) =>
      call(CONNECTOR_ROUTES.decide, { params: { connectorId, tool }, input: { decision } }),
    setConnectorCaseAction: (connectorId, tool, allowed, revision, signal) =>
      caseActions(connectorId, { tool, allowed, revision }, signal),
    resetConnectorCaseActions: (connectorId, revision, signal) =>
      caseActions(connectorId, { reset: true, revision }, signal),
    fenceCaseActionRequests: (signal) =>
      call(CONNECTOR_ROUTES.fence, { input: {}, ...forSignal(signal) }),
    openConnectorCaseActions: (connectorId, signal) =>
      caseActions(connectorId, { open: true }, signal),
    fenceConnectorCaseActions: (connectorId, revision, signal) =>
      caseActions(connectorId, { fence: revision }, signal),
  };
}
