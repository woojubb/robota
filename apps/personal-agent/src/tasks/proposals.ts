/**
 * The one door an agent's proposal goes through to become an offer. A proposal is judged by the host's
 * gate before anything is kept, with the same readers and the same preferences the shelf shows offers by:
 * with suggestions off, or a topic or source muted, nothing is proposed.
 *
 * A new offer, once and only once and only when its task is ready, may also be handed to the shared
 * delivery, which decides under the person's limits whether it is pushed, held for the digest or left
 * alone; that decision is recorded apart from what the person did with the offer. What an offer says is
 * text from a source and stays text, and only the task's own title is sent.
 */
import { createOfferTools } from './offers/tools.js';

import { TaskCatalogRefusedError } from './catalog/fields.js';
import { createMemoryDeliveryLog } from './offers/delivery-log.js';
import { judgeProposal } from './offers/gate.js';
import { offerInstructions } from './offers/instructions.js';
import { sourceOf, whyHeldBack } from './offers/preferences.js';
import { readersForOneLook } from './shelf.js';

import type { FunctionTool } from '@robota-sdk/agent-core';
import type { IOfferDeliveryInput } from '../delivery/question-delivery.js';
import type { IOfferProposer, TOfferProposal } from './offers/port.js';
import type { TDelivery } from '../delivery/types.js';
import type { ITaskCatalog } from './catalog/catalog.js';
import type { IOffer, ITaskDefinitionListing } from './catalog/types.js';
import type {
  IOfferDeliveryLog,
  IOfferDeliveryRecord,
  TDeliveryReason,
} from './offers/delivery-log.js';
import type { TDigest } from '../base/host/host.js';
import type { IProposalContext } from './offers/gate.js';
import type { IOfferPreferenceStore, IOfferPreferences } from './offers/preferences.js';
import type { IOfferReaders } from './shelf.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface IOfferProposals {
  /**
   * The port the agent's tool hands a proposal to. With `perRun`, the proposer keeps that run's own
   * count and stops it at the run's bound; without, only the day's bound applies.
   */
  proposer(options?: { readonly perRun?: boolean }): IOfferProposer;
  /** The proposal tool for one run, with that run's own bounds, to stand in for the agent's own. */
  runTools(): FunctionTool[];
  /** What a run that may propose is told about the tasks it can propose, from the host's own list. */
  instructions(): Promise<string>;
  /** What became of a new offer as far as telling the person goes; absent when nothing was decided. */
  deliveryOf(id: string): IOfferDeliveryRecord | undefined;
}

export interface IOfferProposalsOptions {
  /** The host's digest, which keys an offer by the matter it is about. */
  readonly digest: TDigest;
  readonly catalog: ITaskCatalog;
  readonly readers: IOfferReaders;
  /** The checks Start makes on a value, for the values an offer suggests. */
  readonly checkInputs: IProposalContext['checkInputs'];
  /** The person's words about offers, the same ones the shelf is held to. */
  readonly preferences: IOfferPreferenceStore;
  /** What was decided about telling the person of each new offer; without it, kept in memory. */
  readonly deliveryLog?: IOfferDeliveryLog;
  /** The shared delivery's door for an offer; without it, offers are only ever shown on the page. */
  readonly deliver?: (input: IOfferDeliveryInput) => Promise<TDelivery>;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export function createOfferProposals(options: IOfferProposalsOptions): IOfferProposals {
  const { catalog, preferences: preferenceStore } = options;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => `offer-${crypto.randomUUID().replaceAll('-', '')}`);
  const deliveryLog = options.deliveryLog ?? createMemoryDeliveryLog();
  /** One proposal at a time, so the day's count and the store never disagree about what came first. */
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work);
    tail = run.catch(() => undefined);
    return run;
  };

  /** What a proposal answers, and what is left to do for it once proposals are no longer held in line. */
  interface IProposed {
    readonly answer: TOfferProposal;
    readonly after?: () => Promise<void>;
  }

  const propose = async (
    raw: unknown,
    run: { attempts: number; accepted: number } | undefined,
  ): Promise<IProposed> => {
    if (run !== undefined) run.attempts += 1;
    const { preferences } = preferenceStore.read();
    if (!preferences.enabled)
      return {
        answer: {
          status: 'rejected',
          reason: 'The person turned suggestions off. Stop proposing.',
        },
      };
    const at = now();
    const listing = catalog.listDefinitions();
    const { offers } = await catalog.listOffers();
    const since = at.getTime() - DAY_MS;
    const verdict = await judgeProposal(raw, {
      digest: options.digest,
      now: at,
      readers: readersForOneLook(options.readers, catalog, () => listing),
      checkInputs: options.checkInputs,
      counts: {
        attemptsInRun: run?.attempts ?? 0,
        acceptedInRun: run?.accepted ?? 0,
        newToday: offers.filter(
          (offer) => offer.source === 'agent' && Date.parse(offer.createdAt) > since,
        ).length,
      },
      newId,
    });
    if (!verdict.ok) return { answer: { status: 'rejected', reason: verdict.reason } };
    const definition = (await listing).find((entry) => entry.id === verdict.offer.definitionId);
    const held = whyHeldBack(preferences, {
      category: definition?.category,
      source: sourceOf(verdict.offer),
    });
    if (held !== undefined)
      return {
        answer: { status: 'rejected', reason: `${held} The person does not want this proposed.` },
      };
    // Only an offer no one had made before is told of; a repeat observation never is.
    const fresh = (await catalog.findOffer(verdict.offer.dedupeKey)) === undefined;
    try {
      const stored = await catalog.submitOffer(verdict.offer);
      if (run !== undefined) run.accepted += 1;
      return {
        answer: { status: 'accepted', offerId: stored.id },
        ...(fresh && { after: () => deliverNew(stored, definition, preferences) }),
      };
    } catch (error) {
      if (error instanceof TaskCatalogRefusedError)
        return { answer: { status: 'rejected', reason: error.message } };
      throw error;
    }
  };

  /**
   * Hand a new offer to the shared delivery as the person chose, once. The decision is kept whatever it is,
   * and an offer that has a decision already is never handed over again. Telling the person is never
   * what the proposal depends on: a failure here leaves the offer where every offer is, on the page.
   */
  const deliverNew = async (
    offer: IOffer,
    definition: ITaskDefinitionListing | undefined,
    preferences: IOfferPreferences,
  ): Promise<void> => {
    try {
      if (deliveryLog.find(offer.id) !== undefined) return;
      const decide = (decision: TDelivery, reason: TDeliveryReason): void =>
        deliveryLog.record({ offerId: offer.id, decision, reason, at: now().toISOString() });
      if (preferences.delivery === 'feed') return decide('feed', 'chosen');
      if (options.deliver === undefined) return;
      if (definition?.readiness.state !== 'ready') return decide('feed', 'not-ready');
      try {
        const decision = await options.deliver({
          offerId: offer.id,
          // The task's own title, which the host wrote; nothing the source or the agent said.
          title: definition.title,
          sourceKey: `source:${sourceOf(offer) ?? offer.id}`,
          mode: preferences.delivery,
        });
        decide(
          decision,
          decision === 'notify'
            ? 'pushed'
            : decision === 'digest'
              ? 'held-for-digest'
              : 'not-pushed',
        );
      } catch {
        // allow-fallback: telling the person is extra; the offer is on the page whether or not it was pushed.
        decide('feed', 'failed');
      }
    } catch {
      // allow-fallback: so is keeping the decision; it never fails the proposal that made the offer.
    }
  };

  const proposer = (settings: { readonly perRun?: boolean } = {}): IOfferProposer => {
    const run = settings.perRun === true ? { attempts: 0, accepted: 0 } : undefined;
    return {
      propose: async (candidate) => {
        const proposed = await inOrder(() => propose(candidate, run));
        await proposed.after?.();
        return proposed.answer;
      },
    };
  };

  return {
    proposer,
    runTools: () => createOfferTools(proposer({ perRun: true })),
    instructions: async () => offerInstructions(await catalog.listDefinitions()),
    deliveryOf: (id) => deliveryLog.find(id),
  };
}
