/**
 * The task catalog's routes: the tasks the person can browse with whether each can run, the offers made
 * to them, the routes that start a task or move one that waits, the one that sets an offer aside,
 * snoozes it or brings it back, and the one that holds the person's preferences about offers. None of
 * them can accept an offer on its own: that happens by the task starting. What every route answers
 * holds no path of this machine and no value of a connector.
 */
import { answers, get, post, put, takes } from '../base/contract/route.js';

export interface ITaskInputView {
  readonly name: string;
  readonly label: string;
  readonly kind: 'text' | 'choice' | 'number';
  readonly required: boolean;
  readonly default?: string | number;
  readonly choices?: readonly string[];
}

/** One thing the person does to get a task ready, as the agent names it. */
export type TTaskSetupStepView =
  | {
      readonly type: 'connect';
      readonly kind: 'mail' | 'calendar' | 'files' | 'chat' | 'notes' | 'other';
    }
  | {
      readonly type: 'choose-account';
      readonly accounts: readonly { readonly id: string; readonly title: string }[];
    }
  | {
      readonly type: 'allow-tool';
      readonly connectorId: string;
      readonly connectorTitle: string;
      readonly tool: string;
      /** `write` for a tool that changes something, which the person decides for themselves. */
      readonly decision: 'read' | 'write';
    }
  | { readonly type: 'reconnect'; readonly connectorId: string; readonly connectorTitle: string };

/**
 * What the agent says about whether a task can run now: ready, with the kinds of access it would use;
 * needing setup, with the steps left; or unavailable, with why. The page shows it and decides nothing.
 */
export type TTaskReadinessView =
  | { readonly state: 'ready'; readonly accesses: readonly string[] }
  | { readonly state: 'needs-setup'; readonly steps: readonly TTaskSetupStepView[] }
  | { readonly state: 'unavailable'; readonly reason: string };

/** A task the person can browse, as the agent describes it. */
export interface ITaskDefinitionView {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly category: string;
  readonly expectedResult: string;
  readonly inputs: readonly ITaskInputView[];
  /** Operations such as `mail.search`; the page puts them in plain words. */
  readonly capabilities: readonly string[];
  readonly effectCeiling: 'read-only' | 'draft' | 'approval-required-write';
  readonly completionEvidence: {
    readonly kind: 'source-readback' | 'receipt' | 'owner-confirmation';
    readonly description: string;
  };
  readonly readiness: TTaskReadinessView;
  /** Whether the agent has a way to start this task at all; a task that needs setup and is startable waits for it. */
  readonly startable: boolean;
}

/** Where an offer's reason was read: a connected service, or a page of the person's library. */
export interface ITaskOfferEvidenceView {
  readonly kind: 'connector' | 'library';
  /** The service the item was read from; present for, and only for, a connector. */
  readonly connectorId?: string;
  /** The title the person gave the service. */
  readonly connectorTitle?: string;
  /** The agent's own reference to the item: plain text, which a source may have shaped. */
  readonly sourceItemId: string;
  readonly observedAt: string;
}

/** What an offer's decision reads as; the person can set one aside, snooze it or bring it back. */
export type TTaskOfferDecision =
  'open' | 'snoozed' | 'dismissed' | 'accepted' | 'expired' | 'superseded';

/**
 * A reason a task may be worth doing now. Every text in it came from a source, so it is plain text.
 * `readiness` is the agent's word on the task now, and is present only on an offer that is open.
 */
export interface ITaskOfferView {
  readonly id: string;
  readonly definitionId: string;
  readonly definitionRevision: number;
  /** Absent when the task this offer names has left the catalog. */
  readonly definitionTitle?: string;
  readonly withdrawn: boolean;
  readonly source: 'built-in' | 'owner' | 'agent';
  readonly reason: string;
  /** What the source says, as a short factual statement. */
  readonly basis?: string;
  readonly contextRefs: readonly { readonly kind: string; readonly id: string }[];
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly decision: TTaskOfferDecision;
  /** Suggested values for the task's inputs, which the person reads and changes. */
  readonly prefilled?: Readonly<Record<string, string>>;
  readonly evidence?: ITaskOfferEvidenceView;
  /** Present on a snoozed offer: when it comes back. */
  readonly snoozedUntil?: string;
  /** Present on an offer that was started: the launch it made. */
  readonly launchId?: string;
  readonly readiness?: TTaskReadinessView;
}

export interface ITaskOffersView {
  /** The offers the person may act on, and the ones already started. */
  readonly offers: readonly ITaskOfferView[];
  /** The offers the person dismissed or snoozed, which can be brought back. */
  readonly setAside: readonly ITaskOfferView[];
  /** What the agent could not read from what it saved, in words with no path. */
  readonly issues: readonly string[];
}

/** What the person decides about an offer; accepting is the task being started, never a decision. */
export type TTaskOfferDecisionRequest =
  | { readonly decision: 'dismissed' | 'open' }
  | { readonly decision: 'snoozed'; readonly snoozedUntil: string };

/** What a decision answers: the offer as it stands. */
export interface ITaskOfferDecisionView {
  readonly id: string;
  readonly decision: TTaskOfferDecision;
  readonly snoozedUntil?: string;
}

export type TOfferDelivery = 'feed' | 'notify' | 'digest';

/** What the person chose about suggestions; topics are task categories, sources are `library` or a connector's id. */
export interface IOfferPreferencesView {
  readonly enabled: boolean;
  readonly delivery: TOfferDelivery;
  /** When not empty, only suggestions for these topics. */
  readonly topics: readonly string[];
  readonly mutedTopics: readonly string[];
  readonly mutedSources: readonly string[];
}

/** The preferences as they read now; `issue` is set when the saved words could not be read, which reads as off. */
export interface IOfferPreferencesAnswer {
  readonly preferences: IOfferPreferencesView;
  readonly issue?: string;
}

/** One access a task would run on, as the agent recorded it: plain words, never a credential. */
export interface ITaskAccessView {
  readonly capability: string;
  readonly adapter: 'local-browser' | 'connector';
  /** The connector's id; absent for the agent's own browser. */
  readonly account?: string;
  readonly tool?: string;
  readonly effect: 'read-only' | 'draft' | 'approval-required-write';
  /** What may be passed to it, in a line the person reads before starting. */
  readonly argumentBoundary: string;
}

/** A request to start a task, kept by the agent before any goal exists. */
export interface ITaskLaunchView {
  readonly id: string;
  readonly definitionId: string;
  readonly definitionRevision: number;
  readonly status: 'setup' | 'review' | 'reserved' | 'launched' | 'failed' | 'cancelled';
  readonly goalId?: string;
  /** While the request is in review: the access it would run on, which the person confirms by its digest. */
  readonly proposed?: readonly ITaskAccessView[];
  readonly reviewDigest?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Where a launch stands: waiting for setup or for a look before it has a goal, starting, running or
 * waiting for the person while its goal is active, and then
 * how the agent decided it ended from what it recorded. Only `verified` says the work was checked;
 * `unverified` says the run ended and nothing recorded confirms it.
 */
export type TTaskProgress =
  | 'setup'
  | 'review'
  | 'starting'
  | 'running'
  | 'waiting'
  | 'verified'
  | 'unverified'
  | 'failed'
  | 'cancelled';

/** What the agent's own browser returned to the run: where it was asked to go, where it ended up, and a short excerpt. */
export interface ITaskEvidenceView {
  readonly kind: 'page-read';
  readonly tool: 'open' | 'view';
  readonly requested?: string;
  readonly address: string;
  readonly chars: number;
  readonly digest: string;
  /** Plain text from the page: shown as the text it is. */
  readonly excerpt?: string;
  readonly at: string;
}

/** A launch with where it stands, as the agent reads it back. Every text in it is plain text. */
export interface ITaskLaunchStatusView extends ITaskLaunchView {
  readonly progress: TTaskProgress;
  /** While the request waits for setup: what is left to do. */
  readonly steps?: readonly TTaskSetupStepView[];
  /** The agent's own words for why it stands there. */
  readonly reason: string;
  /** The run's report: the model's own account, never proof. */
  readonly report?: string;
  readonly evidence: readonly ITaskEvidenceView[];
  readonly decidedAt?: string;
}

/** What starting a task answers: the launch, and the goal made for it; a request that waits has no goal yet. */
export interface ITaskStartAnswer {
  readonly launch: ITaskLaunchView;
  readonly goalId?: string;
}

/** The values the person gave a task, by the input's name. */
export type TTaskStartValues = Readonly<Record<string, string | number>>;

/** What starting a task takes: one key is one request, so sending the same key again answers the same launch. */
export interface ITaskStartInput {
  readonly idempotencyKey: string;
  readonly inputs: TTaskStartValues;
  readonly offerId?: string;
}

export interface ITaskAccountInput {
  readonly connectorId: string;
}

export interface ITaskConfirmInput {
  readonly reviewDigest: string;
}

export const TASK_ROUTES = {
  definitions: get(
    'tasks/definitions',
    answers<{ readonly definitions: readonly ITaskDefinitionView[] }>(),
  ),
  start: post(
    'tasks/definitions/:definitionId/start',
    answers<ITaskStartAnswer>(),
    takes<ITaskStartInput>(),
    // A request that waits for setup or a look is accepted, not started; a task started now is made
    // (201) or was made by an earlier request with the same key (200).
    { needsAgent: true, finishBeforeStop: true, successes: [200, 201, 202] },
  ),
  offers: get('tasks/offers', answers<ITaskOffersView>()),
  offer: get('tasks/offers/:offerId', answers<{ readonly offer: ITaskOfferView }>()),
  decide: post(
    'tasks/offers/:offerId/decision',
    answers<{ readonly offer: ITaskOfferDecisionView }>(),
    takes<TTaskOfferDecisionRequest>(),
  ),
  preferences: get('tasks/offer-preferences', answers<IOfferPreferencesAnswer>()),
  changePreferences: put(
    'tasks/offer-preferences',
    answers<IOfferPreferencesAnswer>(),
    takes<Partial<IOfferPreferencesView>>(),
  ),
  launches: get(
    'tasks/launches',
    answers<{ readonly launches: readonly ITaskLaunchStatusView[] }>(),
  ),
  launch: get('tasks/launches/:launchId', answers<{ readonly launch: ITaskLaunchStatusView }>()),
  account: post(
    'tasks/launches/:launchId/account',
    answers<{ readonly launch: ITaskLaunchStatusView }>(),
    takes<ITaskAccountInput>(),
  ),
  confirm: post(
    'tasks/launches/:launchId/confirm',
    answers<{ readonly launch: ITaskLaunchStatusView }>(),
    takes<ITaskConfirmInput>(),
  ),
  cancel: post(
    'tasks/launches/:launchId/cancel',
    answers<{ readonly launch: ITaskLaunchStatusView }>(),
    takes<Record<string, never>>(),
  ),
};
