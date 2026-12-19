/**
 * The launch intent: the person's one request to run an exact revision of a task with exact inputs.
 * It is kept before any goal exists, so a retry, a second tab or a restart finds the same request and
 * the one goal made for it. It holds what the request rested on (the revision, the values and the
 * bindings the host issued) as plain data, and never a credential.
 */
import { RefusedError } from '../../base/kernel/refused.js';

import type { TBindingAdapter } from '../catalog/bindings.js';
import type { TEffectCeiling, TOutcomeState, TReadiness, TSetupStep } from '../catalog/types.js';

/**
 * `setup` and `review` are the two ways a request waits before any goal exists: for the person to
 * finish setting the task up, and for the person to look at access they have not seen. `reserved` is
 * the request about to make its goal.
 */
export const LAUNCH_STATUSES = [
  'setup',
  'review',
  'reserved',
  'launched',
  'failed',
  'cancelled',
] as const;
export type TLaunchStatus = (typeof LAUNCH_STATUSES)[number];

/** Where a launch stands for the person: the live states while its goal is active, else how it ended. */
export type TLaunchProgress =
  'setup' | 'review' | 'starting' | 'running' | 'waiting' | TOutcomeState;

/** The values a task asked for, by input name: plain text or numbers, bounded. */
export type TLaunchInputs = Readonly<Record<string, string | number>>;

/** One binding the host issued for the request, as the data it was: nothing secret and nothing a service said. */
export interface ILaunchBinding {
  readonly capability: string;
  readonly adapter: TBindingAdapter;
  readonly account?: string;
  readonly tool?: string;
  readonly effect: TEffectCeiling;
  readonly argumentBoundary: string;
}

/**
 * How the request began: the person pressing Start on a task's own card, or on an offer, which then
 * names that offer so its outcome can be recorded beside it.
 */
export type TLaunchOrigin =
  { readonly kind: 'manual' } | { readonly kind: 'offer'; readonly offerId: string };

export interface ILaunchFailure {
  /** `stale`: what the request rested on changed before a goal was made. `goal`: the goal could not be made. */
  readonly kind: 'stale' | 'goal';
  /** Plain words for the person; never a path or a service's own text. */
  readonly message: string;
}

/**
 * What the host recorded when its own browser returned a page to a run: the address asked for and the
 * address the page was at, how much text came back, a digest of it, and when. Only the host's browser
 * port makes one, so nothing a model writes or a page says can. The page's text is not kept beyond a
 * short plain excerpt for the person to see.
 */
export interface IEvidenceReceipt {
  readonly kind: 'page-read';
  /** Which of the browser's two reading tools returned the page. */
  readonly tool: 'open' | 'view';
  /** The address the run asked to open; only for `open`. */
  readonly requested?: string;
  /** The address the browser reported the page was at, which differs from `requested` after a redirect. */
  readonly address: string;
  /** How many characters of text came back, ignoring blank space; none means nothing was readable. */
  readonly chars: number;
  /** SHA-256 of the text that came back. */
  readonly digest: string;
  /** The start of the text as plain words, left out when it looks like it carries a secret. */
  readonly excerpt?: string;
  readonly at: string;
}

/** Why the host's browser kept a run from a page; each is one of the three ways a call can miss the page that was named. */
export const REFUSAL_REASONS = ['unnamed', 'landed-elsewhere', 'not-opened'] as const;
export type TRefusalReason = (typeof REFUSAL_REASONS)[number];

/**
 * What the host recorded when its browser kept a run from a page: an address nobody named was asked for
 * (`unnamed`), the page that was opened or looked at turned out to be somewhere else and was withheld
 * (`landed-elsewhere`), or the run looked at a page it had not opened (`not-opened`). It is not evidence
 * of anything read: it only says what the run tried. It keeps no text of any page.
 */
export interface IPageRefusal {
  readonly kind: 'page-refused';
  /** Which of the browser's two reading tools was refused. */
  readonly tool: 'open' | 'view';
  readonly reason: TRefusalReason;
  /** The address the run asked to open, as the host keeps an address; absent when it could not be kept. */
  readonly requested?: string;
  /** The address the page was at, for a page that was withheld; absent when it could not be kept. */
  readonly address?: string;
  readonly at: string;
}

/** A receipt as kept while its launch waits for an outcome: tied to the run that made it. */
export interface IRunReceipt extends IEvidenceReceipt {
  readonly runId: string;
}

/** A refusal as kept while its launch waits for an outcome: tied to the run it was made for. */
export interface IRunRefusal extends IPageRefusal {
  readonly runId: string;
}

/** What the host's browser made for a run: a page it returned, or a refusal to. */
export type TBrowserReceipt = IEvidenceReceipt | IPageRefusal;

/** What is kept for a run while its launch waits for an outcome. */
export type TKeptReceipt = IRunReceipt | IRunRefusal;

/** How a launched task ended. It is decided once, when its goal ended, and never changes. */
export interface ILaunchOutcome {
  readonly state: TOutcomeState;
  /** Plain words for the person; fixed by the host. */
  readonly reason: string;
  /** What the run read, the reads that match what the task promised first. */
  readonly evidence: readonly IEvidenceReceipt[];
  readonly decidedAt: string;
  /** The run it was decided from; absent when no run was left to read. */
  readonly runId?: string;
  /**
   * That run's report as plain text, bounded: the model's own account, kept with the outcome so the
   * person is shown the report that was judged even after the goal is rerun or removed. Never proof.
   */
  readonly report?: string;
}

export interface ILaunchIntent {
  readonly id: string;
  /** The client's key for this request: one key, one launch. */
  readonly idempotencyKey: string;
  /** What the request asked for, as the client sent it, so the same key with other values is caught. */
  readonly requestDigest: string;
  readonly definitionId: string;
  readonly definitionRevision: number;
  /** A fingerprint of the definition as it was when the request was made. */
  readonly definitionDigest: string;
  /** The values the goal is made from, after checks and defaults. */
  readonly inputs: TLaunchInputs;
  readonly bindings: readonly ILaunchBinding[];
  readonly origin: TLaunchOrigin;
  readonly status: TLaunchStatus;
  /** The connectors the person saw named when they pressed Start: in a step still to do or in an access. */
  readonly namedAccounts?: readonly string[];
  /** The connectors the person chose for the task, by id. */
  readonly chosenAccounts?: readonly string[];
  /** Set once the access recorded at Start went missing or changed; it never clears, so only a look can start the request. */
  readonly authorityChanged?: true;
  /** While in review: the access the task would now run on, which the person confirms by its digest. */
  readonly proposed?: readonly ILaunchBinding[];
  /** While in review: the digest of `proposed`. */
  readonly reviewDigest?: string;
  /** When the request was reserved to make its goal; the resume window counts from here. */
  readonly reservedAt?: string;
  /** Present once launched, and only then. */
  readonly goalId?: string;
  /** Present when failed, and only then. */
  readonly failure?: ILaunchFailure;
  /** What the host's browser returned to the goal's runs, or refused them, kept only until the outcome is decided. */
  readonly receipts?: readonly TKeptReceipt[];
  /** Present once the goal ended and the host decided, and only on a launched intent. */
  readonly outcome?: ILaunchOutcome;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** An intent as the person's page reads it: without the client's key, the digest of the request, or the host's own bookkeeping. */
export type ILaunchView = Omit<
  ILaunchIntent,
  'idempotencyKey' | 'requestDigest' | 'receipts' | 'outcome'
>;

/** A launch with where it stands: what the person is shown for it, read-only. */
export interface ILaunchStatusView extends ILaunchView {
  readonly progress: TLaunchProgress;
  /** While the request waits for setup: what is left to do, as the host works it out now. */
  readonly steps?: readonly TSetupStep[];
  /** Plain words from the host on why it stands there. */
  readonly reason: string;
  /** The deciding run's report as plain text, bounded: the model's account, never proof. */
  readonly report?: string;
  readonly evidence: readonly IEvidenceReceipt[];
  readonly decidedAt?: string;
}

export interface ILaunchStarted {
  readonly launch: ILaunchView;
  /** Absent while the request waits for setup or a look: no goal exists until it starts. */
  readonly goalId?: string;
  /** False when the request had been made before and this answer is its earlier outcome again. */
  readonly created: boolean;
}

/** The ways a start is refused; the API gives each its own status. */
export type TLaunchRefusal =
  'invalid' | 'too-large' | 'unknown' | 'conflict' | 'not-ready' | 'stale' | 'failed';

/** The status a refusal of a start answers with, and the extra the page needs to explain it. */
function launchRefusalAnswer(
  kind: TLaunchRefusal,
  detail: { readonly readiness?: TReadiness; readonly launch?: ILaunchView },
): { readonly status: number; readonly extra: Readonly<Record<string, unknown>> } {
  const { readiness, launch } = detail;
  switch (kind) {
    case 'invalid':
      return { status: 400, extra: {} };
    case 'too-large':
      return { status: 413, extra: {} };
    case 'unknown':
      return { status: 404, extra: {} };
    case 'conflict':
      return { status: 409, extra: launch !== undefined ? { launch } : {} };
    case 'not-ready':
      return { status: 422, extra: readiness !== undefined ? { readiness } : {} };
    case 'stale':
      return { status: 422, extra: launch !== undefined ? { launch } : {} };
    case 'failed':
      return { status: 500, extra: launch !== undefined ? { launch } : {} };
  }
}

export class LaunchRefusedError extends RefusedError {
  constructor(
    readonly kind: TLaunchRefusal,
    message: string,
    readonly detail: {
      readonly readiness?: TReadiness;
      readonly launch?: ILaunchView;
    } = {},
  ) {
    const { status, extra } = launchRefusalAnswer(kind, detail);
    super(message, status, extra);
    this.name = 'LaunchRefusedError';
  }
}
