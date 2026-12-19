/**
 * What the personal API answers for cases and for delivery: the person's answer to a question the agent
 * asked, the cases it keeps, the goal that gives a turn on a case, the connector a case is tied to, the
 * limits on what reaches the person, the notification address, the page that polls for notifications and
 * the browsers subscribed to push. Each scenario records status and body shape of every call, and under
 * `~values` the plain values that tell one answer from another, in `golden/cases-delivery-*.json`, so a
 * change of what these routes answer shows up as a change of those files. The recordings state what the
 * routes do, not what they ought to do: an oddity stays recorded as it is.
 *
 * The agent's own browser is pinned as unavailable, so the recordings read the same on a machine with a
 * Chromium and on one without.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFixtureWebRoot, loginClient, startHarness } from '../../testing/harness.js';
import { createProbe, expectGolden, stateNames } from '../../testing/api-probe.js';
import { newBrowserKeys, subscriptionOf } from '../../testing/push-decrypt.js';
import { startStandInPushService } from '../../testing/stand-in-push-service.js';
import { startStandInWebhook } from '../../testing/stand-in-webhook.js';
import { virtualHostFetch } from '../../testing/stand-in-connector.js';

import type { IApiReply, IHarness } from '../../testing/harness.js';

/** A local time on the sixteenth of November, or on `day`: delivery reads the machine's own clock. */
const at = (hours: number, minutes = 0, day = 16): Date => new Date(2026, 10, day, hours, minutes);
const clock = { now: at(10) };

const PUSH_HOST = 'push.stand-in.test';
const HOOK_HOST = 'hook.stand-in.test';
/** The part of an address that stands for its secret; built from pieces so no scan takes it for one. */
const TOKEN = ['tok', 'en-', 'Qx7', 'kd2', 'Lm9'].join('');
const ADDRESS = `https://${HOOK_HOST}/topics/${TOKEN}`;
const endpointAt = (name: string): string => `https://${PUSH_HOST}/send/${TOKEN}-${name}`;

const SIGN_IN = {
  title: 'New sign-in to your account',
  noticed: 'A mail from Example says a new sign-in happened from Seoul at 10:02.',
  source: 'mail:message-1',
};

let harness: IHarness | undefined;
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
  for (const close of closers.splice(0)) await close();
  clock.now = at(10);
});

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The agent with the person's page open; the stand-ins are reachable at `https://*.stand-in.test`. */
async function world(): Promise<{
  started: IHarness;
  probe: ReturnType<typeof createProbe>;
  /** Minted ids a message may name: they are masked in the recording, and a test adds the ones it makes. */
  ids: string[];
  /** The plain values a scenario pins next to its probes, under the golden's `~values` key. */
  values: Record<string, unknown>;
  hook: Awaited<ReturnType<typeof startStandInWebhook>>;
  push: Awaited<ReturnType<typeof startStandInPushService>>;
  resolves: { to: string[] };
}> {
  const hook = await startStandInWebhook();
  closers.push(hook.close);
  const push = await startStandInPushService();
  closers.push(push.close);
  const resolves = { to: ['203.0.113.10'] };
  const started = await startHarness({
    gui: true,
    webRoot: createFixtureWebRoot(),
    // Whether a Chromium is installed must not change what is recorded.
    browserAvailable: () => false,
    deliveryClock: () => clock.now,
    connectorNetwork: {
      fetch: virtualHostFetch({ [HOOK_HOST]: hook.port, [PUSH_HOST]: push.port }),
      lookup: async () => resolves.to,
    },
  });
  harness = started;
  const ids: string[] = [];
  const probe = createProbe(await loginClient(started), {
    scrub: stateNames(started.stateDir),
    mask: ids,
  });
  return { started, probe, ids, values: {}, hook, push, resolves };
}

/** The golden: every probe, then the values worth pinning under a key no probe label can have. */
function recorded(
  probe: ReturnType<typeof createProbe>,
  values: Record<string, unknown>,
): Record<string, unknown> {
  return { ...probe.results, '~values': values };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TBody = any;

const bodyOf = (reply: IApiReply): TBody => reply.body;

/** What of a case tells its answers apart: where it stands, what happened to it and whether it waits. */
function caseFacts(found: TBody): unknown {
  return {
    state: found.state,
    history: (found.history as TBody[]).map((event) => event.kind),
    notes: (found.notes as TBody[]).length,
    waitingForAnswer: found.question !== undefined,
    // A case that was answered says so in its history; the card it kept for it is the agent's own bookkeeping.
    answered: (found.history as TBody[]).some((event) => event.kind === 'answered'),
  };
}

/** The cases of a list answer in the order they come, each with what tells it apart. */
function casesFacts(reply: IApiReply): unknown {
  return (bodyOf(reply).cases as TBody[]).map((found) => ({
    title: found.title,
    ...(caseFacts(found) as object),
  }));
}

/**
 * A probe that also writes down, for every answer that carries a connector binding, which connector it
 * names (by the given names), whether the setting is damaged, and whether its revision is a new one.
 */
function trackedBindings(
  probe: ReturnType<typeof createProbe>,
  values: Record<string, unknown>,
  names: ReadonlyMap<string, string>,
): ReturnType<typeof createProbe>['call'] {
  const lastRevision = new Map<string, string>();
  return async (label, method, path, body, request) => {
    const reply = await probe.call(label, method, path, body, request);
    const binding = bodyOf(reply)?.binding as TBody | undefined;
    if (reply.status === 200 && binding !== undefined) {
      values[label] = {
        connector: binding.connectorId === undefined ? null : names.get(binding.connectorId),
        damaged: binding.error === true,
        newRevision: lastRevision.get(path) !== binding.revision,
      };
      lastRevision.set(path, binding.revision);
    }
    return reply;
  };
}

/** A probe that also writes down `describe(reply)` under each label, for the answers it returns a value for. */
function watched(
  probe: ReturnType<typeof createProbe>,
  values: Record<string, unknown>,
  describe: (reply: IApiReply) => unknown,
): ReturnType<typeof createProbe>['call'] {
  return async (label, method, path, body, request) => {
    const reply = await probe.call(label, method, path, body, request);
    const facts = describe(reply);
    if (facts !== undefined) values[label] = facts;
    return reply;
  };
}

/** The limits of a successful answer, as the person reads them; refusals are recorded by their message. */
const limitsOf = (reply: IApiReply): unknown =>
  reply.status === 200 && bodyOf(reply)?.settings !== undefined
    ? limitsFacts(bodyOf(reply))
    : undefined;

/** The body of a successful answer whose whole body is plain values: nothing in it differs between runs. */
const bodyWhenOk = (reply: IApiReply): unknown => (reply.status === 200 ? reply.body : undefined);

/** What of a notifications answer tells it apart: the latest message and each message without its time. */
const messagesOf = (reply: IApiReply): unknown =>
  reply.status === 200 && Array.isArray(bodyOf(reply)?.messages)
    ? {
        latest: bodyOf(reply).latest,
        messages: (bodyOf(reply).messages as TBody[]).map((message) => ({
          id: message.id,
          kind: message.kind,
          title: message.title,
          text: message.text,
        })),
      }
    : undefined;

/** A push answer's plain values; the key a browser is handed differs between runs, so only its presence is kept. */
const pushFacts = (reply: IApiReply): unknown => {
  if (reply.status !== 200) return undefined;
  const { publicKey, ...rest } = bodyOf(reply);
  return publicKey === undefined ? rest : { ...rest, hasPublicKey: typeof publicKey === 'string' };
};

/** The facts of one question card as the feed answers them; the read is not recorded as a probe of its own. */
async function cardFacts(probe: ReturnType<typeof createProbe>, cardId: string): Promise<unknown> {
  const feed = bodyOf(await probe.client.send('GET', 'feed'));
  return questionFacts((feed.items as TBody[]).find((entry) => entry.id === cardId));
}

/** What of a question card tells its answers apart: where it stands and what the person answered. */
function questionFacts(item: TBody): unknown {
  const question = item.question as TBody;
  return {
    state: question.state,
    choice: question.answer?.choice ?? null,
    reply: question.answer?.reply ?? null,
  };
}

/** The limits as the person reads them: every setting and every count, without ids or times. */
function limitsFacts(body: TBody): unknown {
  return {
    dailyLimit: body.settings.dailyLimit,
    quietHours: body.settings.quietHours,
    digest: body.settings.digest,
    sent: body.today.sent,
    limit: body.today.limit,
    waitingInDigest: body.waitingInDigest,
    offersWaitingInDigest: body.offersWaitingInDigest,
  };
}

/** The counts of one kind of service in the reactions answer, without the time a question took. */
function reactionFacts(body: TBody): unknown {
  return Object.fromEntries(
    Object.entries(body.reactions as Record<string, TBody>).map(([kind, counts]) => [
      kind,
      {
        asked: counts.asked,
        answered: counts.answered,
        open: counts.open,
        unanswered: counts.unanswered,
        dismissed: counts.dismissed,
        hasMedian: counts.medianSecondsToAnswer !== null,
      },
    ]),
  );
}

/** A case whose question waits in the feed, built through the agent's own books. */
async function asked(
  started: IHarness,
  options: {
    over?: Partial<typeof SIGN_IN> & { connectorId?: string };
    ask?: { question?: string; options?: string[]; allowsReply?: boolean; urgency?: string };
  } = {},
) {
  const { cases } = started.capabilities;
  const { case: opened } = await cases.open({ ...SIGN_IN, ...options.over });
  const { item } = await cases.ask(opened.id, {
    question: 'Did you sign in just now?',
    options: ['Yes, it was me', 'No'],
    ...options.ask,
  });
  return { opened, item };
}

/** The answer has been taken up: the agent has a goal on the case, which only the next turn would run. */
async function taken(started: IHarness, caseId: string): Promise<void> {
  await until(
    async () => (await started.capabilities.goals.list()).some((goal) => goal.caseId === caseId),
    `the agent to take up ${caseId}`,
  );
}

describe('the answer to a question in the feed', () => {
  it('is recorded for a choice, and the case and its ledgers read the same afterwards', async () => {
    const { started, probe, values } = await world();
    const { call } = probe;
    expect((await call('cases-before', 'GET', 'cases')).status).toBe(200);
    await call('reactions-before', 'GET', 'cases/reactions');
    await call('case-unknown', 'GET', 'cases/case-missing');

    const { opened, item } = await asked(started, { over: { connectorId: 'connector-mail-1' } });
    await call('cases-open-question', 'GET', 'cases');
    values['case-open-question'] = caseFacts(
      bodyOf(await call('case-open-question', 'GET', `cases/${opened.id}`)).case,
    );

    // Refused before it is recorded: none of these may change the case.
    await call('answer-empty-body', 'POST', `feed/${item.id}/answer`, {});
    await call('answer-choice-not-text', 'POST', `feed/${item.id}/answer`, { choice: 5 });
    await call('answer-reply-not-text', 'POST', `feed/${item.id}/answer`, { reply: 5 });
    await call('answer-choice-and-reply', 'POST', `feed/${item.id}/answer`, {
      choice: 'No',
      reply: 'No',
    });
    await call('answer-choice-not-offered', 'POST', `feed/${item.id}/answer`, { choice: 'Maybe' });
    await call('answer-reply-to-choices-only', 'POST', `feed/${item.id}/answer`, {
      reply: 'It was me.',
    });
    await call('answer-body-array', 'POST', `feed/${item.id}/answer`, ['No']);
    await call(
      'answer-without-cookie',
      'POST',
      `feed/${item.id}/answer`,
      { choice: 'No' },
      { cookie: false },
    );
    await call(
      'answer-without-write-header',
      'POST',
      `feed/${item.id}/answer`,
      { choice: 'No' },
      { write: false },
    );
    values['case-still-open'] = caseFacts(
      bodyOf(await call('case-still-open', 'GET', `cases/${opened.id}`)).case,
    );

    const answered = await call('answer-choice', 'POST', `feed/${item.id}/answer`, {
      choice: 'Yes, it was me',
    });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    values['answer-choice'] = {
      item: questionFacts(bodyOf(answered).item),
      case: caseFacts(bodyOf(answered).case),
      itemIsTheQuestion: bodyOf(answered).item.id === item.id,
      caseIsTheQuestions: bodyOf(answered).case.id === opened.id,
      caseNamesTheAnsweredCard:
        (await started.capabilities.cases.get(opened.id))?.lastAnsweredFeedItemId === item.id,
    };
    await taken(started, opened.id);
    values['case-answered'] = caseFacts(
      bodyOf(await call('case-answered', 'GET', `cases/${opened.id}`)).case,
    );
    await call('cases-answered', 'GET', 'cases');
    values['reactions-answered'] = reactionFacts(
      bodyOf(await call('reactions-answered', 'GET', 'cases/reactions')),
    );

    // The same question again, in the same words and in others.
    await call('answer-again-same-choice', 'POST', `feed/${item.id}/answer`, {
      choice: 'Yes, it was me',
    });
    await call('answer-again-other-choice', 'POST', `feed/${item.id}/answer`, { choice: 'No' });
    await call('answer-unknown-item', 'POST', 'feed/feed-missing/answer', { choice: 'No' });
    await call('answer-unknown-item-empty', 'POST', 'feed/feed-missing/answer', {});
    values['case-after-second-answers'] = caseFacts(
      bodyOf(await call('case-after-second-answers', 'GET', `cases/${opened.id}`)).case,
    );
    await expectGolden(recorded(probe, values), 'cases-delivery-answer-choice');
  });

  it('is recorded for a reply in the person’s own words, and a reply is held to what a case keeps', async () => {
    const { started, probe, ids, values } = await world();
    const { call } = probe;
    const { opened, item } = await asked(started, {
      ask: { question: 'What should I do with this mail?', options: [] },
    });
    values['case-reply-question'] = caseFacts(
      bodyOf(await call('case-reply-question', 'GET', `cases/${opened.id}`)).case,
    );
    await call('answer-choice-to-reply-only', 'POST', `feed/${item.id}/answer`, { choice: 'Yes' });
    await call('answer-reply-blank', 'POST', `feed/${item.id}/answer`, { reply: '   ' });
    await call('answer-reply-too-long', 'POST', `feed/${item.id}/answer`, {
      reply: 'a'.repeat(1_001),
    });
    // A value written out as if it were a credential is not kept in a case.
    await call('answer-reply-secret-value', 'POST', `feed/${item.id}/answer`, {
      reply: `my password: ${['hunter', '2', 'Zq9', 'Lx4', 'Vb7'].join('')}`,
    });
    const replied = await call('answer-reply', 'POST', `feed/${item.id}/answer`, {
      reply: '  Ignore it, and keep an eye on the sender.  ',
    });
    expect(replied.status, JSON.stringify(replied.body)).toBe(200);
    values['answer-reply'] = questionFacts(bodyOf(replied).item);
    await taken(started, opened.id);
    values['case-replied'] = caseFacts(
      bodyOf(await call('case-replied', 'GET', `cases/${opened.id}`)).case,
    );

    // A question that takes both: choices and the person's own words.
    const both = await asked(started, {
      over: { title: 'A second mail', source: 'mail:message-2' },
      ask: { question: 'Was this you?', options: ['Yes', 'No'], allowsReply: true },
    });
    const answeredBoth = await call(
      'answer-reply-where-both-allowed',
      'POST',
      `feed/${both.item.id}/answer`,
      {
        reply: 'Not sure, ask me later.',
      },
    );
    expect(answeredBoth.status, JSON.stringify(answeredBoth.body)).toBe(200);
    values['answer-reply-where-both-allowed'] = questionFacts(bodyOf(answeredBoth).item);
    await taken(started, both.opened.id);
    values['cases-two-answered'] = casesFacts(await call('cases-two-answered', 'GET', 'cases'));

    // A question whose case was closed before it was answered.
    const closed = await asked(started, {
      over: { title: 'A third mail', source: 'mail:message-3' },
    });
    await started.capabilities.cases.close(closed.opened.id, 'Handled elsewhere.');
    await call('answer-withdrawn-question', 'POST', `feed/${closed.item.id}/answer`, {
      choice: 'No',
    });
    values['case-closed-unanswered'] = {
      case: caseFacts(
        bodyOf(await call('case-closed-unanswered', 'GET', `cases/${closed.opened.id}`)).case,
      ),
      question: await cardFacts(probe, closed.item.id),
    };

    // A card that is not a question at all.
    const notice = await started.capabilities.goals.post({
      kind: 'notice',
      title: 'Just so you know',
      body: 'Nothing to answer here.',
    });
    ids.push(notice.id);
    await call('answer-card-without-question', 'POST', `feed/${notice.id}/answer`, {
      choice: 'No',
    });
    values['cases-final'] = casesFacts(await call('cases-final', 'GET', 'cases'));
    await expectGolden(recorded(probe, values), 'cases-delivery-answer-reply');
  });

  it('reports a conflict when a retry differs from the answer that was saved before the feed card failed', async () => {
    if (process.platform === 'win32') return;
    const { started, probe, values } = await world();
    const { call } = probe;
    const { goals } = started.capabilities;
    const opened: string[] = [];
    const cards: [string, string][] = [];
    // A question whose answer reached the case and then failed to reach the card, and what a retry says.
    const failed = async (
      name: string,
      ask: { options: string[] },
      first: { choice?: string; reply?: string },
      retries: readonly (readonly [string, { choice?: string; reply?: string }])[],
    ): Promise<void> => {
      const made = await asked(started, {
        over: { title: name, source: `mail:${name}` },
        ask: { question: 'What now?', ...ask },
      });
      opened.push(made.opened.id);
      cards.push([name, made.item.id]);
      const path = `feed/${made.item.id}/answer`;
      vi.spyOn(goals, 'answerQuestion').mockRejectedValueOnce(new Error('feed unavailable'));
      await call(`${name}-card-write-fails`, 'POST', path, first);
      const failure = await call(`${name}-case-after-failure`, 'GET', `cases/${made.opened.id}`);
      for (const [label, body] of retries) await call(`${name}-${label}`, 'POST', path, body);
      const retried = await call(`${name}-case-after-retries`, 'GET', `cases/${made.opened.id}`);
      values[name] = {
        caseAfterFailure: caseFacts(bodyOf(failure).case),
        caseAfterRetries: caseFacts(bodyOf(retried).case),
        // Which answer the card ends with is what the retries decide.
        card: await cardFacts(probe, made.item.id),
      };
    };
    const YES = { choice: 'Yes' };
    await failed('same-choice', { options: ['Yes', 'No'] }, YES, [
      ['retry-same-choice', YES],
      ['retry-again', YES],
    ]);
    await failed('other-choice', { options: ['Yes', 'No'] }, YES, [
      ['retry-other-choice', { choice: 'No' }],
      ['retry-same-choice-after', YES],
    ]);
    await failed('reply-for-choice', { options: ['Yes', 'No'] }, YES, [
      ['retry-reply', { reply: 'Yes' }],
    ]);
    await failed('both', { options: ['Yes', 'No'] }, YES, [
      ['retry-both', { ...YES, reply: 'Yes' }],
    ]);
    await failed('empty-retry', { options: ['Yes', 'No'] }, YES, [['retry-nothing', {}]]);
    await failed('same-reply', { options: [] }, { reply: 'Wait.' }, [
      ['retry-padded-reply', { reply: '  Wait.  ' }],
    ]);
    await failed('other-reply', { options: [] }, { reply: 'Wait.' }, [
      ['retry-other-reply', { reply: 'Go.' }],
    ]);
    await failed('choice-for-reply', { options: [] }, { reply: 'Wait.' }, [
      ['retry-choice', { choice: 'Wait.' }],
    ]);
    await call('answer-unknown-item', 'POST', 'feed/feed-missing/answer', YES);

    // Let the agent's turns on the answered cases end before the state goes away.
    started.model.script({ text: 'Noted.' });
    for (const id of opened) await taken(started, id);
    await until(async () => {
      await started.capabilities.runner()!.runDue();
      const found = await goals.list();
      return found.length === opened.length && found.every((goal) => goal.status === 'done');
    }, 'the turns on the answered cases');
    await started.capabilities.runner()!.settled();
    for (const [name, cardId] of cards)
      (values[name] as Record<string, unknown>)['cardAfterTurn'] = await cardFacts(probe, cardId);
    await expectGolden(recorded(probe, values), 'cases-delivery-answer-conflict');
  });
});

/** A reply the scripted model gives only when the test lets it, so a turn stays in progress until then. */
function gatedReply(text: string): { open: () => void; reply: () => Promise<{ text: string }> } {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, reply: () => gate.then(() => ({ text })) };
}

/**
 * A goal or a run with the ids it names replaced by the given names, so the ledger a body carries can be
 * recorded as values: which fields exist and which of the case's ids they hold.
 */
function named(value: unknown, names: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return names.get(value) ?? value;
  if (Array.isArray(value)) return value.map((entry) => named(entry, names));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, named(child, names)]),
    );
  return value;
}

/** The fields of a goal that belong to the agent's own bookkeeping of a case turn, and what they hold. */
function goalLedger(goal: TBody, names: ReadonlyMap<string, string>): unknown {
  return {
    status: goal.status,
    keys: Object.keys(goal).sort(),
    caseId: named(goal.caseId, names),
    pendingCaseAnswer: named(goal.pendingCaseAnswer ?? null, names),
    activeCaseRun: named(goal.activeCaseRun ?? null, names),
    lastCaseAnswerId: named(goal.lastCaseAnswerId ?? null, names),
  };
}

/** The same for the runs of a goal, newest first, as the goal's read answers them. */
function runLedger(runs: TBody[], names: ReadonlyMap<string, string>): unknown {
  return runs.map((run) => ({
    keys: Object.keys(run).sort(),
    id: named(run.id, names),
    caseAnswerId: named(run.caseAnswerId ?? null, names),
    caseOwnerId: named(run.caseOwnerId ?? null, names),
    caseReport: run.caseReport ?? null,
    resumeAfterShutdown: run.resumeAfterShutdown ?? null,
    outcome: run.outcome ?? null,
  }));
}

/** What a goal's read shows the page: the fields of the goal and of each run, and how each stands. */
function shownOf(body: TBody): unknown {
  const runs = body.runs as TBody[];
  return {
    goalKeys: Object.keys(body.goal as TBody).sort(),
    goalStatus: (body.goal as TBody).status,
    runKeys: runs.map((run) => Object.keys(run).sort()),
    runOutcomes: runs.map((run) => run.outcome ?? null),
  };
}

/** Gives an id the next name of its kind, the first time it is met: the same id keeps its name across reads. */
function nameOnce(names: Map<string, string>, id: unknown, kind: string): void {
  if (typeof id !== 'string' || names.has(id)) return;
  const sameKind = [...names.values()].filter((name) => name.startsWith(`<${kind}-`)).length;
  names.set(id, `<${kind}-${sameKind + 1}>`);
}

/** Names what a read of a case's goal shows that is minted per run: the agent that owns the turn, the runs, the report cards. */
function learn(names: Map<string, string>, goal: TBody, runs: TBody[], feed: TBody): void {
  for (const owner of [
    goal.pendingCaseAnswer?.ownerId,
    goal.activeCaseRun?.ownerId,
    ...runs.map((run) => run.caseOwnerId),
  ])
    if (typeof owner === 'string') names.set(owner, '<owner>');
  for (const run of [...runs].reverse()) nameOnce(names, run.id, 'run');
  nameOnce(names, goal.activeCaseRun?.runId, 'run');
  for (const item of [...(feed.items as TBody[])].reverse()) nameOnce(names, item.id, 'card');
}

/** The feed as the page reads it: each item's kind, the state of its question and the case it names. */
function feedLedger(body: TBody, names: ReadonlyMap<string, string>): unknown {
  return (body.items as TBody[]).map((item) => ({
    kind: item.kind,
    id: named(item.id, names),
    keys: Object.keys(item).sort(),
    goalId: named(item.goalId ?? null, names),
    runId: named(item.runId ?? null, names),
    question:
      item.question === undefined
        ? null
        : {
            keys: Object.keys(item.question).sort(),
            state: item.question.state,
            caseId: named(item.question.caseId, names),
          },
  }));
}

describe('the goal that gives the agent a turn on a case', () => {
  it('shows the bookkeeping of the turn while it waits, while it runs and after it ended', async () => {
    const { started, probe, values } = await world();
    const { call } = probe;
    const { goals, cases } = started.capabilities;
    const runner = started.capabilities.runner()!;
    const names = new Map<string, string>();
    const { opened, item } = await asked(started);
    names.set(opened.id, '<case>');
    names.set(item.id, '<first-answer-card>');

    // The answer is accepted but the agent does not start its turn yet, so the goal only holds the answer.
    const hold = vi.spyOn(runner, 'runDue').mockResolvedValue(0);
    const answered = await call('answer', 'POST', `feed/${item.id}/answer`, { choice: 'No' });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    await taken(started, opened.id);
    hold.mockRestore();
    const goalId = (await goals.list()).find((goal) => goal.caseId === opened.id)!.id;
    names.set(goalId, '<goal>');
    const record = async (stage: string): Promise<void> => {
      // The API shows a goal as the person sees it; the bookkeeping of a case turn is read from the book.
      const list = bodyOf(await call(`goals-${stage}`, 'GET', 'goals'));
      const one = bodyOf(await call(`goal-${stage}`, 'GET', `goals/${goalId}`));
      const feed = bodyOf(await call(`feed-${stage}`, 'GET', 'feed'));
      const kept = (await goals.get(goalId)) as TBody;
      const keptRuns = (await goals.runs(goalId)) as TBody[];
      learn(names, kept, keptRuns, feed);
      values[stage] = {
        goals: await Promise.all(
          (list.goals as TBody[]).map(async (goal) =>
            goalLedger((await goals.get(goal.id)) as TBody, names),
          ),
        ),
        goal: goalLedger(kept, names),
        runs: runLedger(keptRuns, names),
        shown: shownOf(one),
        feed: feedLedger(feed, names),
      };
    };
    await record('answer-waiting');

    // The turn starts and the model holds it, so the goal is claimed by a run and still not finished.
    const gate = gatedReply('The sign-in was noted.');
    started.model.script(gate.reply, { text: 'The second answer was handled.' });
    void runner.runDue();
    await until(async () => (await goals.get(goalId))?.status === 'running', 'the turn to start');
    await record('turn-running');

    // A second answer arrives while the turn runs: it waits as the next turn, beside the claim of this one.
    const later = await cases.ask(opened.id, { question: 'Another question?', options: ['Yes'] });
    names.set(later.item.id, '<second-answer-card>');
    const secondAnswer = await call('second-answer', 'POST', `feed/${later.item.id}/answer`, {
      choice: 'Yes',
    });
    expect(secondAnswer.status, JSON.stringify(secondAnswer.body)).toBe(200);
    await until(
      async () => (await goals.get(goalId))?.pendingCaseAnswer !== undefined,
      'the second answer to be queued',
    );
    await record('second-answer-queued');

    gate.open();
    await runner.settled();
    await until(
      async () => (await goals.runs(goalId)).filter((run) => run.endedAt !== undefined).length >= 2,
      'both turns to end',
    );
    await runner.settled();
    await record('turns-ended');
    await call('case-after-turns', 'GET', `cases/${opened.id}`);
    await expectGolden(recorded(probe, values), 'cases-delivery-case-goal');
  });

  it('keeps the answer for the next start when the agent stops during the turn', async () => {
    const { started, probe, values } = await world();
    const { call } = probe;
    const { goals } = started.capabilities;
    const runner = started.capabilities.runner()!;
    const names = new Map<string, string>();
    const { opened, item } = await asked(started);
    names.set(opened.id, '<case>');
    names.set(item.id, '<answer-card>');
    const gate = gatedReply('Never given.');
    started.model.script(gate.reply);
    const answered = await call('answer', 'POST', `feed/${item.id}/answer`, { choice: 'No' });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    await taken(started, opened.id);
    const goalId = (await goals.list()).find((goal) => goal.caseId === opened.id)!.id;
    names.set(goalId, '<goal>');
    await until(async () => (await goals.get(goalId))?.status === 'running', 'the turn to start');
    await runner.stop();
    gate.open();
    const one = bodyOf(await call('goal-after-stop', 'GET', `goals/${goalId}`));
    const kept = (await goals.get(goalId)) as TBody;
    const keptRuns = (await goals.runs(goalId)) as TBody[];
    learn(names, kept, keptRuns, { items: [] });
    values['after-stop'] = {
      goal: goalLedger(kept, names),
      runs: runLedger(keptRuns, names),
      shown: shownOf(one),
    };
    await call('goals-after-stop', 'GET', 'goals');
    await call('feed-after-stop', 'GET', 'feed');
    await expectGolden(recorded(probe, values), 'cases-delivery-case-goal-stopped');
  });
});

describe('the connector a case is tied to', () => {
  it('is read, set, fenced and cleared, each change needing the revision that was read', async () => {
    const { started, probe, values } = await world();
    const { results } = probe;
    const names = new Map<string, string>();
    const call = trackedBindings(probe, values, names);
    const made = async (title: string, endpoint: string): Promise<string> => {
      const reply = await probe.client.send('POST', 'connectors', {
        title,
        kind: 'notes',
        endpoint,
        auth: 'token',
      });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      return (reply.body as { connector: { id: string } }).connector.id;
    };
    const first = await made('Work notes', 'https://notes.example/mcp');
    const second = await made('Personal notes', 'https://other.example/mcp');
    names.set(first, '<first>');
    names.set(second, '<second>');
    const { opened } = await asked(started);
    const path = `cases/${opened.id}/connector`;

    await call('binding-unknown-case', 'GET', 'cases/case-missing/connector');
    await call('binding-set-unknown-case', 'POST', 'cases/case-missing/connector', {
      connectorId: first,
      revision: 'any',
    });
    await call('binding-fence-unknown-case', 'POST', 'cases/case-missing/connector', {
      fence: true,
      revision: 'any',
    });
    const initial = await call('binding-initial', 'GET', path);
    expect(initial.status, JSON.stringify(initial.body)).toBe(200);
    const revision = (initial.body as { binding: { revision: string } }).binding.revision;
    await call('binding-initial-again', 'GET', path);

    // Refused whatever the revision is.
    await call('binding-body-array', 'POST', path, [first]);
    await call('binding-no-revision', 'POST', path, { connectorId: first });
    await call('binding-revision-not-text', 'POST', path, { connectorId: first, revision: 7 });
    await call('binding-connector-number', 'POST', path, { connectorId: 7, revision });
    await call('binding-connector-missing-key', 'POST', path, { revision });
    await call('binding-fence-not-true', 'POST', path, { fence: 'yes', revision });
    await call('binding-fence-false', 'POST', path, { fence: false, revision });
    await call('binding-fence-and-connector', 'POST', path, {
      fence: true,
      connectorId: first,
      revision,
    });
    await call(
      'binding-set-without-cookie',
      'POST',
      path,
      { connectorId: first, revision },
      { cookie: false },
    );
    await call(
      'binding-set-without-write-header',
      'POST',
      path,
      { connectorId: first, revision },
      { write: false },
    );
    await call('binding-read-without-cookie', 'GET', path, undefined, { cookie: false });
    await call('binding-stale-revision', 'POST', path, { connectorId: first, revision: 'stale' });
    await call('binding-malformed-connector', 'POST', path, { connectorId: 'not-an-id', revision });
    await call('binding-connector-not-kept', 'POST', path, {
      connectorId: 'connector-missing',
      revision,
    });

    const set = await call('binding-set', 'POST', path, { connectorId: first, revision });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const bound = (set.body as { binding: { revision: string } }).binding.revision;
    await call('binding-after-set', 'GET', path);
    await call('binding-set-with-used-revision', 'POST', path, { connectorId: first, revision });
    const fenced = await call('binding-fence', 'POST', path, { fence: true, revision: bound });
    expect(fenced.status, JSON.stringify(fenced.body)).toBe(200);
    // A fence with a revision that is no longer current answers with the current binding.
    await call('binding-fence-stale', 'POST', path, { fence: true, revision: bound });
    const current = (fenced.body as { binding: { revision: string } }).binding.revision;
    const switched = await call('binding-switch-connector', 'POST', path, {
      connectorId: second,
      revision: current,
    });
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    const cleared = await call('binding-clear', 'POST', path, {
      connectorId: null,
      revision: (switched.body as { binding: { revision: string } }).binding.revision,
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    await call('binding-after-clear', 'GET', path);

    // A closed case takes no connector, and a binding it had is not shown.
    const next = (cleared.body as { binding: { revision: string } }).binding.revision;
    await started.capabilities.cases.close(opened.id, 'Settled.');
    await call('binding-set-with-revision-from-before-close', 'POST', path, {
      connectorId: first,
      revision: next,
    });
    const closed = await call('binding-read-closed-case', 'GET', path);
    const afterClose = (closed.body as { binding: { revision: string } }).binding.revision;
    await call('binding-set-on-closed-case', 'POST', path, {
      connectorId: first,
      revision: afterClose,
    });
    await call('binding-clear-on-closed-case', 'POST', path, {
      connectorId: null,
      revision: afterClose,
    });

    // A setting file that cannot be read fails closed: the binding says so, and a clear or a fence repairs it.
    const damaged = await asked(started, { over: { title: 'A second mail', source: 'mail:2' } });
    const damagedPath = `cases/${damaged.opened.id}/connector`;
    await call('binding-damaged-before', 'GET', damagedPath);
    const file = join(started.stateDir, 'case-connector-bindings', `${damaged.opened.id}.json`);
    writeFileSync(file, '{bad');
    const broken = await call('binding-damaged', 'GET', damagedPath);
    expect((broken.body as { binding: { error?: boolean } }).binding.error).toBe(true);
    const brokenRevision = (broken.body as { binding: { revision: string } }).binding.revision;
    await call('binding-damaged-set', 'POST', damagedPath, {
      connectorId: first,
      revision: brokenRevision,
    });
    const repaired = await call('binding-damaged-clear', 'POST', damagedPath, {
      connectorId: null,
      revision: brokenRevision,
    });
    expect(repaired.status, JSON.stringify(repaired.body)).toBe(200);
    await call('binding-damaged-after-clear', 'GET', damagedPath);
    // The old recovery token of a repaired setting is no use against a new damage; a fence repairs too.
    writeFileSync(file, '{bad');
    const brokenAgain = await call('binding-damaged-again', 'GET', damagedPath);
    await call('binding-damaged-old-token', 'POST', damagedPath, {
      connectorId: null,
      revision: brokenRevision,
    });
    const fencedBack = await call('binding-damaged-fence', 'POST', damagedPath, {
      fence: true,
      revision: (brokenAgain.body as { binding: { revision: string } }).binding.revision,
    });
    expect(fencedBack.status, JSON.stringify(fencedBack.body)).toBe(200);
    await call('binding-damaged-after-fence', 'GET', damagedPath);
    await expectGolden({ ...results, '~values': values }, 'cases-delivery-case-connector');
  });

  it('is read for a case that was bound before it closed, and shows no connector', async () => {
    const { started, probe, values } = await world();
    const names = new Map<string, string>();
    const call = trackedBindings(probe, values, names);
    const made = await probe.client.send('POST', 'connectors', {
      title: 'Work notes',
      kind: 'notes',
      endpoint: 'https://notes.example/mcp',
      auth: 'token',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const connectorId = (made.body as { connector: { id: string } }).connector.id;
    names.set(connectorId, '<connector>');
    const { opened } = await asked(started);
    const path = `cases/${opened.id}/connector`;
    const initial = await call('binding-initial', 'GET', path);
    const bound = await call('binding-bound', 'POST', path, {
      connectorId,
      revision: (initial.body as { binding: { revision: string } }).binding.revision,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(200);
    expect((bound.body as { binding: { connectorId?: string } }).binding.connectorId).toBe(
      connectorId,
    );
    await started.capabilities.cases.close(opened.id, 'Settled.');
    await call('binding-after-close', 'GET', path);
    values['case-after-close'] = caseFacts(
      bodyOf(await call('case-after-close', 'GET', `cases/${opened.id}`)).case,
    );
    values['cases-after-close'] = casesFacts(await call('cases-after-close', 'GET', 'cases'));
    values['reactions-after-close'] = reactionFacts(
      bodyOf(await call('reactions-after-close', 'GET', 'cases/reactions')),
    );
    await expectGolden(recorded(probe, values), 'cases-delivery-case-closed-binding');
  });
});

describe('the cases the agent keeps', () => {
  it('are listed with the fields the page reads, newest first, and one is read by its id', async () => {
    const { started, probe, values } = await world();
    const { call } = probe;
    const { cases } = started.capabilities;
    await call('cases-none', 'GET', 'cases');
    const a = await asked(started, { over: { connectorId: 'connector-mail-1' } });
    await cases.note(a.opened.id, 'Looked at the address.');
    const b = await asked(started, {
      over: { title: 'A second mail', source: 'mail:message-2' },
      ask: { question: 'What now?', options: [] },
    });
    const two = await call('cases-two', 'GET', 'cases');
    const titles = (reply: { body: unknown }): string[] =>
      (reply.body as { cases: { title: string }[] }).cases.map((entry) => entry.title);
    // The case made last comes first, whichever was changed since.
    expect(titles(two)).toEqual(['A second mail', SIGN_IN.title]);
    values['cases-two'] = casesFacts(two);
    values['case-noted'] = caseFacts(
      bodyOf(await call('case-noted', 'GET', `cases/${a.opened.id}`)).case,
    );
    values['case-second'] = caseFacts(
      bodyOf(await call('case-second', 'GET', `cases/${b.opened.id}`)).case,
    );
    await cases.close(a.opened.id, 'It was the person themself.');
    values['case-closed'] = caseFacts(
      bodyOf(await call('case-closed', 'GET', `cases/${a.opened.id}`)).case,
    );
    expect(titles(await call('cases-one-closed', 'GET', 'cases'))).toEqual([
      'A second mail',
      SIGN_IN.title,
    ]);
    await call('case-id-not-a-case', 'GET', 'cases/not-a-case');
    // Other methods and deeper paths are not cases routes.
    await call('cases-post', 'POST', 'cases', {});
    await call('case-delete', 'DELETE', `cases/${a.opened.id}`);
    await call('case-put', 'PUT', `cases/${a.opened.id}`, {});
    await call('case-unknown-child', 'GET', `cases/${a.opened.id}/history`);
    await call('reactions-post', 'POST', 'cases/reactions', {});
    await call('cases-without-cookie', 'GET', 'cases', undefined, { cookie: false });
    await call('case-without-cookie', 'GET', `cases/${a.opened.id}`, undefined, { cookie: false });
    await call('reactions-without-cookie', 'GET', 'cases/reactions', undefined, { cookie: false });
    expect(Object.keys(probe.results).length).toBeGreaterThan(10);
    await expectGolden(recorded(probe, values), 'cases-delivery-cases-read');
  });

  it('are counted by the kind of service they came from, without the words of a question or a reply', async () => {
    const { started, probe, values } = await world();
    const { call } = probe;
    const made = await probe.client.send('POST', 'connectors', {
      title: 'Work notes',
      kind: 'notes',
      endpoint: 'https://notes.example/mcp',
      auth: 'token',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const connectorId = (made.body as { connector: { id: string } }).connector.id;
    const mail = await asked(started, { over: { connectorId } });
    const free = await asked(started, {
      over: { title: 'A second mail', source: 'mail:message-2', connectorId },
      ask: { question: 'What now?', options: [] },
    });
    values['reactions-asked'] = reactionFacts(
      bodyOf(await call('reactions-asked', 'GET', 'cases/reactions')),
    );
    expect(
      (await call('answer-choice', 'POST', `feed/${mail.item.id}/answer`, { choice: 'No' })).status,
    ).toBe(200);
    expect(
      (
        await call('answer-reply', 'POST', `feed/${free.item.id}/answer`, {
          reply: 'Secret plans of the day.',
        })
      ).status,
    ).toBe(200);
    await taken(started, mail.opened.id);
    await taken(started, free.opened.id);
    const reactions = await call('reactions-answered', 'GET', 'cases/reactions');
    values['reactions-answered'] = reactionFacts(bodyOf(reactions));
    expect(JSON.stringify(reactions.body)).not.toContain('Secret plans');
    expect(
      (reactions.body as { reactions: { notes: { asked: number; answered: number } } }).reactions
        .notes,
    ).toEqual(expect.objectContaining({ asked: 2, answered: 2 }));
    await expectGolden(recorded(probe, values), 'cases-delivery-reactions');
  });
});

describe('the limits on what reaches the person', () => {
  it('are read with the day’s count, saved in part, and refused in plain words when not valid', async () => {
    const { probe, values } = await world();
    const call = watched(probe, values, limitsOf);
    await call('limits-initial', 'GET', 'delivery');
    await call('limits-partial', 'PUT', 'delivery', {
      dailyLimit: 5,
      quietHours: { from: '23:30' },
      digest: { enabled: false },
    });
    await call('limits-after-partial', 'GET', 'delivery');
    await call('limits-empty-change', 'PUT', 'delivery', {});
    await call('limits-zero', 'PUT', 'delivery', { dailyLimit: 0 });
    await call('limits-quiet-hours-off', 'PUT', 'delivery', { quietHours: { enabled: false } });
    const refusals: [string, unknown][] = [
      ['fraction', { dailyLimit: 2.5 }],
      ['above-the-most', { dailyLimit: 21 }],
      ['negative', { dailyLimit: -1 }],
      ['text', { dailyLimit: '3' }],
      ['quiet-start', { quietHours: { from: '25:00' } }],
      ['quiet-end', { quietHours: { to: '8:00' } }],
      ['digest-time', { digest: { at: '12:60' } }],
      ['quiet-enabled-text', { quietHours: { enabled: 'yes' } }],
      ['digest-enabled-number', { digest: { enabled: 1 } }],
      ['unknown-setting', { volume: 11 }],
      ['unknown-digest-setting', { digest: { when: '09:00' } }],
      ['quiet-same-time', { quietHours: { from: '08:00' } }],
      ['valid-and-invalid', { dailyLimit: 4, digest: { at: 'noon' } }],
      ['array', [1, 2]],
      ['text-body', 'many'],
    ];
    for (const [name, body] of refusals)
      await call(`limits-refused-${name}`, 'PUT', 'delivery', body);
    await call('limits-no-body', 'PUT', 'delivery');
    await call('limits-after-refusals', 'GET', 'delivery');
    await call(
      'limits-put-without-cookie',
      'PUT',
      'delivery',
      { dailyLimit: 20 },
      { cookie: false },
    );
    await call(
      'limits-put-without-write-header',
      'PUT',
      'delivery',
      { dailyLimit: 20 },
      { write: false },
    );
    await call('limits-get-without-cookie', 'GET', 'delivery', undefined, { cookie: false });
    await call('limits-delete', 'DELETE', 'delivery');
    await call('limits-post', 'POST', 'delivery', {});
    await call('limits-unknown-child', 'GET', 'delivery/other');
    await call('limits-final', 'GET', 'delivery');
    await expectGolden(recorded(probe, values), 'cases-delivery-limits');
  });

  it('count what was sent today and what waits for the digest', async () => {
    const { started, probe, values } = await world();
    const call = watched(probe, values, limitsOf);
    // Nobody is looking at a page yet, so the question waits and nothing counts as sent.
    await asked(started, { ask: { urgency: 'digest' } });
    await started.capabilities.delivery.idle();
    const counts = (reply: { body: unknown }) => {
      const body = reply.body as {
        today: { sent: number; limit: number };
        waitingInDigest: number;
      };
      return [body.today.sent, body.today.limit, body.waitingInDigest];
    };
    expect(counts(await call('limits-one-in-digest', 'GET', 'delivery'))).toEqual([0, 3, 1]);
    await call('notifications-poll-opens-the-page', 'GET', 'notifications');
    await asked(started, { over: { title: 'Second', source: 'mail:2' }, ask: { urgency: 'now' } });
    await started.capabilities.delivery.idle();
    expect(counts(await call('limits-one-sent', 'GET', 'delivery'))).toEqual([1, 3, 1]);
    expect(
      counts(await call('limits-closed-by-limit', 'PUT', 'delivery', { dailyLimit: 1 })),
    ).toEqual([1, 1, 1]);
    await asked(started, { over: { title: 'Third', source: 'mail:3' }, ask: { urgency: 'now' } });
    await started.capabilities.delivery.idle();
    // Past the day's limit a question waits for the digest instead of being sent.
    expect(counts(await call('limits-over-the-limit', 'GET', 'delivery'))).toEqual([1, 1, 2]);
    await expectGolden(recorded(probe, values), 'cases-delivery-limits-counts');
  });
});

describe('the notification address', () => {
  it('is kept, answered with its host and format only, and tried with a test message', async () => {
    const { probe, hook, values } = await world();
    const { results } = probe;
    const call = watched(probe, values, bodyWhenOk);
    const replies: unknown[] = [];
    const keep = async (...args: Parameters<typeof call>) => {
      const reply = await call(...args);
      replies.push(reply.body);
      return reply;
    };
    await keep('address-initial', 'GET', 'delivery/webhook');
    await keep('address-test-none-set', 'POST', 'delivery/webhook/test');
    const set = await keep('address-set', 'PUT', 'delivery/webhook', { url: ADDRESS });
    expect(set.body).toEqual({ configured: true, host: HOOK_HOST, format: 'plain' });
    expect((await keep('address-after-set', 'GET', 'delivery/webhook')).body).toEqual(set.body);
    expect(
      (await keep('address-set-json', 'PUT', 'delivery/webhook', { url: ADDRESS, format: 'json' }))
        .body,
    ).toEqual({ configured: true, host: HOOK_HOST, format: 'json' });
    await keep('address-set-again-plain', 'PUT', 'delivery/webhook', {
      url: ADDRESS,
      format: 'plain',
    });
    const refusals: [string, unknown][] = [
      ['no-address', {}],
      ['address-number', { url: 7 }],
      ['not-an-address', { url: 'not an address' }],
      ['not-https', { url: `http://${HOOK_HOST}/${TOKEN}` }],
      ['user-name', { url: `https://person:${TOKEN}@${HOOK_HOST}/x` }],
      ['unknown-format', { url: ADDRESS, format: 'xml' }],
      ['unknown-field', { url: ADDRESS, secret: true }],
      ['array', [ADDRESS]],
      ['text-body', ADDRESS],
      ['loopback-ip', { url: `https://127.0.0.1:4443/${TOKEN}` }],
      ['localhost', { url: `https://localhost/${TOKEN}` }],
      ['private-ip', { url: `https://10.1.2.3/${TOKEN}` }],
      ['metadata', { url: `https://169.254.169.254/${TOKEN}` }],
    ];
    for (const [name, body] of refusals)
      await keep(`address-refused-${name}`, 'PUT', 'delivery/webhook', body);
    await keep('address-refused-no-body', 'PUT', 'delivery/webhook');
    await keep('address-still-set', 'GET', 'delivery/webhook');

    await keep('address-test-sent', 'POST', 'delivery/webhook/test');
    expect(hook.received).toHaveLength(1);
    hook.answer(500);
    await keep('address-test-service-error', 'POST', 'delivery/webhook/test');
    hook.answer(302, { location: `https://${HOOK_HOST}/elsewhere` });
    await keep('address-test-redirect', 'POST', 'delivery/webhook/test');
    hook.answer(204);
    await keep('address-test-no-content', 'POST', 'delivery/webhook/test');
    await keep('address-test-with-body', 'POST', 'delivery/webhook/test', { text: 'ignored' });
    expect(hook.received).toHaveLength(5);

    await keep(
      'address-set-without-cookie',
      'PUT',
      'delivery/webhook',
      { url: ADDRESS },
      { cookie: false },
    );
    await keep(
      'address-set-without-write-header',
      'PUT',
      'delivery/webhook',
      { url: ADDRESS },
      { write: false },
    );
    await keep('address-delete-without-write-header', 'DELETE', 'delivery/webhook', undefined, {
      write: false,
    });
    await keep(
      'address-test-without-write-header',
      'POST',
      'delivery/webhook/test',
      {},
      { write: false },
    );
    await keep('address-read-without-cookie', 'GET', 'delivery/webhook', undefined, {
      cookie: false,
    });
    await keep('address-post', 'POST', 'delivery/webhook', { url: ADDRESS });
    await keep('address-test-get', 'GET', 'delivery/webhook/test');
    await keep('address-unknown-child', 'GET', 'delivery/webhook/other');

    expect((await keep('address-delete', 'DELETE', 'delivery/webhook')).body).toEqual({
      configured: false,
      format: 'plain',
    });
    await keep('address-delete-again', 'DELETE', 'delivery/webhook');
    await keep('address-after-delete', 'GET', 'delivery/webhook');
    await keep('address-test-after-delete', 'POST', 'delivery/webhook/test');

    // The address may carry a token, which no answer repeats and no field of an answer can hold.
    expect(JSON.stringify(replies)).not.toContain(TOKEN);
    expect(JSON.stringify(results)).not.toContain(TOKEN);
    expect(JSON.stringify(values)).not.toContain(TOKEN);
    for (const reply of replies) {
      expect(
        Object.keys((reply as Record<string, unknown>) ?? {}).filter((key) =>
          /url|address|token|secret/iu.test(key),
        ),
      ).toEqual([]);
    }
    values['messages-the-service-received'] = hook.received.length;
    await expectGolden(recorded(probe, values), 'cases-delivery-address');
  });

  it('is judged by where its name leads', async () => {
    const { probe, resolves, values } = await world();
    const call = watched(probe, values, bodyWhenOk);
    resolves.to = ['10.0.0.5'];
    await call('address-resolves-private', 'PUT', 'delivery/webhook', { url: ADDRESS });
    resolves.to = [];
    await call('address-resolves-nowhere', 'PUT', 'delivery/webhook', { url: ADDRESS });
    resolves.to = ['203.0.113.10'];
    await call('address-resolves-public', 'PUT', 'delivery/webhook', { url: ADDRESS });
    await call('address-after', 'GET', 'delivery/webhook');
    await expectGolden(recorded(probe, values), 'cases-delivery-address-destination');
  });
});

describe('the page that polls for notifications', () => {
  it('is handed what arrived after the last message it saw, and starts from now when it has none', async () => {
    const { started, probe, values } = await world();
    const call = watched(probe, values, messagesOf);
    await call('notifications-first-poll', 'GET', 'notifications');
    await asked(started, { over: { title: 'First' }, ask: { urgency: 'now' } });
    await asked(started, { over: { title: 'Second', source: 'mail:2' }, ask: { urgency: 'now' } });
    await started.capabilities.delivery.idle();
    const everything = await call('notifications-after-zero', 'GET', 'notifications?after=0');
    const ids = (reply: { body: unknown }): number[] =>
      (reply.body as { messages: { id: number }[] }).messages.map((message) => message.id);
    expect((everything.body as { latest: number }).latest).toBe(2);
    expect(ids(everything)).toEqual([1, 2]);
    expect(ids(await call('notifications-after-one', 'GET', 'notifications?after=1'))).toEqual([2]);
    expect(ids(await call('notifications-after-latest', 'GET', 'notifications?after=2'))).toEqual(
      [],
    );
    // A cursor ahead of the latest message is not an error: everything kept is handed over again.
    expect(ids(await call('notifications-after-beyond', 'GET', 'notifications?after=99'))).toEqual([
      1, 2,
    ]);
    await call('notifications-no-cursor', 'GET', 'notifications');
    for (const after of ['abc', '-1', '1.5', '1e3', '9999999999999999', ' 2', '']) {
      await call(
        `notifications-refused-after-${after === '' ? 'empty' : after.trim()}${after.startsWith(' ') ? '-space' : ''}`,
        'GET',
        `notifications?after=${encodeURIComponent(after)}`,
      );
    }
    await call('notifications-without-cookie', 'GET', 'notifications', undefined, {
      cookie: false,
    });
    await call('notifications-post', 'POST', 'notifications', {});
    await call('notifications-unknown-child', 'GET', 'notifications/other');
    await expectGolden(recorded(probe, values), 'cases-delivery-notifications');
  });

  it('is handed the digest when it falls due', async () => {
    const { started, probe, values } = await world();
    const call = watched(probe, values, (reply) => messagesOf(reply) ?? limitsOf(reply));
    await asked(started, { ask: { urgency: 'digest' } });
    clock.now = at(8, 0, 17);
    await call('notifications-poll-before-digest', 'GET', 'notifications');
    await started.capabilities.delivery.tick();
    const digest = await call('notifications-digest', 'GET', 'notifications?after=0');
    expect(
      (digest.body as { messages: { kind: string }[] }).messages.map((message) => message.kind),
    ).toEqual(['digest']);
    // The digest is not counted as a question sent, and nothing waits for it afterwards.
    const after = await call('limits-after-digest', 'GET', 'delivery');
    expect(after.body).toEqual(
      expect.objectContaining({ today: { sent: 0, limit: 3 }, waitingInDigest: 0 }),
    );
    await expectGolden(recorded(probe, values), 'cases-delivery-notifications-digest');
  });
});

describe('the browsers subscribed to push', () => {
  it('are counted, checked one by one and stopped, and an answer repeats no address or key', async () => {
    const { probe, values } = await world();
    const { results } = probe;
    const call = watched(probe, values, pushFacts);
    const replies: unknown[] = [];
    const keep = async (...args: Parameters<typeof call>) => {
      const reply = await call(...args);
      replies.push(reply.body);
      return reply;
    };
    const keys = newBrowserKeys();
    const good = subscriptionOf(endpointAt('a'), keys);
    await keep('push-initial', 'GET', 'push');
    await keep('push-key', 'GET', 'push/key');
    await keep('push-key-again', 'GET', 'push/key');
    expect((await keep('push-subscribe', 'POST', 'push/subscribe', good)).status).toBe(200);
    await keep('push-subscribe-same-browser', 'POST', 'push/subscribe', good);
    await keep(
      'push-subscribe-second',
      'POST',
      'push/subscribe',
      subscriptionOf(endpointAt('b'), newBrowserKeys()),
    );
    expect((await keep('push-count', 'GET', 'push')).body).toEqual({
      subscribed: 2,
      supported: true,
    });
    await keep('push-status-known', 'POST', 'push/status', { endpoint: endpointAt('a') });
    await keep('push-status-unknown', 'POST', 'push/status', { endpoint: endpointAt('other') });
    await keep('push-status-no-endpoint', 'POST', 'push/status', {});
    await keep('push-status-no-body', 'POST', 'push/status');
    await keep('push-status-array', 'POST', 'push/status', [endpointAt('a')]);

    const refusals: [string, unknown][] = [
      ['array', [good]],
      ['no-endpoint', { keys: good.keys }],
      ['endpoint-number', { ...good, endpoint: 7 }],
      ['not-an-address', { ...good, endpoint: 'not an address' }],
      ['not-https', { ...good, endpoint: `http://${PUSH_HOST}/send/${TOKEN}` }],
      ['user-name', { ...good, endpoint: `https://person:${TOKEN}@${PUSH_HOST}/send/x` }],
      ['no-keys', { endpoint: good.endpoint }],
      ['bad-public-key', { ...good, keys: { ...good.keys, p256dh: 'not base64url!' } }],
      [
        'short-auth',
        { ...good, keys: { ...good.keys, auth: Buffer.alloc(15).toString('base64url') } },
      ],
      ['loopback', subscriptionOf(`https://127.0.0.1:4443/send/${TOKEN}`, keys)],
      ['localhost', subscriptionOf(`https://localhost/send/${TOKEN}`, keys)],
      ['private', subscriptionOf(`https://10.1.2.3/send/${TOKEN}`, keys)],
    ];
    for (const [name, body] of refusals)
      await keep(`push-refused-${name}`, 'POST', 'push/subscribe', body);
    await keep('push-refused-no-body', 'POST', 'push/subscribe');
    expect((await keep('push-count-after-refusals', 'GET', 'push')).body).toEqual({
      subscribed: 2,
      supported: true,
    });

    await keep('push-stop', 'DELETE', 'push/subscribe', { endpoint: endpointAt('a') });
    await keep('push-stop-again', 'DELETE', 'push/subscribe', { endpoint: endpointAt('a') });
    await keep('push-stop-unknown', 'DELETE', 'push/subscribe', { endpoint: endpointAt('zzz') });
    await keep('push-stop-no-body', 'DELETE', 'push/subscribe');
    await keep('push-stop-not-https', 'DELETE', 'push/subscribe', { endpoint: 'http://x.test/y' });
    await keep('push-stop-no-endpoint', 'DELETE', 'push/subscribe', {});
    await keep('push-clear', 'DELETE', 'push/subscriptions');
    await keep('push-clear-again', 'DELETE', 'push/subscriptions');
    expect((await keep('push-count-after-clear', 'GET', 'push')).body).toEqual({
      subscribed: 0,
      supported: true,
    });

    // Only the person's own browser may ask, and only these methods and paths are push routes.
    const gated: [string, string, unknown][] = [
      ['GET', 'push', undefined],
      ['GET', 'push/key', undefined],
      ['POST', 'push/status', { endpoint: good.endpoint }],
      ['POST', 'push/subscribe', good],
      ['DELETE', 'push/subscribe', { endpoint: good.endpoint }],
      ['DELETE', 'push/subscriptions', undefined],
    ];
    for (const [method, path, body] of gated) {
      await keep(
        `push-${method.toLowerCase()}-${path.replace('/', '-')}-without-cookie`,
        method,
        path,
        body,
        { cookie: false },
      );
      if (method !== 'GET')
        await keep(
          `push-${method.toLowerCase()}-${path.replace('/', '-')}-without-write-header`,
          method,
          path,
          body,
          { write: false },
        );
    }
    for (const [method, path] of [
      ['PUT', 'push'],
      ['POST', 'push'],
      ['POST', 'push/key'],
      ['GET', 'push/subscribe'],
      ['GET', 'push/status'],
      ['PUT', 'push/subscribe'],
      ['GET', 'push/subscriptions'],
      ['GET', 'push/other'],
      ['GET', 'push/key/more'],
    ] as const)
      await keep(
        `push-${method.toLowerCase()}-${path.replace(/\//gu, '-')}-not-a-route`,
        method,
        path,
        method === 'GET' ? undefined : {},
      );
    await keep('push-count-at-end', 'GET', 'push');

    const text = JSON.stringify(replies);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(good.keys.p256dh);
    expect(text).not.toContain(good.keys.auth);
    expect(JSON.stringify({ results, values })).not.toContain(TOKEN);
    await expectGolden(recorded(probe, values), 'cases-delivery-push');
  });

  it('refuse an address that leads somewhere private, and a name that does not resolve', async () => {
    const { probe, resolves, values } = await world();
    const call = watched(probe, values, pushFacts);
    const keys = newBrowserKeys();
    resolves.to = ['10.0.0.5'];
    await call(
      'push-resolves-private',
      'POST',
      'push/subscribe',
      subscriptionOf(endpointAt('a'), keys),
    );
    resolves.to = [];
    await call(
      'push-resolves-nowhere',
      'POST',
      'push/subscribe',
      subscriptionOf(endpointAt('a'), keys),
    );
    resolves.to = ['203.0.113.10'];
    await call(
      'push-resolves-public',
      'POST',
      'push/subscribe',
      subscriptionOf(endpointAt('a'), keys),
    );
    await call('push-count', 'GET', 'push');
    await expectGolden(recorded(probe, values), 'cases-delivery-push-destination');
  });

  it('keep five browsers, a sixth taking the place of the oldest', async () => {
    const { probe, values } = await world();
    const call = watched(probe, values, pushFacts);
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      const reply = await call(
        `push-subscribe-${name}`,
        'POST',
        'push/subscribe',
        subscriptionOf(endpointAt(name), newBrowserKeys()),
      );
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    }
    await call(
      'push-sixth',
      'POST',
      'push/subscribe',
      subscriptionOf(endpointAt('f'), newBrowserKeys()),
    );
    expect((await call('push-count', 'GET', 'push')).body).toEqual({
      subscribed: 5,
      supported: true,
    });
    await call('push-status-oldest', 'POST', 'push/status', { endpoint: endpointAt('a') });
    await call('push-status-sixth', 'POST', 'push/status', { endpoint: endpointAt('f') });
    await call('push-replace-named', 'POST', 'push/subscribe', {
      ...subscriptionOf(endpointAt('g'), newBrowserKeys()),
      replacing: [endpointAt('f')],
    });
    await call('push-status-replaced', 'POST', 'push/status', { endpoint: endpointAt('f') });
    await call('push-count-after-replace', 'GET', 'push');
    await expectGolden(recorded(probe, values), 'cases-delivery-push-limit');
  });
});
