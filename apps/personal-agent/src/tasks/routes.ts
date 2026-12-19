/**
 * The task catalog's routes. A body that is not a small object with the keys a route takes is refused
 * before anything is looked up, in the words the page shows.
 */
import { RefusedError } from '../base/kernel/refused.js';
import { Answered } from '../base/contract/route.js';
import { LaunchRefusedError } from './launch/types.js';
import { LAUNCH_LIMITS } from './launch/validate.js';

import type { THandlers } from '../base/contract/route.js';
import type { ITaskCatalog } from './catalog/catalog.js';
import type { TASK_ROUTES } from './contract.js';
import type { ILaunchCoordinator } from './launch/coordinator.js';
import type { IOfferService } from './shelf.js';

/** How many launches the list answers with, newest first. */
const LAUNCHES_SHOWN = 50;
const START_KEYS = ['idempotencyKey', 'inputs', 'offerId'];
/** An offer decision is a word and a time. */
const DECISION_BODY_LIMIT = 1024;
/** The preferences are a few short lists: this is generous for the most they may hold. */
const PREFERENCES_BODY_LIMIT = 8 * 1024;
/** What each route that moves a waiting request takes: exactly these keys, and a small body. */
const WAITING_BODY_LIMIT = 1024;
type TWaiting = 'account' | 'confirm' | 'cancel';
const WAITING_KEYS: Readonly<Record<TWaiting, readonly string[]>> = {
  account: ['connectorId'],
  confirm: ['reviewDigest'],
  cancel: [],
};

/** The body of a start request: an object with the key and the values and nothing else, and small. */
function startBody(body: unknown): {
  idempotencyKey: unknown;
  inputs: unknown;
  offerId?: unknown;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new LaunchRefusedError('invalid', 'The request must be a JSON object');
  if (JSON.stringify(body).length > LAUNCH_LIMITS.body)
    throw new LaunchRefusedError('too-large', 'The request is too large');
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record))
    if (!START_KEYS.includes(key))
      throw new LaunchRefusedError('invalid', 'The request has a field that is not part of it');
  return {
    idempotencyKey: record['idempotencyKey'],
    inputs: record['inputs'],
    ...(record['offerId'] !== undefined && { offerId: record['offerId'] }),
  };
}

/** The body of a route that moves a waiting request: an object with exactly the keys the route takes. */
function waitingBody(body: unknown, action: TWaiting): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new LaunchRefusedError('invalid', 'The request must be a JSON object');
  if (JSON.stringify(body).length > WAITING_BODY_LIMIT)
    throw new LaunchRefusedError('too-large', 'The request is too large');
  const record = body as Record<string, unknown>;
  const keys = WAITING_KEYS[action];
  const given = Object.keys(record);
  if (given.length !== keys.length || given.some((key) => !keys.includes(key)))
    throw new LaunchRefusedError('invalid', 'The request does not have the fields this takes');
  return record;
}

/** A body that is a JSON object no bigger than `limit`; the offers read what is in it. */
function smallObject(body: unknown, limit: number): object {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    JSON.stringify(body).length > limit
  )
    throw new RefusedError('The request must be a small JSON object');
  return body;
}

export function createTaskRoutes(
  catalog: ITaskCatalog,
  launches: ILaunchCoordinator,
  offers: IOfferService,
): THandlers<typeof TASK_ROUTES> {
  const waiting = (action: TWaiting) => ({
    input: (raw: unknown) => waitingBody(raw, action) as never,
  });
  return {
    definitions: { run: async () => ({ definitions: await catalog.listDefinitions() }) },
    start: {
      input: (raw) => startBody(raw) as never,
      async run({ params, input }) {
        const started = await launches.start({ definitionId: params.definitionId, ...input });
        // A request that waits for setup or a look has no goal yet: it is accepted, not started.
        if (started.goalId === undefined) return new Answered(202, { launch: started.launch });
        return new Answered(started.created ? 201 : 200, {
          launch: started.launch,
          goalId: started.goalId,
        });
      },
    },
    offers: { run: async () => ({ ...(await offers.list()) }) },
    offer: {
      async run({ params }) {
        const offer = await offers.open(params.offerId);
        if (offer === undefined) throw new RefusedError('There is no such offer.', 404);
        return { offer };
      },
    },
    decide: {
      input: (raw) => smallObject(raw, DECISION_BODY_LIMIT) as never,
      run: async ({ params, input }) => ({ offer: await offers.decide(params.offerId, input) }),
    },
    // The person's own words about offers: only their own request reads or changes them.
    preferences: { run: async () => offers.preferences() },
    changePreferences: {
      input: (raw) => smallObject(raw, PREFERENCES_BODY_LIMIT) as never,
      async run({ input }) {
        offers.changePreferences(input);
        return offers.preferences();
      },
    },
    launches: { run: async () => ({ launches: await launches.list(LAUNCHES_SHOWN) }) },
    launch: {
      async run({ params }) {
        const launch = await launches.get(params.launchId);
        if (launch === undefined) throw new RefusedError('There is no such launch.', 404);
        return { launch };
      },
    },
    account: {
      ...waiting('account'),
      run: async ({ params, input }) => ({
        launch: await launches.chooseAccount(params.launchId, input.connectorId),
      }),
    },
    confirm: {
      ...waiting('confirm'),
      run: async ({ params, input }) => ({
        launch: await launches.confirm(params.launchId, input.reviewDigest),
      }),
    },
    cancel: {
      ...waiting('cancel'),
      run: async ({ params }) => ({ launch: await launches.cancel(params.launchId) }),
    },
  };
}
