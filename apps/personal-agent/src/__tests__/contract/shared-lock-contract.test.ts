/**
 * What each cross-process lock does when it cannot be taken: how long it waits, which error class and message
 * its caller gets, and the status a person's request ends with when it reaches that lock. Agents that share a
 * state directory take these locks, and every caller turns the error class it expects into a status, so the
 * class a lock throws is part of what the callers rely on, not an implementation detail. Each lock is held by
 * the test itself through the host, as another agent on the state folder holds it; the waiting runs on fake
 * timers, so its length is exact.
 *
 * The recordings state what the locks do, not what they ought to do: an oddity stays recorded as it is.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import { leaveProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';

import { ConnectorRefusedError } from '../../connectors/book.js';
import { GoalRefusedError } from '../../goals/book.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentPresence } from '../../base/host/node/presence.js';
import { createApprovalCancellations } from '../../goals/cancellations.js';
import { createCaseReactions } from '../../cases/reactions.js';
import { createCaseActionScope } from '../../connectors/tool-scope.js';
import { createConversationForgetting } from '../../conversations/forgetting.js';
import { createSharedFeedStore } from '../../goals/feed-store.js';
import { createSideChatBook } from '../../conversations/side-chats.js';
import { LOCK_FOLDER, createStateFiles } from '../../base/host/node/state-files.js';
import { describeReply, expectGolden, scrub, stateNames } from '../../testing/api-probe.js';
import { startHarness } from '../../testing/harness.js';

import type { IApiReply, IHarness } from '../../testing/harness.js';
import { createUnitActivity } from '../../base/unit/activity.js';

const WAIT_STEP_MS = 50;
/** The real timer, taken before any test fakes the global one: the real work between two waiting steps needs real time. */
const realSetTimeout = globalThis.setTimeout;
const REAL_LIMIT_MS = 40_000;
/** The wait of the shared lock, of the connector settings lock and of the agent startup lock. */
const WAIT_MS = 100 * WAIT_STEP_MS;
/** The wait for the lock of one connector's settings. */
const CONNECTOR_WAIT_MS = 300 * WAIT_STEP_MS;

const releases: (() => void)[] = [];
/** The shared lock refuses with the goal refusal class: the one the shared stores' own flows expect. */
const refuse = (reason: string): GoalRefusedError => new GoalRefusedError(reason);

const directories: string[] = [];
let harness: IHarness | undefined;
afterEach(async () => {
  vi.useRealTimers();
  for (const release of releases.splice(0)) release();
  await harness?.close();
  harness = undefined;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A state directory under its real name, so that the recordings name its files alike everywhere. */
function stateDirectory(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'shared-lock-')));
  directories.push(directory);
  return directory;
}

/** Where the lock of that name stands on the disk while it is held. */
const lockFile = (folder: string, name: string): string =>
  join(folder, LOCK_FOLDER, `${name}.owner`);

/** Takes a folder's lock the way an agent does and keeps it until released or until the test ends. */
function hold(folder: string, name: string): () => void {
  const held = createStateFiles(folder, { tighten: false }).tryLock(name, refuse);
  if (held === undefined) throw new Error(`The lock ${name} of ${folder} was not free`);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    held.release();
  };
  releases.push(release);
  return release;
}

interface IErrorFacts {
  readonly name: string;
  readonly goalRefused: boolean;
  readonly connectorRefused: boolean;
  readonly message: string;
}

/** What a caller can tell about a thrown value: its class, which refusal classes it belongs to, its text. */
function factsOf(error: unknown, directory: string): IErrorFacts | { readonly notAnError: string } {
  if (!(error instanceof Error)) return { notAnError: String(error) };
  return {
    name: error.constructor.name,
    goalRefused: error instanceof GoalRefusedError,
    connectorRefused: error instanceof ConnectorRefusedError,
    message: scrub(error.message, { scrub: stateNames(directory) }),
  };
}

interface IFinished {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: unknown;
}

function watch(start: () => Promise<unknown>): () => IFinished | undefined {
  let finished: IFinished | undefined;
  start().then(
    (value) => {
      finished = { ok: true, value };
    },
    (error: unknown) => {
      finished = { ok: false, error };
    },
  );
  return () => finished;
}

/**
 * Runs a call that waits on a lock with the waiting timers under the test's control, and checks that it
 * finishes at exactly `ms`: not a step before, and by that step. Only the lock's own timers are faked.
 */
async function finishedAt(start: () => Promise<unknown>, ms: number): Promise<IFinished> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const finished = watch(start);
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(finished(), `finished before ${ms} ms`).toBeUndefined();
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(finished(), `not finished at ${ms} ms`).toBeDefined();
    return finished()!;
  } finally {
    vi.useRealTimers();
  }
}

/**
 * Runs a call through the whole agent, where other work between its steps takes real time: the fake clock
 * moves by one waiting step only while a waiting timer is pending, so the real work before and between the
 * waits (file system calls take longer on some machines) never uses up the time the lock may wait. The time the
 * lock waited is returned.
 */
async function finishedWithin(
  start: () => Promise<unknown>,
  limitMs: number,
): Promise<{ readonly finished: IFinished; readonly elapsedMs: number }> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const finished = watch(start);
    let elapsedMs = 0;
    const began = performance.now();
    while (
      finished() === undefined &&
      elapsedMs < limitMs &&
      performance.now() - began < REAL_LIMIT_MS
    ) {
      if (vi.getTimerCount() > 0) {
        await vi.advanceTimersByTimeAsync(WAIT_STEP_MS);
        elapsedMs += WAIT_STEP_MS;
      }
      await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
    }
    expect(finished(), `not finished within ${limitMs} ms of waiting`).toBeDefined();
    return { finished: finished()!, elapsedMs };
  } finally {
    vi.useRealTimers();
  }
}

/** The outcome of a call that finishes at exactly `ms`, written the way the recordings carry it. */
async function recordAt(
  start: () => Promise<unknown>,
  ms: number,
  directory: string,
  lock?: string,
): Promise<Record<string, unknown>> {
  const finished = await finishedAt(start, ms);
  return {
    ...(lock !== undefined && { lock: relative(directory, lock) }),
    waitedMs: ms,
    ...(finished.ok
      ? { returned: finished.value ?? null }
      : { thrown: factsOf(finished.error, directory) }),
  };
}

describe('the shared lock', () => {
  it('refuses with the goal refusal class after its wait, and passes everything else through', async () => {
    const directory = stateDirectory();
    const files = createStateFiles(directory, { tighten: false });
    const lockOf = (name: string) => files.lock(name, 'The example', refuse);
    const results: Record<string, unknown> = {};

    hold(directory, 'held');
    results['held by another holder'] = await recordAt(
      () => lockOf('held')(async () => 'ran'),
      WAIT_MS,
      directory,
      lockFile(directory, 'held'),
    );

    // A lock that an agent of another machine left is never taken, however old it is.
    leaveProcessMarker(join(directory, LOCK_FOLDER), 'foreign', {
      hostname: 'another-host',
      bootId: 'another-boot',
    });
    results['left by an agent of another machine'] = await recordAt(
      () => lockOf('foreign')(async () => 'ran'),
      WAIT_MS,
      directory,
      lockFile(directory, 'foreign'),
    );

    // A lock that an agent of this machine left when it ended is taken at once.
    leaveProcessMarker(join(directory, LOCK_FOLDER), 'left');
    results['left by an agent that ended here'] = await recordAt(
      () => lockOf('left')(async () => 'ran'),
      0,
      directory,
      lockFile(directory, 'left'),
    );

    // The holder lets go in the middle of the wait: the next attempt gets the lock and the work runs.
    const freed = hold(directory, 'freed');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let ran = false;
      const finished = watch(() =>
        lockOf('freed')(async () => {
          ran = true;
          return 'ran';
        }),
      );
      await vi.advanceTimersByTimeAsync(120);
      expect(ran).toBe(false);
      freed();
      await vi.advanceTimersByTimeAsync(29);
      expect(finished(), 'finished before the attempt after the release').toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      results['freed during the wait'] = {
        waitedMs: 150,
        ran,
        ...(finished()?.ok === true ? { returned: finished()!.value } : { finished: false }),
      };
    } finally {
      vi.useRealTimers();
    }

    // An error of the work reaches the caller as it is, and the lock is free afterwards.
    results['the work fails'] = {
      ...(await recordAt(
        () =>
          lockOf('failing')(async () => {
            throw new Error('the work failed');
          }),
        0,
        directory,
      )),
      freeAfterwards: (() => {
        const again = files.tryLock('failing', refuse);
        again?.release();
        return again !== undefined;
      })(),
    };

    // A folder whose locks have nowhere to stand cannot be locked: the words of whoever asks, with no wait.
    mkdirSync(join(directory, 'unmakeable'));
    writeFileSync(join(directory, 'unmakeable', LOCK_FOLDER), '');
    results['the lock cannot be made'] = await recordAt(
      () =>
        createStateFiles(join(directory, 'unmakeable'), { tighten: false }).lock(
          'write',
          'The example',
          refuse,
        )(async () => 'ran'),
      0,
      directory,
    );

    await expectGolden(results, 'shared-lock-primitive');
  });
});

describe('the stores that take a lock', () => {
  it('records the lock each takes, how long it waits, and the error its caller gets', async () => {
    const directory = stateDirectory();
    const results: Record<string, unknown> = {};

    // The feed: the goal store every feed read and write goes through.
    const feed = createSharedFeedStore(createStateFiles(directory, { tighten: false }));
    const feedLock = lockFile(directory, 'feed-write');
    hold(directory, 'feed-write');
    results['the feed :: list'] = await recordAt(
      () => feed.listFeed(10),
      WAIT_MS,
      directory,
      feedLock,
    );
    results['the feed :: read one'] = await recordAt(
      () => feed.getFeedItem('feed-a'),
      WAIT_MS,
      directory,
      feedLock,
    );

    // The reactions of cases: a reconcile refuses, and the summary goes on without it.
    const reactionsDirectory = join(directory, 'case-reactions');
    const reactions = createCaseReactions({
      files: createStateFiles(reactionsDirectory),
      kindOf: async () => undefined,
      card: async () => undefined,
    });
    const reactionsLock = lockFile(reactionsDirectory, 'write');
    hold(reactionsDirectory, 'write');
    results['case reactions :: reconcile'] = await recordAt(
      () => reactions.reconcile(),
      WAIT_MS,
      directory,
      reactionsLock,
    );
    const summary = await recordAt(() => reactions.summary(), WAIT_MS, directory, reactionsLock);
    results['case reactions :: summary'] = {
      ...summary,
      returned: Object.keys(summary['returned'] as object),
    };

    // Forgetting: the search through the saved conversations, one agent at a time.
    const forgetting = createConversationForgetting({
      activity: createUnitActivity(),
      stateDir: directory,
      root: createStateFiles(directory, { tighten: false }),
      sideChats: createSideChatBook(createStateFiles(join(directory, 'side-chats'))),
    });
    const forgetLock = lockFile(directory, 'forget-reach');
    hold(directory, 'forget-reach');
    try {
      results['forgetting :: reach'] = await recordAt(
        () => forgetting.reach.reach([{ text: 'The vault code is 4471-ZETA', kind: 'claim' }]),
        WAIT_MS,
        directory,
        forgetLock,
      );
    } finally {
      forgetting.dispose();
    }

    // The settings of connectors and of cases: the same scope, over two directories.
    for (const name of ['case-action-scope', 'cases']) {
      const scope = createCaseActionScope(createStateFiles(join(directory, name)));
      // The locks of a scope stand beside its folder, named after it.
      const real = realpathSync(join(directory, name));
      const beside = dirname(real);
      const named = (suffix: string): string => `${basename(real)}-${suffix}`;
      const settings = lockFile(beside, named('connector-settings'));
      hold(beside, named('connector-settings'));
      results[`${name} :: exclusive`] = await recordAt(
        () => scope.exclusive(async () => 'ran'),
        WAIT_MS,
        directory,
        settings,
      );
      results[`${name} :: tryExclusive`] = await recordAt(
        () => scope.tryExclusive(async () => 'ran'),
        0,
        directory,
        settings,
      );
      const connector = lockFile(beside, named('connector-a'));
      hold(beside, named('connector-a'));
      results[`${name} :: exclusiveConnector`] = await recordAt(
        () => scope.exclusiveConnector('connector-a', async () => 'ran'),
        CONNECTOR_WAIT_MS,
        directory,
        connector,
      );
      const dispatch = lockFile(beside, named('connector-a.dispatch'));
      hold(beside, named('connector-a.dispatch'));
      results[`${name} :: withDispatch`] = (() => {
        try {
          return {
            lock: relative(directory, dispatch),
            returned: scope.withDispatch('connector-a', () => 'ran'),
          };
        } catch (error) {
          return { lock: relative(directory, dispatch), thrown: factsOf(error, directory) };
        }
      })();
    }

    // The agent's presence: the lock that keeps two agents from starting up and recovering together.
    const presence = createAgentPresence(directory);
    const startup = lockFile(join(directory, '.agent-presence'), 'startup');
    hold(join(directory, '.agent-presence'), 'startup');
    try {
      results['agent presence :: whenAlone'] = await recordAt(
        () => presence.whenAlone(async () => undefined),
        WAIT_MS,
        directory,
        startup,
      );
      results['agent presence :: enter'] = await recordAt(
        () => presence.enter(async () => undefined),
        WAIT_MS,
        directory,
        startup,
      );
    } finally {
      presence.close();
    }

    await expectGolden(results, 'shared-lock-users');
  });

  // Durable approvals are not offered on every platform, and the record then has no lock to take.
  it.skipIf(process.platform === 'win32')(
    'records the lock an approval cancellation takes, and the error its caller gets',
    async () => {
      const directory = stateDirectory();
      const cancellations = createApprovalCancellations(
        createStateFiles(directory, { tighten: false }),
      );
      const identity = {
        id: 'feed-a',
        goalId: 'goal-a',
        runId: 'run-a',
        tool: 'BrowserSubmit',
        detail: 'https://example.com/form',
      };
      const lock = lockFile(directory, 'feed-write');
      hold(directory, 'feed-write');
      const results = {
        'approval cancellation :: authorize': await recordAt(
          () =>
            cancellations.authorize(
              identity,
              'approved',
              () => true,
              () => undefined,
            ),
          WAIT_MS,
          directory,
          lock,
        ),
        'approval cancellation :: finish': await recordAt(
          () => cancellations.finish(identity),
          WAIT_MS,
          directory,
          lock,
        ),
      };
      await expectGolden(results, 'shared-lock-approval-cancellation');
    },
  );
});

describe('what a request ends with when it reaches a lock that is held', () => {
  it('answers each route with the status of the error its lock throws', async () => {
    harness = await startHarness({
      // No Chromium and no network are assumed: a recording must not depend on the machine it was made on.
      browserAvailable: () => false,
      connectorRegistryUrl: null,
    });
    const started = harness;
    const state = realpathSync(started.stateDir);
    const ids: string[] = [];
    const reply = (method: string, path: string, body?: unknown): Promise<IApiReply> =>
      started.capabilities.api({
        method,
        path: `/${path}`,
        segments: path.split('/'),
        query: new URLSearchParams(),
        body,
      });
    /** A call that only prepares a scene: it has to work, or the scene is not the one the test names. */
    const setUp = async (method: string, path: string, body?: unknown) => {
      const answered = await reply(method, path, body);
      expect(answered.status, `${method} ${path}: ${JSON.stringify(answered.body)}`).toBe(200);
      return answered.body as Record<string, any>;
    };

    await setUp('POST', 'wiki/pages', {
      title: 'Mina',
      kind: 'person',
      text: 'Mina drinks green tea',
    });
    const connectorId = (
      await setUp('POST', 'connectors', {
        title: 'Notes',
        kind: 'notes',
        endpoint: 'https://notes.example.test/mcp',
        auth: 'none',
      })
    )['connector'].id as string;
    const report = await started.capabilities.goals.post({
      kind: 'report',
      title: 'Done',
      body: 'Nothing to decide.',
    });
    const approvals = await Promise.all(
      ['https://example.com/form', 'https://example.com/other'].map((detail) =>
        started.capabilities.goals.post({
          kind: 'approval',
          title: 'Send a note',
          body: 'Nothing is waiting on this one.',
          approval: { tool: 'BrowserSubmit', detail, state: 'pending' },
        }),
      ),
    );
    const { case: opened } = await started.capabilities.cases.open({
      title: 'New sign-in to your account',
      noticed: 'A mail from Example says a new sign-in happened from Seoul at 10:02.',
      source: 'mail:message-1',
    });
    const { item: question } = await started.capabilities.cases.ask(opened.id, {
      question: 'Did you sign in just now?',
      options: ['Yes, it was me', 'No'],
    });
    ids.push(connectorId, report.id, opened.id, question.id, ...approvals.map((item) => item.id));

    const results: Record<string, unknown> = {};
    const waited: Record<string, boolean> = {};
    /**
     * One request with a lock held, recorded under `label`; `waited` says whether it waited the lock out. The
     * lock is named as `folder/name`, the folder inside the state directory.
     */
    const whileHeld = async (
      label: string,
      lock: string,
      method: string,
      path: string,
      body?: unknown,
    ): Promise<void> => {
      const release = hold(join(state, dirname(lock)), basename(lock));
      try {
        const { finished, elapsedMs } = await finishedWithin(
          () => reply(method, path, body),
          2 * CONNECTOR_WAIT_MS,
        );
        results[label] = finished.ok
          ? describeReply(finished.value as IApiReply, { scrub: stateNames(state), mask: ids })
          : { thrown: factsOf(finished.error, state) };
        waited[label] = elapsedMs >= WAIT_MS;
      } finally {
        release();
      }
    };

    await whileHeld('goal ledger :: create a goal', './goal-write', 'POST', 'goals', {
      title: 'Watch the weather',
      instructions: 'Look at the forecast.',
    });
    await whileHeld('feed :: read the feed', './feed-write', 'GET', 'feed');
    await whileHeld('feed :: dismiss an item', './feed-write', 'POST', `feed/${report.id}/dismiss`);
    await whileHeld(
      'connector settings :: add a connector',
      './case-action-scope-connector-settings',
      'POST',
      'connectors',
      { title: 'Calendar', kind: 'calendar', endpoint: 'https://calendar.example.test/mcp' },
    );
    await whileHeld(
      'connector settings :: open the case actions of a connector',
      './case-action-scope-connector-settings',
      'POST',
      `connectors/${connectorId}/case-actions`,
      { open: true },
    );
    await whileHeld(
      'connector settings :: read the connectors',
      './case-action-scope-connector-settings',
      'GET',
      'connectors',
    );
    await whileHeld(
      'case ledger :: answer a question',
      './cases-connector-settings',
      'POST',
      `feed/${question.id}/answer`,
      { choice: 'No' },
    );
    await whileHeld('case ledger :: read the cases', './cases-connector-settings', 'GET', 'cases');
    await whileHeld(
      'case reactions :: read the reactions',
      'case-reactions/write',
      'GET',
      'cases/reactions',
    );
    await whileHeld(
      'agent startup :: approve an approval nothing waits on',
      '.agent-presence/startup',
      'POST',
      `feed/${approvals[0]!.id}/approve`,
    );
    await whileHeld(
      'agent startup :: deny an approval nothing waits on',
      '.agent-presence/startup',
      'POST',
      `feed/${approvals[1]!.id}/deny`,
    );
    await whileHeld('forgetting :: forget a page', './forget-reach', 'POST', 'wiki/forget', {
      pageId: 'mina',
    });

    await expectGolden({ ...results, '~waitedOutTheLock': waited }, 'shared-lock-routes');
  }, 60_000);
});
