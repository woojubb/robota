/**
 * Records what the task routes answer, as data a reviewer can read and a change can diff: the status, the
 * body shape, the error message and the words that decide behaviour (a task's readiness, a launch's status,
 * an offer's decision) of every answer to a browse, a start in each way it can end, an offer decision, a
 * preference change and a move of a waiting request. Any change of an answer then appears as a change of a
 * golden file instead of passing unnoticed. A call whose answer is only setup is checked where it is made,
 * so a failed setup cannot be recorded as if it were the answer.
 *
 * Whether the agent's own browser can run depends on the machine, so every harness here states it; the
 * recordings are the same on a machine with a Chromium and on one without.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BUILT_IN_DEFINITIONS } from '../../tasks/catalog/built-in.js';
import { sha256 } from '../../base/host/node/state-files.js';
import { digestWith } from '../../tasks/launch/digest.js';
import { createFileLaunchStore } from '../../tasks/launch/file-store.js';
import { createStateFiles } from '../../base/host/node/state-files.js';
import { expectGolden, startProbe } from '../../testing/api-probe.js';
import { createFixtureWebRoot, startHarness } from '../../testing/harness.js';
import { PAGE, QUESTION, keyOf, launchIntent } from '../../testing/launch-world.js';
import { startStandInConnector, virtualHostFetch } from '../../testing/stand-in-connector.js';

import type { IVerifiedConnectorBindingSpec } from '../../tasks/catalog/binding-providers.js';
import type { ILaunchRecipe } from '../../tasks/launch/recipes.js';
import type { IApiReply, IHarness } from '../../testing/harness.js';

const digestOf = digestWith(sha256);

let harness: IHarness | undefined;
const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  for (const close of closers.splice(0).reverse()) await close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const START = 'tasks/definitions/check-fact-on-page/start';
const MAIL_START = 'tasks/definitions/catch-up-on-mailbox/start';
const DIGEST = 'a'.repeat(64);

interface IBody {
  readonly [key: string]: any;
}
const bodyOf = (reply: IApiReply): IBody => reply.body as IBody;

const startBody = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
  idempotencyKey: keyOf(1),
  inputs: { page: PAGE, question: QUESTION },
  ...change,
});

/** A value of `build`'s text whose JSON form is exactly `length` characters long. */
function sizedTo(length: number, build: (filler: string) => unknown): unknown {
  const base = JSON.stringify(build('')).length;
  expect(length).toBeGreaterThanOrEqual(base);
  const sized = build('x'.repeat(length - base));
  expect(JSON.stringify(sized).length).toBe(length);
  return sized;
}

/**
 * The words of an answer that decide behaviour and that a shape cannot show (a status is only "a string"
 * there): what a task is ready for, where a launch stands, what became of an offer. Ids, times and free
 * text stay out, so nothing here differs between runs.
 */
function wordsOf(body: unknown): Record<string, unknown> | undefined {
  const isRecord = (value: unknown): value is Record<string, any> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const pick = (source: Record<string, any>, keys: readonly string[]) =>
    Object.fromEntries(
      keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
    );
  const definition = (value: Record<string, any>) => ({
    ...pick(value, ['id', 'startable']),
    ...(isRecord(value['readiness']) && { readiness: value['readiness']['state'] }),
  });
  const launch = (value: Record<string, any>) => ({
    ...pick(value, ['definitionId', 'status']),
    ...(isRecord(value['origin']) && { origin: value['origin']['kind'] }),
    ...(Array.isArray(value['steps']) && {
      steps: value['steps'].map((step: Record<string, any>) => step['type']),
    }),
    ...(Array.isArray(value['proposed']) && { proposed: value['proposed'].length }),
    ...(Array.isArray(value['chosenAccounts']) && {
      chosenAccounts: value['chosenAccounts'].length,
    }),
    ...(isRecord(value['failure']) && { failure: value['failure']['kind'] }),
  });
  const offer = (value: Record<string, any>) => ({
    ...pick(value, ['definitionId', 'decision', 'withdrawn']),
    ...(isRecord(value['readiness']) && { readiness: value['readiness']['state'] }),
    ...(value['launchId'] !== undefined && { started: true }),
  });
  const each = (value: unknown, describe: (item: Record<string, any>) => unknown) =>
    Array.isArray(value) ? value.filter(isRecord).map(describe) : undefined;
  // Records made in the same second are listed in the order of their minted ids, which carries no
  // meaning and differs between runs; their words are recorded in a fixed order. The tasks are listed in
  // the order of the catalog, which does mean something.
  const unordered = (items: unknown[] | undefined) =>
    items?.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (!isRecord(body)) return undefined;
  const words: Record<string, unknown> = {};
  const lists: [string, unknown, (item: Record<string, any>) => unknown][] = [
    ['definitions', body['definitions'], definition],
    ['launches', body['launches'], launch],
    ['offers', body['offers'], offer],
    ['setAside', body['setAside'], offer],
    ['goals', body['goals'], (goal) => pick(goal, ['status', 'readOnly'])],
  ];
  for (const [name, list, describe] of lists) {
    const described = each(list, describe);
    if (described !== undefined)
      words[name] = name === 'definitions' ? described : unordered(described);
  }
  if (isRecord(body['launch'])) words['launch'] = launch(body['launch']);
  if (isRecord(body['offer'])) words['offer'] = offer(body['offer']);
  if (isRecord(body['preferences'])) words['preferences'] = body['preferences'];
  if (isRecord(body['readiness'])) {
    words['readiness'] = {
      ...pick(body['readiness'], ['state']),
      ...(Array.isArray(body['readiness']['steps']) && {
        steps: body['readiness']['steps'].map((step: Record<string, any>) => step['type']),
      }),
    };
  }
  return Object.keys(words).length === 0 ? undefined : words;
}

/** A probe that also keeps the words of each answer, written with the shapes by `record`. */
function withWords(probe: Awaited<ReturnType<typeof startProbe>>) {
  const words: Record<string, unknown> = {};
  const call: typeof probe.call = async (label, ...rest) => {
    const reply = await probe.call(label, ...rest);
    const spoken = wordsOf(reply.body);
    if (spoken !== undefined) words[label] = spoken;
    return reply;
  };
  const record = (name: string): Promise<void> =>
    expectGolden(
      Object.fromEntries(
        Object.entries(probe.results).map(([label, result]) => [
          label,
          words[label] === undefined ? result : { ...result, words: words[label] },
        ]),
      ),
      name,
    );
  return { ...probe, call, record };
}

/** Whether the agent's own browser can run is stated by the test, never looked up on the machine. */
async function started(options: { browser?: boolean; stateDir?: string } = {}) {
  harness = await startHarness({
    gui: true,
    webRoot: createFixtureWebRoot(),
    browserAvailable: () => options.browser !== false,
    ...(options.stateDir !== undefined && { stateDir: options.stateDir }),
  });
  harness.model.script({ text: 'The page says shipping is free.' });
  return { harness, probe: withWords(await startProbe(harness)) };
}

const settled = async (target: IHarness): Promise<void> => {
  await target.capabilities.runner()!.settled();
};

describe('the task routes', () => {
  it('answers a browse, a read of what does not exist, and every wrong method or caller', async () => {
    const { probe } = await started();
    const { call } = probe;
    await call('definitions', 'GET', 'tasks/definitions');
    await call('offers', 'GET', 'tasks/offers');
    await call('preferences', 'GET', 'tasks/offer-preferences');
    await call('launches', 'GET', 'tasks/launches');
    await call('launch unknown', 'GET', 'tasks/launches/launch-none');
    await call('offer unknown', 'GET', 'tasks/offers/offer-none');
    await call('decision unknown offer', 'POST', 'tasks/offers/offer-none/decision', {
      decision: 'dismissed',
    });
    await call('start unknown task', 'POST', 'tasks/definitions/no-such-task/start', startBody());
    await call('account unknown launch', 'POST', 'tasks/launches/launch-none/account', {
      connectorId: 'connector-x',
    });
    await call('confirm unknown launch', 'POST', 'tasks/launches/launch-none/confirm', {
      reviewDigest: DIGEST,
    });
    await call('cancel unknown launch', 'POST', 'tasks/launches/launch-none/cancel', {});

    // A route that is not one: another method, one segment too many, one too few.
    for (const [method, path] of [
      ['POST', 'tasks/definitions'],
      ['PUT', 'tasks/definitions'],
      ['DELETE', 'tasks/definitions/check-fact-on-page'],
      ['GET', 'tasks/definitions/check-fact-on-page'],
      ['GET', START],
      ['PUT', START],
      ['POST', `${START}/more`],
      ['POST', 'tasks/offers'],
      ['PUT', 'tasks/offers/offer-none'],
      ['POST', 'tasks/offers/offer-none'],
      ['GET', 'tasks/offers/offer-none/decision'],
      ['PUT', 'tasks/offers/offer-none/decision'],
      ['POST', 'tasks/offers/offer-none/decision/more'],
      ['POST', 'tasks/offer-preferences'],
      ['DELETE', 'tasks/offer-preferences'],
      ['GET', 'tasks/offer-preferences/more'],
      ['POST', 'tasks/launches'],
      ['PUT', 'tasks/launches/launch-none'],
      ['DELETE', 'tasks/launches/launch-none'],
      ['GET', 'tasks/launches/launch-none/cancel'],
      ['PUT', 'tasks/launches/launch-none/cancel'],
      ['POST', 'tasks/launches/launch-none/stop'],
      ['GET', 'tasks'],
      ['GET', 'tasks/other'],
    ] as const) {
      await call(`wrong route ${method} ${path}`, method, path, method === 'GET' ? undefined : {});
    }

    // Who may ask: the cookie and, for a change, the write header.
    await call('definitions without cookie', 'GET', 'tasks/definitions', undefined, {
      cookie: false,
    });
    await call('offers without cookie', 'GET', 'tasks/offers', undefined, { cookie: false });
    await call('preferences without cookie', 'GET', 'tasks/offer-preferences', undefined, {
      cookie: false,
    });
    await call('launches without cookie', 'GET', 'tasks/launches', undefined, { cookie: false });
    await call('launch without cookie', 'GET', 'tasks/launches/launch-none', undefined, {
      cookie: false,
    });
    await call('start without cookie', 'POST', START, startBody(), { cookie: false });
    await call('start without write header', 'POST', START, startBody(), { write: false });
    await call(
      'decision without write header',
      'POST',
      'tasks/offers/offer-none/decision',
      {},
      {
        write: false,
      },
    );
    await call(
      'preferences change without cookie',
      'PUT',
      'tasks/offer-preferences',
      {},
      {
        cookie: false,
      },
    );
    await call(
      'preferences change without write header',
      'PUT',
      'tasks/offer-preferences',
      {},
      {
        write: false,
      },
    );
    await call(
      'cancel without write header',
      'POST',
      'tasks/launches/launch-none/cancel',
      {},
      {
        write: false,
      },
    );
    await probe.record('tasks-browse-and-wrong-calls');
  });

  it('starts a task and answers 201, then 200 for a retry, a second key and the same work again', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    // The run is held, so the launch is under way for the second key and nothing depends on timing.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    target.model.script(async () => {
      await held;
      return { text: 'The page says shipping is free.' };
    });
    const first = await call('start', 'POST', START, startBody());
    expect(first.status).toBe(201);
    await call('start retry', 'POST', START, startBody());
    await call(
      'start second key for the same work',
      'POST',
      START,
      startBody({ idempotencyKey: keyOf(2) }),
    );
    await call(
      'start same key for other values',
      'POST',
      START,
      startBody({
        inputs: { page: PAGE, question: 'Other?' },
      }),
    );
    release();
    await settled(target);
    const id = bodyOf(first).launch.id as string;
    await call('launch', 'GET', `tasks/launches/${id}`);
    await call('launches', 'GET', 'tasks/launches');
    await call('start retry after the run ended', 'POST', START, startBody());
    // A launch that is under way or over is not waiting, so the routes of a waiting request refuse it.
    await call('account on a launched launch', 'POST', `tasks/launches/${id}/account`, {
      connectorId: 'connector-x',
    });
    await call('confirm on a launched launch', 'POST', `tasks/launches/${id}/confirm`, {
      reviewDigest: DIGEST,
    });
    await call('cancel on a launched launch', 'POST', `tasks/launches/${id}/cancel`, {});
    await call('definitions after a launch', 'GET', 'tasks/definitions');
    await probe.record('tasks-start-launched');
  });

  it('refuses a start that is not valid, each with its own status and words', async () => {
    const { probe } = await started();
    const { call } = probe;
    const refused: readonly [string, unknown][] = [
      ['key too short', startBody({ idempotencyKey: 'short' })],
      ['key missing', startBody({ idempotencyKey: undefined })],
      ['key not text', startBody({ idempotencyKey: 12345678 })],
      ['page not https', startBody({ inputs: { page: 'file:///etc/passwd', question: QUESTION } })],
      [
        'page private address',
        startBody({ inputs: { page: 'https://127.0.0.1/', question: QUESTION } }),
      ],
      ['question missing', startBody({ inputs: { page: PAGE } })],
      [
        'input the task does not ask for',
        startBody({ inputs: { page: PAGE, question: QUESTION, shell: 'rm' } }),
      ],
      ['inputs not an object', startBody({ inputs: 'page' })],
      ['inputs missing', startBody({ inputs: undefined })],
      ['input not text or number', startBody({ inputs: { page: PAGE, question: { deep: 1 } } })],
      ['input too long', startBody({ inputs: { page: PAGE, question: 'q'.repeat(2049) } })],
      [
        'too many inputs',
        startBody({
          inputs: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`v${i}`, 'x'])),
        }),
      ],
      ['body is a list', [startBody()]],
      ['body is text', 'start'],
      ['field that is not part of it', startBody({ extra: true })],
      ['offer id not an offer id', startBody({ offerId: 'x' })],
      ['offer id not text', startBody({ offerId: 3 })],
      ['offer that does not exist', startBody({ offerId: 'offer-nope' })],
      [
        'secret in a value',
        startBody({ inputs: { page: PAGE, question: 'What is my password on this page?' } }),
      ],
    ];
    for (const [label, sent] of refused) await call(`start ${label}`, 'POST', START, sent);
    await call('start without a body', 'POST', START);
    await call('goals after the refusals', 'GET', 'goals');
    await call('launches after the refusals', 'GET', 'tasks/launches');
    await expect(harness!.model.requests).toEqual([]);
    await probe.record('tasks-start-refused');
  });

  it('refuses a body just over the size limits and takes one exactly at them', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    // The start limit counts the JSON of the body; a body at the limit goes on to the checks of its fields.
    await call(
      'start body at the limit',
      'POST',
      START,
      sizedTo(8192, (filler) => ({
        idempotencyKey: keyOf(1),
        inputs: { page: PAGE, question: filler },
      })),
    );
    await call(
      'start body one over the limit',
      'POST',
      START,
      sizedTo(8193, (filler) => ({
        idempotencyKey: keyOf(1),
        inputs: { page: PAGE, question: filler },
      })),
    );
    await call(
      'start body far over the limit',
      'POST',
      START,
      sizedTo(100_000, (filler) => ({
        idempotencyKey: keyOf(1),
        inputs: { page: PAGE, question: filler },
      })),
    );
    await call(
      'start wide body over the limit',
      'POST',
      START,
      startBody({
        inputs: Object.fromEntries(
          Array.from({ length: 40 }, (_, i) => [`v${i}`, 'x'.repeat(300)]),
        ),
      }),
    );
    // A body that is not an object is refused before its size matters.
    await call('start list over the limit', 'POST', START, ['x'.repeat(9000)]);
    // The waiting-request routes take 1024.
    const base = 'tasks/launches/launch-none';
    await call(
      'account body at the limit',
      'POST',
      `${base}/account`,
      sizedTo(1024, (filler) => ({ connectorId: filler })),
    );
    await call(
      'account body one over the limit',
      'POST',
      `${base}/account`,
      sizedTo(1025, (filler) => ({ connectorId: filler })),
    );
    await call(
      'confirm body at the limit',
      'POST',
      `${base}/confirm`,
      sizedTo(1024, (filler) => ({ reviewDigest: filler })),
    );
    await call(
      'confirm body one over the limit',
      'POST',
      `${base}/confirm`,
      sizedTo(1025, (filler) => ({ reviewDigest: filler })),
    );
    await call(
      'cancel body one over the limit',
      'POST',
      `${base}/cancel`,
      sizedTo(1025, (filler) => ({ note: filler })),
    );
    await call('cancel body of the wrong shape under the limit', 'POST', `${base}/cancel`, {
      now: true,
    });
    await call('cancel body not an object', 'POST', `${base}/cancel`, 'cancel');
    await call('cancel without a body', 'POST', `${base}/cancel`);
    // An offer decision takes 1024 and answers 400, not 413, whatever it is over.
    const decision = 'tasks/offers/offer-none/decision';
    await call(
      'decision body at the limit',
      'POST',
      decision,
      sizedTo(1024, (filler) => ({ decision: 'dismissed', note: filler })),
    );
    await call(
      'decision body one over the limit',
      'POST',
      decision,
      sizedTo(1025, (filler) => ({ decision: 'dismissed', note: filler })),
    );
    await call('decision body not an object', 'POST', decision, ['dismissed']);
    await call('decision body is text', 'POST', decision, 'dismissed');
    await call('decision without a body', 'POST', decision);
    // The preferences take 8192.
    await call(
      'preferences body at the limit',
      'PUT',
      'tasks/offer-preferences',
      sizedTo(8192, (filler) => ({ mutedTopics: [filler] })),
    );
    await call(
      'preferences body one over the limit',
      'PUT',
      'tasks/offer-preferences',
      sizedTo(8193, (filler) => ({ mutedTopics: [filler] })),
    );
    await call(
      'preferences body far over the limit',
      'PUT',
      'tasks/offer-preferences',
      sizedTo(100_000, (filler) => ({ mutedTopics: [filler] })),
    );
    await call('preferences body not an object', 'PUT', 'tasks/offer-preferences', []);
    await call('preferences without a body', 'PUT', 'tasks/offer-preferences');
    await call('launches after the limits', 'GET', 'tasks/launches');
    expect(await target.capabilities.goals.list()).toEqual([]);
    await probe.record('tasks-body-limits');
  });

  it('refuses a start the host cannot run, as not ready, and lists each task as unavailable', async () => {
    const { harness: target, probe } = await started({ browser: false });
    const { call } = probe;
    await call('definitions without a browser', 'GET', 'tasks/definitions');
    await call('start page check without a browser', 'POST', START, startBody());
    await call('start mail task nobody verified', 'POST', MAIL_START, {
      idempotencyKey: keyOf(2),
      inputs: { period: 'Last day' },
    });
    await call(
      'start week task nobody can start',
      'POST',
      'tasks/definitions/prepare-my-week/start',
      {
        idempotencyKey: keyOf(3),
        inputs: { days: 7 },
      },
    );
    await call(
      'start reply task nobody can start',
      'POST',
      'tasks/definitions/draft-reply-to-message/start',
      {
        idempotencyKey: keyOf(4),
        inputs: {},
      },
    );
    await call('launches', 'GET', 'tasks/launches');
    expect(BUILT_IN_DEFINITIONS.length).toBe(4);
    expect(target.model.requests).toEqual([]);
    await probe.record('tasks-start-not-ready');
  });

  it('answers a start whose kept launch the host ended as stale, with the launch', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'api-contract-tasks-'));
    directories.push(stateDir);
    // A launch a stopped agent left reserved, for a task whose definition has changed since.
    const directory = join(stateDir, 'task-catalog');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString();
    await createFileLaunchStore({ files: createStateFiles(directory) }).reserve(
      launchIntent(1, {
        requestDigest: digestOf({
          definitionId: 'check-fact-on-page',
          inputs: { page: PAGE, question: QUESTION },
        }),
        definitionDigest: 'c'.repeat(64),
        inputs: { page: PAGE, question: QUESTION },
        createdAt: stamp,
        updatedAt: stamp,
      }),
    );
    const { harness: target, probe } = await started({ stateDir });
    const { call } = probe;
    await call('launches', 'GET', 'tasks/launches');
    await call(
      'start with the key of the ended launch',
      'POST',
      START,
      startBody({ idempotencyKey: keyOf(1) }),
    );
    await call(
      'start with another key for the same work',
      'POST',
      START,
      startBody({ idempotencyKey: keyOf(2) }),
    );
    await settled(target);
    // Only the second start made a run: the stale launch made none.
    expect(target.model.requests).toHaveLength(1);
    await probe.record('tasks-start-stale');
  });
});

const iso = (date: Date): string => date.toISOString().replace(/\.\d+Z$/u, 'Z');
const inOneDay = (): string => iso(new Date(Date.now() + 86_400_000));

/** An offer for the page check made from a page of the library, the way the agent makes one. */
async function offered(target: IHarness, item = 'returns-policy'): Promise<string> {
  const answer = await target.capabilities.offers.proposer().propose({
    definitionId: 'check-fact-on-page',
    definitionRevision: 1,
    source: { kind: 'library', sourceItemId: item, observedAt: iso(new Date(Date.now() - 60_000)) },
    basis: 'The returns policy links to the shipping page.',
    why: 'You asked whether shipping is free.',
    suggestedInputs: { page: PAGE, question: QUESTION },
  });
  if (answer.status !== 'accepted') throw new Error(answer.reason);
  return answer.offerId;
}

/** A library page the offers above can rest on. */
async function remember(target: IHarness, title: string): Promise<void> {
  await target.capabilities.wiki.remember({
    pageTitle: title,
    claim: `${title} is kept for the person.`,
    source: { origin: 'owner' },
  });
}

describe('the offer routes', () => {
  it('lists and opens an offer and moves it between open, dismissed and snoozed', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    await remember(target, 'Returns policy');
    const id = await offered(target);
    await call('offers', 'GET', 'tasks/offers');
    await call('offer opened', 'GET', `tasks/offers/${id}`);
    const decision = `tasks/offers/${id}/decision`;
    await call('dismiss', 'POST', decision, { decision: 'dismissed' });
    await call('dismiss again', 'POST', decision, { decision: 'dismissed' });
    await call('offers after a dismissal', 'GET', 'tasks/offers');
    await call('bring back', 'POST', decision, { decision: 'open' });
    await call('bring back again', 'POST', decision, { decision: 'open' });
    await call('snooze', 'POST', decision, { decision: 'snoozed', snoozedUntil: inOneDay() });
    await call('snooze again', 'POST', decision, { decision: 'snoozed', snoozedUntil: inOneDay() });
    await call('offers after a snooze', 'GET', 'tasks/offers');
    await call('dismiss a snoozed offer', 'POST', decision, { decision: 'dismissed' });
    await call('bring back a dismissed offer', 'POST', decision, { decision: 'open' });
    await call('offers after bringing back', 'GET', 'tasks/offers');
    await probe.record('tasks-offer-decisions');
  });

  it('refuses a decision that is not a decision, each with its words, and changes nothing', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    await remember(target, 'Returns policy');
    const id = await offered(target);
    const decision = `tasks/offers/${id}/decision`;
    const refused: readonly [string, unknown][] = [
      ['accepted', { decision: 'accepted' }],
      ['accepted with a launch', { decision: 'accepted', launchId: 'launch-x' }],
      ['expired', { decision: 'expired' }],
      ['word that is none', { decision: 'maybe' }],
      ['no decision', {}],
      ['decision not text', { decision: 3 }],
      ['extra field', { decision: 'dismissed', extra: 1 }],
      ['reactions', { decision: 'dismissed', reactions: { verified: '2026-11-25T10:00:00Z' } }],
      ['snooze without a time', { decision: 'snoozed' }],
      ['snooze with a time that is not UTC', { decision: 'snoozed', snoozedUntil: 'tomorrow' }],
      ['snooze in the past', { decision: 'snoozed', snoozedUntil: '2020-01-01T00:00:00Z' }],
      ['snooze too far', { decision: 'snoozed', snoozedUntil: '2099-01-01T00:00:00Z' }],
      ['time on a dismissal', { decision: 'dismissed', snoozedUntil: inOneDay() }],
      ['time on a bring back', { decision: 'open', snoozedUntil: inOneDay() }],
      ['body is a list', ['dismissed']],
      ['body is text', 'dismissed'],
    ];
    for (const [label, sent] of refused) await call(`decision ${label}`, 'POST', decision, sent);
    await call('decision without a body', 'POST', decision);
    await call('offers', 'GET', 'tasks/offers');
    expect((await target.capabilities.taskCatalog.getOffer(id))?.decision).toBe('open');
    await probe.record('tasks-offer-decisions-refused');
  });

  it('shows an offer that has expired and refuses to decide about it or start it', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    await target.capabilities.taskCatalog.submitOffer({
      id: 'offer-old1',
      definitionId: 'check-fact-on-page',
      definitionRevision: 1,
      source: 'agent',
      reason: 'You asked whether shipping is free.',
      contextRefs: [],
      createdAt: '2026-11-20T09:00:00Z',
      expiresAt: '2026-11-21T09:00:00Z',
      decision: 'open',
      dedupeKey: 'expired-offer',
    });
    await call('offers with an expired one', 'GET', 'tasks/offers');
    await call('expired offer opened', 'GET', 'tasks/offers/offer-old1');
    for (const decision of ['dismissed', 'open'])
      await call(
        `decision ${decision} on an expired offer`,
        'POST',
        'tasks/offers/offer-old1/decision',
        { decision },
      );
    await call('decision snoozed on an expired offer', 'POST', 'tasks/offers/offer-old1/decision', {
      decision: 'snoozed',
      snoozedUntil: inOneDay(),
    });
    await call('start from an expired offer', 'POST', START, startBody({ offerId: 'offer-old1' }));
    await probe.record('tasks-offer-expired');
  });

  it('starts a task from an offer, accepts the offer with the launch and refuses a second start', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    await remember(target, 'Returns policy');
    await remember(target, 'Returns policy 2');
    const id = await offered(target);
    const second = await offered(target, 'returns-policy-2');
    const first = await call('start from the offer', 'POST', START, startBody({ offerId: id }));
    expect(first.status).toBe(201);
    await call('start from the offer again', 'POST', START, startBody({ offerId: id }));
    await call(
      'start from the started offer with another key',
      'POST',
      START,
      startBody({
        offerId: id,
        idempotencyKey: keyOf(2),
      }),
    );
    await call(
      'start from another offer with the key of the first',
      'POST',
      START,
      startBody({
        offerId: second,
      }),
    );
    await call('start without the offer with the key of the first', 'POST', START, startBody());
    await settled(target);
    await call('launch from an offer', 'GET', `tasks/launches/${bodyOf(first).launch.id}`);
    await call('offers after the start', 'GET', 'tasks/offers');
    await call('offer after the start', 'GET', `tasks/offers/${id}`);
    await call('dismiss an accepted offer', 'POST', `tasks/offers/${id}/decision`, {
      decision: 'dismissed',
    });
    await call('bring back an accepted offer', 'POST', `tasks/offers/${id}/decision`, {
      decision: 'open',
    });
    await call('snooze an accepted offer', 'POST', `tasks/offers/${id}/decision`, {
      decision: 'snoozed',
      snoozedUntil: inOneDay(),
    });
    await call(
      'start from the other offer with its own key',
      'POST',
      START,
      startBody({
        offerId: second,
        idempotencyKey: keyOf(3),
        inputs: { page: PAGE, question: 'Is returning free?' },
      }),
    );
    await settled(target);
    await call('launches', 'GET', 'tasks/launches');
    await probe.record('tasks-offer-start');
  });

  it('refuses to start from an offer that is set aside, gone, of another task or not an offer', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    for (const title of ['Returns policy', 'Shipping policy', 'Refund policy', 'Gift policy']) {
      await remember(target, title);
    }
    const dismissed = await offered(target, 'returns-policy');
    const snoozed = await offered(target, 'shipping-policy');
    const gone = await offered(target, 'refund-policy');
    const mail = await offered(target, 'gift-policy');
    expect(
      (
        await probe.client.send('POST', `tasks/offers/${dismissed}/decision`, {
          decision: 'dismissed',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await probe.client.send('POST', `tasks/offers/${snoozed}/decision`, {
          decision: 'snoozed',
          snoozedUntil: inOneDay(),
        })
      ).status,
    ).toBe(200);
    await target.capabilities.wiki.forget({ pageId: 'refund-policy' });
    await call('start from a dismissed offer', 'POST', START, startBody({ offerId: dismissed }));
    await call(
      'start from a snoozed offer',
      'POST',
      START,
      startBody({
        offerId: snoozed,
        idempotencyKey: keyOf(2),
      }),
    );
    await call(
      'start from an offer whose library page is gone',
      'POST',
      START,
      startBody({
        offerId: gone,
        idempotencyKey: keyOf(3),
      }),
    );
    await call(
      'start from an offer that does not exist',
      'POST',
      START,
      startBody({
        offerId: 'offer-nope',
        idempotencyKey: keyOf(4),
      }),
    );
    await call('start from an offer of the page check for the mail task', 'POST', MAIL_START, {
      idempotencyKey: keyOf(5),
      inputs: { period: 'Last day' },
      offerId: mail,
    });
    for (const bad of ['x', '', 'OFFER-1', `offer-${'a'.repeat(60)}`])
      await call(
        `start with the offer id "${bad.slice(0, 12)}"`,
        'POST',
        START,
        startBody({
          offerId: bad,
          idempotencyKey: keyOf(6),
        }),
      );
    await call('offers', 'GET', 'tasks/offers');
    await call('launches', 'GET', 'tasks/launches');
    await call('goals', 'GET', 'goals');
    await probe.record('tasks-offer-start-refused');
  });

  it('keeps and changes the person’s preferences about offers, and refuses one that is not valid whole', async () => {
    const { harness: target, probe } = await started();
    const { call } = probe;
    await remember(target, 'Returns policy');
    const id = await offered(target);
    const path = 'tasks/offer-preferences';
    await call('preferences', 'GET', path);
    await call('change nothing', 'PUT', path, {});
    await call('change delivery and muted topics', 'PUT', path, {
      delivery: 'digest',
      mutedTopics: ['Mail', 'mail', '  Planning '],
      mutedSources: ['library'],
    });
    await call('change the topics asked for', 'PUT', path, { topics: ['Shopping'] });
    await call('preferences after the changes', 'GET', path);
    // The source the offer rests on is muted, so it is held back the same way.
    await call('offers while their source is muted', 'GET', 'tasks/offers');
    await call('offer while its source is muted', 'GET', `tasks/offers/${id}`);
    await call(
      'start from an offer whose source is muted',
      'POST',
      START,
      startBody({
        offerId: id,
      }),
    );
    const refused: readonly [string, unknown][] = [
      ['unknown field', { unknown: true }],
      ['enabled not a boolean', { enabled: 'yes' }],
      ['delivery that is none', { delivery: 'shout' }],
      ['topics not a list', { topics: 'mail' }],
      ['topic not text', { mutedTopics: [1] }],
      ['topic too long', { mutedTopics: ['x'.repeat(41)] }],
      [
        'too many topics',
        { mutedTopics: Array.from({ length: 51 }, (_unused, index) => `t${index}`) },
      ],
      ['source that is an address', { mutedSources: ['https://elsewhere.test'] }],
      ['source with a space', { mutedSources: ['connector-ok', 'Bad Source'] }],
      ['one valid part and one that is not', { enabled: false, delivery: 'shout' }],
      ['body is a list', []],
      ['body is text', 'off'],
    ];
    for (const [label, sent] of refused) await call(`change ${label}`, 'PUT', path, sent);
    await call('preferences after the refusals', 'GET', path);
    // Turned off, the suggestions are held back from the list and from a start.
    await call('turn the suggestions off', 'PUT', path, { enabled: false });
    await call('offers while the suggestions are off', 'GET', 'tasks/offers');
    await call('offer while the suggestions are off', 'GET', `tasks/offers/${id}`);
    await call(
      'start from an offer while the suggestions are off',
      'POST',
      START,
      startBody({
        offerId: id,
      }),
    );
    await call('turn the suggestions on', 'PUT', path, {
      enabled: true,
      topics: [],
      mutedTopics: [],
      mutedSources: [],
    });
    await call('offers when the suggestions are on again', 'GET', 'tasks/offers');
    await probe.record('tasks-offer-preferences');
  });
});

describe('the routes of a request that waits for setup', () => {
  const HOST = 'mail.stand-in.test';
  const OTHER_HOST = 'mail2.stand-in.test';
  const TOKEN = ['static', 'token', 'contract', '0001'].join('-');
  const searchOn = (host: string): IVerifiedConnectorBindingSpec => ({
    capability: 'mail.search',
    service: { kind: 'mail', endpointOrigin: `https://${host}` },
    tool: 'search_mail',
    effect: 'read-only',
    argumentBoundary: 'search words in the connected mailbox; nothing is sent',
  });
  const recipe: ILaunchRecipe = {
    definitionId: 'catch-up-on-mailbox',
    revision: 1,
    title: 'Catch up on a connected mailbox',
    pages: [],
    instructions: () => 'Summarise the recent mail.',
  };
  const mailBody = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
    idempotencyKey: keyOf(1),
    inputs: { period: 'Last day' },
    ...change,
  });

  const standIn = async (host: string) => {
    const mail = await startStandInConnector({
      access: { token: TOKEN },
      tools: [{ name: 'search_mail', annotations: { readOnlyHint: true }, run: () => 'none' }],
      publicBase: `https://${host}`,
    });
    closers.push(mail.close);
    return mail;
  };

  /** The host with one verified mail tool and the mail service it can reach (two when asked), and no connector yet. */
  async function mailWorld(options: { twoServices?: boolean } = {}) {
    const mail = await standIn(HOST);
    const other = options.twoServices === true ? await standIn(OTHER_HOST) : undefined;
    harness = await startHarness({
      gui: true,
      webRoot: createFixtureWebRoot(),
      browserAvailable: () => false,
      connectorBindingSpecs: [
        searchOn(HOST),
        ...(other === undefined ? [] : [searchOn(OTHER_HOST)]),
      ],
      taskLaunch: { recipes: [recipe], capabilityTools: { 'mail.search': [] } },
      connectorNetwork: {
        fetch: virtualHostFetch({
          [HOST]: mail.port,
          ...(other === undefined ? {} : { [OTHER_HOST]: other.port }),
        }),
        lookup: async () => ['203.0.113.10'],
      },
    });
    harness.model.script({ text: 'Nothing needs your attention.' });
    const probe = withWords(await startProbe(harness));
    /** Signs a mail connector in; this is setup, so each call is checked, not recorded. */
    const signIn = async (title: string, host = HOST): Promise<string> => {
      const made = await probe.client.send('POST', 'connectors', {
        title,
        kind: 'mail',
        endpoint: `https://${host}/mcp`,
        auth: 'token',
      });
      expect(made, JSON.stringify(made.body)).toMatchObject({ status: 200 });
      const id = bodyOf(made).connector.id as string;
      expect(
        (await probe.client.send('POST', `connectors/${id}/connect`, { token: TOKEN })).status,
      ).toBe(200);
      return id;
    };
    return { harness, probe, signIn };
  }

  it('answers 202 with the waiting request and its steps, and the same for a retry and another key', async () => {
    const { probe } = await mailWorld();
    const { call } = probe;
    await call('definitions', 'GET', 'tasks/definitions');
    const first = await call('start', 'POST', MAIL_START, mailBody());
    expect(first.status).toBe(202);
    await call('start retry', 'POST', MAIL_START, mailBody());
    await call('start second key', 'POST', MAIL_START, mailBody({ idempotencyKey: keyOf(2) }));
    await call(
      'start same key for other values',
      'POST',
      MAIL_START,
      mailBody({ inputs: { period: 'Last week' } }),
    );
    await call(
      'start input the task does not ask for',
      'POST',
      MAIL_START,
      mailBody({
        idempotencyKey: keyOf(3),
        inputs: { period: 'Last day', folder: 'all' },
      }),
    );
    await call(
      'start a task the host has no way to start',
      'POST',
      'tasks/definitions/prepare-my-week/start',
      {
        idempotencyKey: keyOf(4),
        inputs: { days: 7 },
      },
    );
    const id = bodyOf(first).launch.id as string;
    await call('launch waiting', 'GET', `tasks/launches/${id}`);
    await call('launches', 'GET', 'tasks/launches');
    await call('goals', 'GET', 'goals');
    await probe.record('tasks-setup-start');
  });

  it('takes account, confirm and cancel with exactly their fields and refuses what is not waiting for it', async () => {
    const { probe } = await mailWorld();
    const { call } = probe;
    const first = await call('start', 'POST', MAIL_START, mailBody());
    expect(first.status).toBe(202);
    const base = `tasks/launches/${bodyOf(first).launch.id as string}`;
    // The fields each route takes.
    await call('account no fields', 'POST', `${base}/account`, {});
    await call('account extra field', 'POST', `${base}/account`, {
      connectorId: 'connector-x',
      extra: 1,
    });
    await call('account id not text', 'POST', `${base}/account`, { connectorId: 7 });
    await call('account id not an id', 'POST', `${base}/account`, { connectorId: 'Work mail' });
    await call('account body is a list', 'POST', `${base}/account`, []);
    await call('account without a body', 'POST', `${base}/account`);
    await call('account wrong field', 'POST', `${base}/account`, { reviewDigest: DIGEST });
    await call('confirm extra field', 'POST', `${base}/confirm`, {
      reviewDigest: DIGEST,
      extra: 1,
    });
    await call('confirm digest too short', 'POST', `${base}/confirm`, { reviewDigest: 'short' });
    await call('confirm digest not text', 'POST', `${base}/confirm`, { reviewDigest: 7 });
    await call('confirm no fields', 'POST', `${base}/confirm`, {});
    await call('cancel with a field', 'POST', `${base}/cancel`, { now: true });
    await call('cancel body is text', 'POST', `${base}/cancel`, 'cancel');
    // Valid in form, but not what the request waits for.
    await call('account that is not offered', 'POST', `${base}/account`, {
      connectorId: 'connector-ghost',
    });
    await call('confirm a request that is not in review', 'POST', `${base}/confirm`, {
      reviewDigest: DIGEST,
    });
    await call('launch still waiting', 'GET', base);
    // Cancelling ends it, and a second click is the same answer.
    await call('cancel', 'POST', `${base}/cancel`, {});
    await call('cancel again', 'POST', `${base}/cancel`, {});
    await call('launch cancelled', 'GET', base);
    await call('account on a cancelled launch', 'POST', `${base}/account`, {
      connectorId: 'connector-ghost',
    });
    await call('confirm on a cancelled launch', 'POST', `${base}/confirm`, {
      reviewDigest: DIGEST,
    });
    await call('start retry of a cancelled request', 'POST', MAIL_START, mailBody());
    await call(
      'start again for the same work',
      'POST',
      MAIL_START,
      mailBody({ idempotencyKey: keyOf(2) }),
    );
    await call('launches', 'GET', 'tasks/launches');
    await call('goals', 'GET', 'goals');
    await probe.record('tasks-setup-refused-and-cancelled');
  });

  it('goes to review when the sign-in is done, and starts only on a confirmation of what was shown', async () => {
    const { harness: target, probe, signIn } = await mailWorld();
    const { call } = probe;
    const first = await call('start', 'POST', MAIL_START, mailBody());
    expect(first.status).toBe(202);
    const base = `tasks/launches/${bodyOf(first).launch.id as string}`;
    await signIn('Work mail');
    const review = await call('launch in review', 'GET', base);
    expect(bodyOf(review).launch.status).toBe('review');
    await call('launch in review again', 'GET', base);
    await call('confirm another digest while in review', 'POST', `${base}/confirm`, {
      reviewDigest: DIGEST,
    });
    await call('account on a launch in review', 'POST', `${base}/account`, {
      connectorId: 'connector-ghost',
    });
    await call('start retry in review', 'POST', MAIL_START, mailBody());
    await call('confirm', 'POST', `${base}/confirm`, {
      reviewDigest: bodyOf(review).launch.reviewDigest as string,
    });
    await settled(target);
    await call('confirm again', 'POST', `${base}/confirm`, {
      reviewDigest: bodyOf(review).launch.reviewDigest as string,
    });
    await call('cancel after the start', 'POST', `${base}/cancel`, {});
    await call('launch after the run', 'GET', base);
    await call('start retry after the run', 'POST', MAIL_START, mailBody());
    await call('goals', 'GET', 'goals');
    // The goal made for the launch carries the launch as typed data; the API does not show it.
    expect(
      (await target.capabilities.goals.list()).map((goal) => goal.launch !== undefined),
    ).toEqual([true]);
    await call('definitions after the start', 'GET', 'tasks/definitions');
    await probe.record('tasks-setup-review-confirmed');
  });

  it('refuses a confirmation of access that is not the one shown, and keeps the request in review', async () => {
    const { probe, signIn } = await mailWorld();
    const { call } = probe;
    const first = await call('start', 'POST', MAIL_START, mailBody());
    const base = `tasks/launches/${bodyOf(first).launch.id as string}`;
    await signIn('Work mail');
    const review = await call('launch in review', 'GET', base);
    expect(bodyOf(review).launch.status).toBe('review');
    await call('confirm another digest', 'POST', `${base}/confirm`, { reviewDigest: DIGEST });
    await call('launch after the refusal', 'GET', base);
    await call('cancel in review', 'POST', `${base}/cancel`, {});
    await call('goals', 'GET', 'goals');
    await probe.record('tasks-setup-review-refused');
  });

  it('asks which account when there are two, and starts on the one chosen', async () => {
    const { harness: target, probe, signIn } = await mailWorld({ twoServices: true });
    const { call } = probe;
    const home = await signIn('Home mail', HOST);
    const work = await signIn('Work mail', OTHER_HOST);
    const first = await call('start', 'POST', MAIL_START, mailBody());
    expect(first.status).toBe(202);
    const base = `tasks/launches/${bodyOf(first).launch.id as string}`;
    const waiting = await call('launch waiting for a choice', 'GET', base);
    expect(bodyOf(waiting).launch.steps[0].type).toBe('choose-account');
    await call('account that is not offered', 'POST', `${base}/account`, {
      connectorId: 'connector-ghost',
    });
    await call('confirm before a choice', 'POST', `${base}/confirm`, { reviewDigest: DIGEST });
    const chosen = await call('account', 'POST', `${base}/account`, { connectorId: home });
    await settled(target);
    await call('account again', 'POST', `${base}/account`, { connectorId: work });
    await call('launch after the run', 'GET', base);
    await call('goals', 'GET', 'goals');
    // The goal made for the launch carries the launch as typed data; the API does not show it.
    expect(
      (await target.capabilities.goals.list()).map((goal) => goal.launch !== undefined),
    ).toEqual([true]);
    expect([bodyOf(chosen).launch.status]).toEqual(['launched']);
    await probe.record('tasks-setup-account-chosen');
  });
});
