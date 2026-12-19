/**
 * What every route of the personal API answers in each state the unit can be in: open, paused for
 * maintenance, sealed by a stop that has flushed its state, shut down, and not yet attached. Only the
 * status and the error text are recorded, so a change of who is let in, and with which message, shows up
 * as a change of a golden file and nothing else does. While the agent is being attached, what the start
 * has not made yet must be missed without a failure; that is checked directly.
 *
 * A unit that is paused or sealed and not yet attached is recorded for the few routes that check "still
 * starting" before the admission gate, since the order of those two checks decides which message a
 * request gets. The agent's browser is stated as unavailable throughout, so a recording is the same on a
 * machine with a Chromium and on one without.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTRACT } from '../../contract.js';
import { PERSONAL_CONTRIBUTIONS, createPersonalCapabilities } from '../../compose.js';
import { createAgentPresence } from '../../base/host/node/presence.js';
import { createPersonalAgent } from '../../base/sessions/agent.js';
import { loadConfig, saveConfig } from '../../settings/config.js';
import { createProviderFromProfile } from '../../settings/provider.js';
import { createFixtureChannel } from '../../testing/channel-fixture.js';
import { createFixtureWebRoot, loginClient, startHarness } from '../../testing/harness.js';
import { expectGolden, scrub, stateNames } from '../../testing/api-probe.js';
import { testUnit } from '../../testing/unit-kit.js';

import type { IPersonalCapabilities } from '../../compose.js';
import type { IUnitActivity } from '../../base/unit/activity.js';
import type { IHarness } from '../../testing/harness.js';

type TAdmission = 'read' | 'work' | 'settles';

interface IRoute {
  readonly method: string;
  readonly path: string;
  readonly admission: TAdmission;
}

/** The routes of the personal API in the order they are declared, with how each is admitted. */
const ROUTES: readonly IRoute[] = [
  { method: 'GET', path: 'wiki/pages', admission: 'read' },
  { method: 'POST', path: 'wiki/pages', admission: 'work' },
  { method: 'GET', path: 'wiki/pages/:pageId', admission: 'read' },
  { method: 'POST', path: 'wiki/pages/:pageId/claims', admission: 'work' },
  { method: 'POST', path: 'wiki/forget', admission: 'work' },
  { method: 'GET', path: 'wiki/log', admission: 'read' },
  { method: 'GET', path: 'wiki/lint', admission: 'read' },
  { method: 'GET', path: 'search', admission: 'read' },
  { method: 'GET', path: 'goals', admission: 'read' },
  { method: 'POST', path: 'goals', admission: 'work' },
  { method: 'GET', path: 'goals/:goalId', admission: 'read' },
  { method: 'POST', path: 'goals/:goalId/pause', admission: 'work' },
  { method: 'POST', path: 'goals/:goalId/resume', admission: 'work' },
  { method: 'POST', path: 'goals/:goalId/stop', admission: 'work' },
  { method: 'POST', path: 'goals/:goalId/run', admission: 'work' },
  { method: 'GET', path: 'feed', admission: 'read' },
  { method: 'POST', path: 'feed/:itemId/approve', admission: 'settles' },
  { method: 'POST', path: 'feed/:itemId/deny', admission: 'settles' },
  { method: 'POST', path: 'feed/:itemId/dismiss', admission: 'work' },
  { method: 'POST', path: 'feed/:itemId/answer', admission: 'work' },
  { method: 'GET', path: 'cases', admission: 'read' },
  { method: 'GET', path: 'cases/reactions', admission: 'read' },
  { method: 'GET', path: 'cases/:caseId', admission: 'read' },
  { method: 'GET', path: 'cases/:caseId/connector', admission: 'read' },
  { method: 'POST', path: 'cases/:caseId/connector', admission: 'work' },
  { method: 'GET', path: 'ideas', admission: 'read' },
  { method: 'POST', path: 'ideas', admission: 'work' },
  { method: 'POST', path: 'ideas/:ideaId/archive', admission: 'work' },
  { method: 'POST', path: 'ideas/:ideaId/remove', admission: 'work' },
  { method: 'POST', path: 'ideas/:ideaId/make-goal', admission: 'work' },
  { method: 'GET', path: 'spaces', admission: 'read' },
  { method: 'POST', path: 'spaces', admission: 'work' },
  { method: 'POST', path: 'spaces/:spaceId/update', admission: 'work' },
  { method: 'POST', path: 'spaces/:spaceId/pin', admission: 'work' },
  { method: 'POST', path: 'spaces/:spaceId/unpin', admission: 'work' },
  { method: 'POST', path: 'spaces/:spaceId/remove', admission: 'work' },
  { method: 'GET', path: 'layout', admission: 'read' },
  { method: 'POST', path: 'layout', admission: 'work' },
  { method: 'GET', path: 'side-chats', admission: 'read' },
  { method: 'POST', path: 'side-chats', admission: 'work' },
  { method: 'POST', path: 'side-chats/:chatId/remove', admission: 'work' },
  { method: 'GET', path: 'delivery', admission: 'read' },
  { method: 'PUT', path: 'delivery', admission: 'work' },
  { method: 'GET', path: 'delivery/webhook', admission: 'read' },
  { method: 'PUT', path: 'delivery/webhook', admission: 'work' },
  { method: 'DELETE', path: 'delivery/webhook', admission: 'work' },
  { method: 'POST', path: 'delivery/webhook/test', admission: 'work' },
  { method: 'GET', path: 'notifications', admission: 'read' },
  { method: 'GET', path: 'push', admission: 'read' },
  { method: 'POST', path: 'push/status', admission: 'work' },
  { method: 'GET', path: 'push/key', admission: 'read' },
  { method: 'POST', path: 'push/subscribe', admission: 'work' },
  { method: 'DELETE', path: 'push/subscribe', admission: 'work' },
  { method: 'DELETE', path: 'push/subscriptions', admission: 'work' },
  { method: 'GET', path: 'browser', admission: 'read' },
  { method: 'GET', path: 'browser/screenshot', admission: 'read' },
  { method: 'POST', path: 'browser/stop', admission: 'work' },
  { method: 'GET', path: 'settings', admission: 'read' },
  { method: 'PUT', path: 'settings/provider', admission: 'work' },
  { method: 'GET', path: 'tasks/definitions', admission: 'read' },
  { method: 'POST', path: 'tasks/definitions/:definitionId/start', admission: 'work' },
  { method: 'GET', path: 'tasks/offers', admission: 'read' },
  { method: 'GET', path: 'tasks/offers/:offerId', admission: 'read' },
  { method: 'POST', path: 'tasks/offers/:offerId/decision', admission: 'work' },
  { method: 'GET', path: 'tasks/offer-preferences', admission: 'read' },
  { method: 'PUT', path: 'tasks/offer-preferences', admission: 'work' },
  { method: 'GET', path: 'tasks/launches', admission: 'read' },
  { method: 'GET', path: 'tasks/launches/:launchId', admission: 'read' },
  { method: 'POST', path: 'tasks/launches/:launchId/account', admission: 'work' },
  { method: 'POST', path: 'tasks/launches/:launchId/confirm', admission: 'work' },
  { method: 'POST', path: 'tasks/launches/:launchId/cancel', admission: 'work' },
  { method: 'GET', path: 'connectors', admission: 'read' },
  { method: 'POST', path: 'connectors', admission: 'work' },
  { method: 'GET', path: 'connectors/catalog', admission: 'read' },
  { method: 'GET', path: 'connectors/case-actions/summary', admission: 'read' },
  { method: 'POST', path: 'connectors/case-actions/fence', admission: 'work' },
  { method: 'PUT', path: 'connectors/provision/:key', admission: 'work' },
  { method: 'GET', path: 'connectors/provision/:key', admission: 'read' },
  { method: 'GET', path: 'connectors/:connectorId', admission: 'read' },
  { method: 'GET', path: 'connectors/:connectorId/case-actions', admission: 'read' },
  { method: 'GET', path: 'connectors/:connectorId/pulled', admission: 'read' },
  { method: 'PUT', path: 'connectors/:connectorId/attention', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/connect', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/token', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/disconnect', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/remove', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/sync', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/tools/:tool', admission: 'work' },
  { method: 'POST', path: 'connectors/:connectorId/case-actions', admission: 'work' },
];

/** Paths no route answers: what a state does with a request it has no route for. */
const UNKNOWN: readonly IRoute[] = [
  { method: 'GET', path: 'nothing/here', admission: 'read' },
  { method: 'POST', path: 'nothing/here', admission: 'work' },
];

/** A request the way a page makes it, with a made-up id where the route names one. */
function concrete(route: IRoute): { method: string; segments: string[]; body?: unknown } {
  const segments = route.path
    .split('/')
    .map((part) => (part.startsWith(':') ? `unknown-${part.slice(1)}` : part));
  const sendsBody = route.method === 'POST' || route.method === 'PUT';
  return { method: route.method, segments, ...(sendsBody && { body: {} }) };
}

interface IAnswer {
  readonly admission: TAdmission;
  readonly status: number;
  readonly error?: string;
}

const label = (route: IRoute): string => `${route.method} ${route.path}`;

describe('the route table', () => {
  it('names every route of the personal API once', () => {
    expect(ROUTES).toHaveLength(89);
    expect(new Set(ROUTES.map(label)).size).toBe(89);
  });
});

let harness: IHarness | undefined;
const scratch: string[] = [];
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A harness whose browser is not looked for in this environment, with a page to sign in to. */
async function startPage(options: Parameters<typeof startHarness>[0] = {}): Promise<IHarness> {
  const webRoot = createFixtureWebRoot();
  scratch.push(webRoot);
  harness = await startHarness({
    gui: true,
    webRoot,
    browserAvailable: () => false,
    ...options,
  });
  return harness;
}

/** Every route over HTTP, as a signed-in page asks, recording the status and the error text. */
async function askEveryRoute(started: IHarness): Promise<Record<string, IAnswer>> {
  const client = await loginClient(started);
  const answers: Record<string, IAnswer> = {};
  for (const route of [...ROUTES, ...UNKNOWN]) {
    const request = concrete(route);
    const reply = await client.send(request.method, request.segments.join('/'), request.body);
    const message =
      typeof reply.body === 'object' && reply.body !== null && 'error' in reply.body
        ? String((reply.body as { error: unknown }).error)
        : undefined;
    answers[label(route)] = {
      admission: route.admission,
      status: reply.status,
      ...(reply.status >= 400 &&
        message !== undefined && {
          error: scrub(message, { scrub: stateNames(started.stateDir) }),
        }),
    };
  }
  return answers;
}

/**
 * The routes whose answer in a unit that is not attached yet shows which check comes first. Three are
 * refused as "still starting" before the unit's admission is looked at; approving and denying are settled
 * work that admission lets through; connecting is a change like any other. A plain change, a read and an
 * unknown path stand beside them for what the state itself says.
 */
const STARTING_PROBES: readonly IRoute[] = [
  ...[
    'POST feed/:itemId/answer',
    'POST tasks/definitions/:definitionId/start',
    'POST wiki/forget',
    'POST feed/:itemId/approve',
    'POST feed/:itemId/deny',
    'POST connectors/:connectorId/connect',
    'POST goals',
    'GET goals',
  ].map((name) => ROUTES.find((route) => label(route) === name)!),
  ...UNKNOWN,
];

/**
 * The personal API of capabilities that were never attached to a running agent, asked every route (or the
 * given ones) directly, with the unit's admission when one is given.
 */
async function askUnattached(
  activity?: IUnitActivity,
  routes: readonly IRoute[] = [...ROUTES, ...UNKNOWN],
): Promise<Record<string, IAnswer>> {
  const stateDir = mkdtempSync(join(tmpdir(), 'personal-agent-'));
  scratch.push(stateDir);
  const profile = {
    type: 'openai',
    model: 'scripted-model',
    baseURL: 'http://127.0.0.1:9/v1',
    apiKeyEnv: 'SCRIPTED_KEY',
  };
  saveConfig(stateDir, { ...loadConfig(stateDir), provider: profile });
  const capabilities: IPersonalCapabilities = createPersonalCapabilities({
    stateDir,
    environment: { HOME: stateDir, SCRIPTED_KEY: 'scripted-key' },
    providerAuthority: { managed: false, active: profile },
    goalTickMs: 0,
    deliveryTickMs: 0,
    browserAvailable: () => false,
    ...(activity !== undefined && { activity }),
  });
  try {
    const answers: Record<string, IAnswer> = {};
    for (const route of routes) {
      const request = concrete(route);
      const reply = await capabilities.api({
        method: request.method,
        path: `/${request.segments.join('/')}`,
        segments: request.segments,
        query: new URLSearchParams(),
        body: request.body,
      });
      const message =
        typeof reply.body === 'object' && reply.body !== null && 'error' in reply.body
          ? String((reply.body as { error: unknown }).error)
          : undefined;
      answers[label(route)] = {
        admission: route.admission,
        status: reply.status,
        ...(reply.status >= 400 &&
          message !== undefined && { error: scrub(message, { scrub: stateNames(stateDir) }) }),
      };
    }
    return answers;
  } finally {
    await capabilities.dispose();
  }
}

describe('what each route answers in each state of the unit', () => {
  it('is open: a request that sets nothing up reaches its route', async () => {
    const unit = testUnit();
    const started = await startPage({ activity: unit.activity });
    expect(unit.activity.open).toBe(true);
    await expectGolden(await askEveryRoute(started), 'admission-open');
  });

  it('is paused for maintenance: reads are served, changes are refused, approvals are settled', async () => {
    const unit = testUnit();
    const started = await startPage({ activity: unit.activity });
    expect(unit.activity.quiesce('op-1', 60_000)).toBe('quiesced');
    expect(unit.activity.sealed).toBe(false);
    await expectGolden(await askEveryRoute(started), 'admission-paused');
  });

  it('is sealed: nothing is let in, reads included, and an unknown change is refused too', async () => {
    const unit = testUnit();
    const started = await startPage({ activity: unit.activity });
    expect(unit.activity.quiesce('op-1', 60_000)).toBe('quiesced');
    const hold = unit.activity.beginStop('op-1');
    expect(hold).toBeDefined();
    hold!.seal();
    expect(unit.activity.sealed).toBe(true);
    await expectGolden(await askEveryRoute(started), 'admission-sealed');
  });

  it('is shutting down: every route says the agent is stopping', async () => {
    const unit = testUnit();
    const started = await startPage({ activity: unit.activity });
    await started.capabilities.dispose();
    await expectGolden(await askEveryRoute(started), 'admission-shut-down');
  });

  it('has not been attached yet: the capabilities answer without the running agent', async () => {
    await expectGolden(await askUnattached(), 'admission-before-attach');
  });

  it('is paused and not attached yet: the routes that wait for the agent to start answer before the pause does', async () => {
    const unit = testUnit();
    expect(unit.activity.quiesce('op-1', 60_000)).toBe('quiesced');
    await expectGolden(
      await askUnattached(unit.activity, STARTING_PROBES),
      'admission-before-attach-paused',
    );
  });

  it('is sealed and not attached yet: the routes that wait for the agent to start answer before the seal does', async () => {
    const unit = testUnit();
    expect(unit.activity.quiesce('op-1', 60_000)).toBe('quiesced');
    const hold = unit.activity.beginStop('op-1');
    expect(hold).toBeDefined();
    hold!.seal();
    await expectGolden(
      await askUnattached(unit.activity, STARTING_PROBES),
      'admission-before-attach-sealed',
    );
  });
});

/** An agent and its capabilities over a fresh state folder, not attached yet. */
function unattached() {
  const stateDir = mkdtempSync(join(tmpdir(), 'personal-agent-'));
  scratch.push(stateDir);
  const profile = {
    type: 'openai',
    model: 'scripted-model',
    baseURL: 'http://127.0.0.1:9/v1',
    apiKeyEnv: 'SCRIPTED_KEY',
  };
  saveConfig(stateDir, { ...loadConfig(stateDir), provider: profile });
  const environment = { HOME: stateDir, SCRIPTED_KEY: 'scripted-key' };
  const capabilities = createPersonalCapabilities({
    stateDir,
    environment,
    providerAuthority: { managed: false, active: profile },
    goalTickMs: 0,
    deliveryTickMs: 0,
    browserAvailable: () => false,
    // Nothing is asked of the network, so the requests fit in the wait the start allows.
    connectorRegistryUrl: null,
  });
  // No turn runs here, so the model is never asked.
  const agent = createPersonalAgent({
    contributions: PERSONAL_CONTRIBUTIONS,
    stateDir,
    provider: createProviderFromProfile(profile, environment),
    model: profile.model,
    tools: capabilities.tools,
    instructions: capabilities.instructions,
  });
  const ask = async (method: string, path: string, body?: unknown) => {
    const reply = await capabilities.api({
      method,
      path: `/${path}`,
      segments: path.split('/'),
      query: new URLSearchParams(),
      body,
    });
    return reply as { status: number; body: { error?: string; goal?: { id: string } } };
  };
  return { stateDir, capabilities, agent, ask };
}

describe('what the routes answer while the agent is being attached', () => {
  it('serves reads, says the agent is still starting where a route needs it, and misses what is not made yet without failing', async () => {
    const { stateDir, capabilities, agent, ask } = unattached();
    const needsAgent = Object.values(CONTRACT)
      .flatMap((routes) => Object.values(routes))
      .filter((route) => route.rules.needsAgent);
    expect(needsAgent.length).toBeGreaterThan(0);

    // Another agent starting on the same state folder holds the start-up lock, so the attach waits in its
    // first step until the gate opens; nothing the start makes exists meanwhile.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let holding!: () => void;
    const held = new Promise<void>((resolve) => {
      holding = resolve;
    });
    const otherStart = createAgentPresence(stateDir).whenAlone(async () => {
      holding();
      await gate;
    });
    await held;
    let attached = false;
    const attaching = capabilities.attach(agent).then(() => {
      attached = true;
    });
    const channel = createFixtureChannel();
    try {
      try {
        await capabilities.channels.connect({ adapter: channel, ownerSenderIds: ['owner-1'] });
        for (const path of ['goals', 'feed', 'wiki/pages', 'connectors', 'settings', 'browser']) {
          expect((await ask('GET', path)).status, path).toBe(200);
        }
        for (const route of needsAgent) {
          const request = concrete({ method: route.method, path: route.path, admission: 'work' });
          const reply = await ask(request.method, request.segments.join('/'), request.body);
          expect({ status: reply.status, error: reply.body.error }, route.path).toEqual({
            status: 503,
            error: 'The agent is still starting',
          });
        }
        // A goal asked to run stays due for a runner not made yet, the browser's Stop finds no channel
        // turn to end, and a message on a channel is told the agent cannot answer yet.
        const made = await ask('POST', 'goals', { title: 'Look', instructions: 'Look around.' });
        expect(made.status).toBe(200);
        expect((await ask('POST', `goals/${made.body.goal!.id}/run`, {})).status).toBe(200);
        expect((await ask('POST', 'browser/stop', {})).status).toBe(200);
        await channel.deliver('chat-1', 'owner-1', 'Are you there?');
        expect(channel.sent).toEqual([
          {
            conversationId: 'chat-1',
            text: 'Your agent could not answer that just now. Try again, or use the web UI.',
          },
        ]);
        expect(capabilities.runner()).toBeUndefined();
        expect(attached).toBe(false);
      } finally {
        open();
        await otherStart;
        await attaching;
      }
      expect(capabilities.runner()).toBeDefined();
      const forget = await ask('POST', 'wiki/forget', {});
      expect(forget.body.error).not.toBe('The agent is still starting');
    } finally {
      await capabilities.dispose();
    }
  });

  it('leaves nothing running when the end of the start fails', async () => {
    const { capabilities, agent, ask } = unattached();
    vi.spyOn(capabilities.launches, 'recover').mockRejectedValueOnce(
      new Error('the launches cannot be read'),
    );
    try {
      await expect(capabilities.attach(agent)).rejects.toThrow('the launches cannot be read');
      const made = await ask('POST', 'goals', { title: 'Look', instructions: 'Look around.' });
      expect((await ask('POST', `goals/${made.body.goal!.id}/run`, {})).status).toBe(200);
      // A runner the failed start had left would have claimed the due goal.
      expect(await capabilities.goals.runs(made.body.goal!.id)).toEqual([]);
    } finally {
      await capabilities.dispose();
    }
  });
});
