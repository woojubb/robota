/**
 * The offers the person is shown, judged whole every time they are looked at: an offer is on the shelf
 * while it is open and has not lapsed, the person's preferences allow it and the host's gate still passes
 * it, since the source, the service or the installed task may have changed since it was made. The person
 * can set an offer aside, snooze it or bring it back; an offer is accepted only by the task being started
 * from it, which the launch records here after asking whether it may start.
 *
 * Offers are shown on the page the person opens, and an offer that fails its gate is simply not shown.
 * The person's own preferences come before the gate: with suggestions off, or a topic or source muted,
 * nothing is shown or started. What an offer says is text from a source and stays text.
 */
import { RefusedError } from '../base/kernel/refused.js';

import {
  TaskCatalogRefusedError,
  asRecord,
  isoTime,
  oneOf,
  rejectUnknownKeys,
} from './catalog/fields.js';
import { whyNotOffered } from './offers/gate.js';
import { changePreferences, sourceOf, whyHeldBack } from './offers/preferences.js';

import type { ITaskCatalog } from './catalog/catalog.js';
import type { ILaunchOffers } from './launch/coordinator.js';
import type { IOfferView, TOfferDecision } from './catalog/types.js';
import type { IGateReaders, TSourceStanding } from './offers/gate.js';
import type {
  IOfferPreferenceStore,
  IOfferPreferences,
  IOfferPreferencesRead,
} from './offers/preferences.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far ahead a snooze may reach. */
export const SNOOZE_MAX_MS = 30 * DAY_MS;

/** The decisions the person may send; accepting is the start of the task, and nothing the person sends. */
const PERSON_DECISIONS = ['dismissed', 'snoozed', 'open'] as const;

/** From which state each decision may be asked, as the offer reads now. */
const MAY_MOVE_FROM: Readonly<
  Record<(typeof PERSON_DECISIONS)[number], readonly TOfferDecision[]>
> = {
  dismissed: ['open', 'snoozed', 'dismissed'],
  snoozed: ['open', 'snoozed'],
  open: ['dismissed', 'snoozed', 'open'],
};

const NOT_OPEN: Readonly<Partial<Record<TOfferDecision, string>>> = {
  snoozed: 'You set this offer aside until later. Bring it back to start it.',
  dismissed: 'You dismissed this offer. Bring it back to start it.',
  accepted: 'This offer was already started.',
  expired: 'This offer has expired.',
  superseded: 'A newer offer replaced this one.',
};

export class OfferRefusedError extends RefusedError {
  constructor(
    readonly kind: 'invalid' | 'unknown' | 'conflict',
    message: string,
  ) {
    super(message, kind === 'unknown' ? 404 : kind === 'conflict' ? 409 : 400);
    this.name = 'OfferRefusedError';
  }
}

/** What an offer rests on, as the host can look at it again whenever an offer is judged. */
export interface IOfferReaders {
  connector(id: string): Promise<TSourceStanding>;
  connectorTitle(id: string): Promise<string | undefined>;
  libraryPage(id: string): Promise<boolean>;
  openCase(connectorId: string | undefined, sourceItemId: string): Promise<boolean>;
}

/** The gate's readers for one piece of work: what is asked twice in it is read once. */
export function readersForOneLook(
  readers: IOfferReaders,
  catalog: Pick<ITaskCatalog, 'findOffer'>,
  definitions: IGateReaders['definitions'],
): IGateReaders {
  const standing = new Map<string, Promise<TSourceStanding>>();
  return {
    definitions,
    connector: (id) => {
      const known = standing.get(id) ?? readers.connector(id);
      standing.set(id, known);
      return known;
    },
    libraryPage: readers.libraryPage,
    openCase: readers.openCase,
    offerFor: (key) => catalog.findOffer(key),
  };
}

/** What the page is shown: the offers it may act on, and the ones the person set aside and can bring back. */
export interface IOffersShown {
  readonly offers: readonly IOfferView[];
  readonly setAside: readonly IOfferView[];
  readonly issues: readonly string[];
}

export interface IOfferShelf {
  /** The offers to show, which also records that they were shown. */
  list(): Promise<IOffersShown>;
  /** Whether an offer is open and still shown to the person now; looking records nothing. */
  stillOffered(id: string): Promise<boolean>;
  /** One offer the person may act on, recording that it was opened; absent when it is not one. */
  open(id: string): Promise<IOfferView | undefined>;
  /** Dismiss, snooze or bring back an offer. The body is checked strictly; an offer is never accepted this way. */
  decide(
    id: string,
    body: unknown,
  ): Promise<{
    readonly id: string;
    readonly decision: TOfferDecision;
    readonly snoozedUntil?: string;
  }>;
  /** What the person chose about offers, as it reads now; unreadable words read as off, with the issue. */
  preferences(): IOfferPreferencesRead;
  /** Change what the person chose: only what the body names, refused whole when any part is not valid. */
  changePreferences(body: unknown): IOfferPreferences;
  /** What a launch asks of its offer, and tells it. */
  readonly launch: ILaunchOffers;
}

export interface IOfferShelfOptions {
  readonly catalog: ITaskCatalog;
  readonly readers: IOfferReaders;
  /** The person's words about offers, the same ones a proposal is held to. */
  readonly preferences: IOfferPreferenceStore;
  readonly now?: () => Date;
}

export function createOfferShelf(options: IOfferShelfOptions): IOfferShelf {
  const { catalog, preferences: preferenceStore } = options;
  const now = options.now ?? (() => new Date());

  /**
   * The offers as the person may see them, each judged by the gate again now: open ones that still
   * pass, started ones until they lapse, and the ones set aside. An offer the gate holds back, or whose
   * time is over, is not shown.
   */
  const assemble = async (): Promise<IOffersShown> => {
    const at = now();
    const listing = await catalog.listDefinitions();
    const readers = readersForOneLook(options.readers, catalog, async () => listing);
    const { offers, issues: kept } = await catalog.listOffers();
    const { preferences, issue } = preferenceStore.read();
    const issues = issue === undefined ? kept : [...kept, issue];
    const titles = new Map<string, Promise<string | undefined>>();
    const titleOf = (id: string): Promise<string | undefined> => {
      const known = titles.get(id) ?? options.readers.connectorTitle(id);
      titles.set(id, known);
      return known;
    };
    const decorate = async (offer: IOfferView, ready: boolean): Promise<IOfferView> => {
      const connectorTitle =
        offer.evidence?.connectorId === undefined
          ? undefined
          : await titleOf(offer.evidence.connectorId);
      const readiness = ready
        ? listing.find((entry) => entry.id === offer.definitionId)?.readiness
        : undefined;
      return {
        ...offer,
        ...(offer.evidence !== undefined && {
          evidence: {
            ...offer.evidence,
            ...(connectorTitle !== undefined && { connectorTitle }),
          },
        }),
        ...(readiness !== undefined && { readiness }),
      };
    };
    const shown: IOfferView[] = [];
    const setAside: IOfferView[] = [];
    for (const offer of offers) {
      if (offer.withdrawn || Date.parse(offer.expiresAt) <= at.getTime()) continue;
      // The person's own words come first: what is off or muted is not shown, whatever its state.
      const unwanted = whyHeldBack(preferences, {
        category: listing.find((entry) => entry.id === offer.definitionId)?.category,
        source: sourceOf(offer),
      });
      if (unwanted !== undefined) continue;
      if (offer.decision === 'open') {
        if ((await whyNotOffered(offer, { now: at, readers })) === undefined)
          shown.push(await decorate(offer, true));
      } else if (offer.decision === 'accepted') {
        shown.push(await decorate(offer, false));
      } else if (offer.decision === 'dismissed' || offer.decision === 'snoozed') {
        setAside.push(await decorate(offer, false));
      }
    }
    return { offers: shown, setAside, issues };
  };

  /** Keeping that an offer was seen never fails what showed it. */
  const noteReaction = async (ids: readonly string[], kind: 'shown' | 'opened'): Promise<void> => {
    if (ids.length === 0) return;
    try {
      await catalog.recordOfferReaction(ids, { kind });
    } catch {
      // allow-fallback: a reaction is the host's own bookkeeping; the person is shown the offers either way.
    }
  };

  const refused = <T>(check: () => T): T => {
    try {
      return check();
    } catch (error) {
      if (error instanceof TaskCatalogRefusedError)
        throw new OfferRefusedError('invalid', error.message);
      throw error;
    }
  };

  const decide: IOfferShelf['decide'] = async (id, body) => {
    const request = refused(() => {
      const record = asRecord(body, 'The decision');
      rejectUnknownKeys(record, ['decision', 'snoozedUntil'], 'The decision');
      return {
        decision: oneOf(record['decision'], 'decision', PERSON_DECISIONS),
        snoozedUntil: record['snoozedUntil'],
      };
    });
    const at = now();
    let snoozedUntil: string | undefined;
    if (request.decision === 'snoozed') {
      snoozedUntil = refused(() => isoTime(request.snoozedUntil, 'snoozedUntil'));
      const wait = Date.parse(snoozedUntil) - at.getTime();
      if (wait <= 0) throw new OfferRefusedError('invalid', 'snoozedUntil must be in the future');
      if (wait > SNOOZE_MAX_MS)
        throw new OfferRefusedError('invalid', 'snoozedUntil must be within 30 days');
    } else if (request.snoozedUntil !== undefined) {
      throw new OfferRefusedError('invalid', 'snoozedUntil belongs to a snooze, and only to one');
    }
    const current = await catalog.getOffer(id);
    if (current === undefined) throw new OfferRefusedError('unknown', 'There is no such offer.');
    if (!MAY_MOVE_FROM[request.decision].includes(current.decision))
      throw new OfferRefusedError(
        'conflict',
        current.decision === 'accepted'
          ? 'This offer was already started.'
          : current.decision === 'expired'
            ? 'This offer has expired.'
            : 'This offer cannot be changed.',
      );
    // The same answer again is the offer as it stands, so a double click keeps the first time.
    if (request.decision === current.decision && request.decision !== 'snoozed')
      return { id, decision: current.decision };
    const stored = await catalog.setOfferDecision(id, request.decision, {
      ...(snoozedUntil !== undefined && { snoozedUntil }),
    });
    return {
      id,
      decision: stored.decision,
      ...(stored.snoozedUntil !== undefined && { snoozedUntil: stored.snoozedUntil }),
    };
  };

  const launch: ILaunchOffers = {
    admit: async (offerId, definition) => {
      const offer = await catalog.getOffer(offerId);
      if (offer === undefined)
        return { ok: false, kind: 'unknown', reason: 'There is no such offer.' };
      if (offer.definitionId !== definition.id)
        return { ok: false, kind: 'invalid', reason: 'This offer is for another task.' };
      const listing = await catalog.listDefinitions();
      const held = whyHeldBack(preferenceStore.read().preferences, {
        category: listing.find((entry) => entry.id === offer.definitionId)?.category,
        source: sourceOf(offer),
      });
      if (held !== undefined)
        return { ok: false, kind: 'conflict', reason: `${held} This offer cannot be started.` };
      if (offer.decision !== 'open')
        return {
          ok: false,
          kind: 'conflict',
          reason: NOT_OPEN[offer.decision] ?? 'This offer cannot be started.',
        };
      const why = await whyNotOffered(offer, {
        now: now(),
        readers: readersForOneLook(options.readers, catalog, async () => listing),
      });
      return why === undefined ? { ok: true } : { ok: false, kind: 'conflict', reason: why };
    },
    accepted: async (offerId, launchId) => {
      await catalog.acceptOffer(offerId, launchId);
    },
    started: (offerId) => catalog.recordOfferReaction([offerId], { kind: 'started' }),
    outcome: (offerId, state) => catalog.recordOfferReaction([offerId], { kind: 'outcome', state }),
  };

  return {
    list: async () => {
      const shown = await assemble();
      await noteReaction(
        shown.offers.filter((offer) => offer.decision === 'open').map((offer) => offer.id),
        'shown',
      );
      return shown;
    },
    stillOffered: async (id) =>
      (await assemble()).offers.some((offer) => offer.id === id && offer.decision === 'open'),
    open: async (id) => {
      const { offers, setAside } = await assemble();
      const found = [...offers, ...setAside].find((offer) => offer.id === id);
      if (found === undefined) return undefined;
      await noteReaction([id], 'shown');
      await noteReaction([id], 'opened');
      return found;
    },
    decide,
    preferences: () => preferenceStore.read(),
    changePreferences: (body) => {
      const next = refused(() => changePreferences(preferenceStore.read().preferences, body));
      preferenceStore.write(next);
      return next;
    },
    launch,
  };
}
