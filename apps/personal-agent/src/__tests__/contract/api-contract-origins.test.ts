/**
 * Which sign-in origins the connector connect route accepts. An OAuth sign-in returns to the agent's own
 * page, so the route only takes an origin the page is served at; a token sign-in returns nowhere and
 * needs none. The server hands each request three origins (the loopback address of the page, the
 * localhost name of the same port, and the public address when the agent is published), so the recording
 * hands the same three and also fewer and none.
 *
 * The page a sign-in returns to is recorded too, for a return that nothing waits for, so what a stranger's
 * request to that path is shown is fixed.
 *
 * The answers are compared with files in `golden/`, so a change of what is accepted or refused, or of the
 * words that refuse it, shows up as a change of a file instead of passing unnoticed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createConnectedWebSearchTool } from '../../connectors/tools.js';

import { createPersonalCapabilities } from '../../compose.js';
import { loadConfig, saveConfig } from '../../settings/config.js';
import { startLocalMode } from '../../base/server/local-mode.js';
import { createProviderFromProfile } from '../../settings/provider.js';
import { expectGolden, startProbe } from '../../testing/api-probe.js';
import { createFixtureWebRoot } from '../../testing/harness.js';

import { startScriptedModel } from '../../testing/scripted-model.js';
import {
  startStandInAuthorizationServer,
  startStandInConnector,
  virtualHostFetch,
  withTokenCheck,
} from '../../testing/stand-in-connector.js';

import type { IApiReply, IHarness } from '../../testing/harness.js';
import { PERSONAL_CONTRIBUTIONS } from '../../compose.js';

const AUTH_HOST = 'auth.stand-in.test';
const NOTES_HOST = 'notes.stand-in.test';
const TOKEN_HOST = 'tokened.stand-in.test';
const TOKEN = 'static-token-for-standin-0001';
const PUBLIC_ORIGIN = 'https://agent.example.test';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface IOrigins {
  readonly loopback: string;
  readonly localhost: string;
  readonly port: string;
}

/**
 * `undefined` for an agent that was not attached yet, which is handed the origins the server names;
 * otherwise the origins each request is handed once attached, chosen from the three the page can be
 * reached at.
 */
type TAttach = undefined | ((origins: IOrigins) => readonly string[]);

const ALL_THREE: TAttach = (origins) => [origins.loopback, origins.localhost, PUBLIC_ORIGIN];
const LOOPBACK_ONLY: TAttach = (origins) => [origins.loopback];

/**
 * The harness's start sequence with the attach step and the origins under the test's control: the stock
 * harness hands every request the origins its unpublished server names.
 */
async function startWorld(attach: TAttach) {
  const auth = withTokenCheck(
    await startStandInAuthorizationServer({ publicBase: `https://${AUTH_HOST}` }),
  );
  const notes = await startStandInConnector({
    authorization: auth,
    tools: [{ name: 'search_notes', annotations: { readOnlyHint: true }, run: () => 'a note' }],
    publicBase: `https://${NOTES_HOST}`,
  });
  const tokened = await startStandInConnector({
    access: { token: TOKEN },
    tools: [{ name: 'search_notes', annotations: { readOnlyHint: true }, run: () => 'a note' }],
    publicBase: `https://${TOKEN_HOST}`,
  });
  const fetchVirtual = virtualHostFetch({
    [AUTH_HOST]: auth.port,
    [NOTES_HOST]: notes.port,
    [TOKEN_HOST]: tokened.port,
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'personal-agent-'));
  const webRoot = createFixtureWebRoot();
  const model = await startScriptedModel();
  const environment = { HOME: stateDir, SCRIPTED_KEY: 'scripted-key' };
  const profile = {
    type: 'openai',
    model: 'scripted-model',
    baseURL: model.baseURL,
    apiKeyEnv: 'SCRIPTED_KEY',
  };
  saveConfig(stateDir, { ...loadConfig(stateDir), provider: profile });
  const capabilities = createPersonalCapabilities({
    stateDir,
    environment,
    providerAuthority: { managed: false, active: profile },
    goalTickMs: 0,
    deliveryTickMs: 0,
    connectorNetwork: { fetch: fetchVirtual, lookup: async () => ['203.0.113.10'] },
  });
  // Named once the page's port is known; until then a request goes with what the server hands it.
  let named: readonly string[] | undefined;
  const local = await startLocalMode({
    contributions: PERSONAL_CONTRIBUTIONS,
    stateDir,
    provider: createProviderFromProfile(profile, environment),
    model: profile.model,
    tools: capabilities.tools,
    chatTools: [createConnectedWebSearchTool(capabilities.connectors)],
    instructions: capabilities.instructions,
    gui: true,
    api: (request, handed) => capabilities.api(request, named ?? handed),
    landing: capabilities.landing,
    webRoot,
  });
  const url = new URL(local.gui!.url);
  const origins: IOrigins = {
    loopback: url.origin,
    localhost: `http://localhost:${url.port}`,
    port: url.port,
  };
  if (attach !== undefined) {
    named = attach(origins);
    await capabilities.attach(local.agent, { conversations: local.conversations });
  }
  closers.push(async () => {
    await capabilities.dispose();
    await local.stop();
    await model.close();
    await auth.close();
    await notes.close();
    await tokened.close();
    rmSync(webRoot, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  });
  // The probe signs in through the page and reads the state directory; nothing else of the harness is used.
  const started = { stateDir, local, capabilities, model } as unknown as IHarness;
  // Connector ids are minted per run; an answer that names one shows `<id>` instead.
  const minted: string[] = [];
  const probe = await startProbe(started, { mask: minted });

  /** Sets up a connector the recording is not about, and checks that it was made. */
  async function add(title: string, host: string, authMode?: string): Promise<string> {
    const made = await probe.client.send('POST', 'connectors', {
      title,
      kind: 'notes',
      endpoint: `https://${host}/mcp`,
      ...(authMode !== undefined && { auth: authMode }),
    });
    expect(made.status).toBe(200);
    const id = (made.body as { connector: { id: string } }).connector.id;
    minted.push(id);
    return id;
  }

  /**
   * Records what a browser is shown when it returns from a sign-in with this query: the status and the
   * heading and line of the fixed page, read from the page the agent serves at the landing path.
   */
  async function land(label: string, query: string): Promise<void> {
    const page = await fetch(`${origins.loopback}${capabilities.landing.path}?${query}`);
    const html = await page.text();
    words[`${label}:landing`] = {
      status: page.status,
      heading: /<h1[^>]*>(.*?)<\/h1>/u.exec(html)?.[1],
      line: /<p>(.*?)<\/p>/u.exec(html)?.[1],
    };
  }

  const words: Record<string, unknown> = {};

  /**
   * Records a call, and beside it the fixed words of the sign-in status it answered (its state and reason)
   * and the origin a sign-in would return to, named instead of written with a port. The shape of a body
   * does not tell a connecting sign-in from a failed one.
   */
  async function call(
    label: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<IApiReply> {
    const reply = await probe.call(label, method, path, body);
    const status = (reply.body as { status?: Record<string, unknown> } | null)?.status;
    if (typeof status?.['state'] === 'string') {
      let redirect: string | undefined;
      if (typeof status['redirectUri'] === 'string') {
        redirect = status['redirectUri']
          .split(origins.loopback)
          .join('<loopback>')
          .split(origins.localhost)
          .join('<localhost>')
          .split(PUBLIC_ORIGIN)
          .join('<public>');
      }
      words[`${label}:words`] = {
        state: status['state'],
        ...(typeof status['reason'] === 'string' && { reason: status['reason'] }),
        ...(redirect !== undefined && { redirectUri: redirect }),
      };
    }
    const replaced = (reply.body as { replaced?: unknown; reason?: unknown } | null) ?? {};
    if (typeof replaced.replaced === 'boolean') {
      words[`${label}:replacement`] = {
        replaced: replaced.replaced,
        ...(typeof replaced.reason === 'string' && { reason: replaced.reason }),
      };
    }
    return reply;
  }

  return { probe, origins, add, call, land, recorded: () => ({ ...probe.results, ...words }) };
}

/** Connects a fresh OAuth connector with this body and records the answer. */
async function connectFresh(
  world: Awaited<ReturnType<typeof startWorld>>,
  label: string,
  body: unknown,
): Promise<void> {
  const id = await world.add(`Oauth ${label}`, NOTES_HOST);
  const reply = await world.call(label, 'POST', `connectors/${id}/connect`, body);
  // A sign-in left waiting for consent holds one of the few open callbacks, and the next attempt would fail
  // for want of one; the recording is about the origin, so each accepted sign-in is ended here.
  if (reply.status === 200) {
    const left = await world.probe.client.send('POST', `connectors/${id}/disconnect`, {});
    expect(left.status).toBe(200);
  }
}

describe('the origins a connector sign-in accepts', () => {
  it('attached with the loopback, localhost and public origins: each is accepted and others are refused', async () => {
    const world = await startWorld(ALL_THREE);
    const { origins } = world;
    const connect = (label: string, origin: unknown) => connectFresh(world, label, { origin });

    await connect('accept-loopback', origins.loopback);
    await connect('accept-localhost-name', origins.localhost);
    await connect('accept-public', PUBLIC_ORIGIN);
    // The origin is read as an address and cut down to scheme, host and port, so these are the same origins.
    await connect('accept-uppercase-scheme-and-host', origins.loopback.toUpperCase());
    await connect('accept-uppercase-localhost', origins.localhost.toUpperCase());
    await connect('accept-uppercase-public-host', 'https://AGENT.example.test');
    await connect('accept-trailing-slash', `${origins.loopback}/`);
    await connect('accept-with-path', `${origins.loopback}/some/path`);
    await connect('accept-with-query-and-fragment', `${origins.loopback}/?a=1#frag`);
    await connect('accept-with-user-info', `http://user:pass@127.0.0.1:${origins.port}`);
    await connect('accept-public-explicit-default-port', 'https://agent.example.test:443');

    const oauth = await world.add('Oauth refused', NOTES_HOST);
    const refuse = (label: string, body: unknown) =>
      world.call(label, 'POST', `connectors/${oauth}/connect`, body);
    await refuse('refuse-foreign', { origin: 'https://evil.example' });
    await refuse('refuse-foreign-same-port', { origin: `http://evil.example:${origins.port}` });
    await refuse('refuse-malformed', { origin: 'not a url' });
    await refuse('refuse-no-scheme', { origin: `127.0.0.1:${origins.port}` });
    await refuse('refuse-different-port', { origin: 'http://127.0.0.1:1' });
    await refuse('refuse-no-port', { origin: 'http://127.0.0.1' });
    await refuse('refuse-other-scheme-same-host', { origin: `https://127.0.0.1:${origins.port}` });
    await refuse('refuse-public-over-plain-http', { origin: 'http://agent.example.test' });
    await refuse('refuse-public-with-other-port', { origin: 'https://agent.example.test:8443' });
    await refuse('refuse-ipv6-loopback', { origin: `http://[::1]:${origins.port}` });
    await refuse('refuse-opaque-origin', { origin: 'null' });
    await refuse('refuse-empty-origin', { origin: '' });
    await refuse('refuse-blank-origin', { origin: '   ' });
    await refuse('refuse-origin-not-a-string', { origin: 42 });
    await refuse('refuse-origin-null', { origin: null });
    await refuse('refuse-origin-list', { origin: [origins.loopback] });
    await refuse('refuse-no-origin', {});
    await refuse('refuse-no-body', undefined);
    await world.call('refuse-unknown-connector', 'POST', 'connectors/nothing-here/connect', {
      origin: origins.loopback,
    });

    await expectGolden(world.recorded(), 'origins-all-three');
  }, 60_000);

  it('attached with the loopback origin only: its localhost name and the public address are refused', async () => {
    const world = await startWorld(LOOPBACK_ONLY);
    const { origins } = world;

    await connectFresh(world, 'accept-loopback', { origin: origins.loopback });
    await connectFresh(world, 'accept-loopback-with-path', {
      origin: `${origins.loopback}/x`,
    });
    const oauth = await world.add('Oauth refused', NOTES_HOST);
    const refuse = (label: string, body: unknown) =>
      world.call(label, 'POST', `connectors/${oauth}/connect`, body);
    await refuse('refuse-localhost-name', { origin: origins.localhost });
    await refuse('refuse-public', { origin: PUBLIC_ORIGIN });
    await refuse('refuse-no-origin', {});

    await expectGolden(world.recorded(), 'origins-loopback-only');
  }, 60_000);

  it('attached with no origin at all: an agent whose page has no address refuses every OAuth sign-in', async () => {
    const world = await startWorld(() => []);
    const { origins } = world;
    const oauth = await world.add('Oauth', NOTES_HOST);
    const refuse = (label: string, body: unknown) =>
      world.call(label, 'POST', `connectors/${oauth}/connect`, body);
    await refuse('refuse-loopback', { origin: origins.loopback });
    await refuse('refuse-no-origin', {});

    await expectGolden(world.recorded(), 'origins-attached-empty');
  }, 60_000);

  it('before attach: the origin list is empty, every origin is refused and a token sign-in is recorded', async () => {
    const world = await startWorld(undefined);
    const { origins } = world;
    const oauth = await world.add('Oauth', NOTES_HOST);
    const tokened = await world.add('Tokened', TOKEN_HOST, 'token');
    const refuse = (label: string, body: unknown) =>
      world.call(label, 'POST', `connectors/${oauth}/connect`, body);
    await refuse('oauth-loopback', { origin: origins.loopback });
    await refuse('oauth-localhost-name', { origin: origins.localhost });
    await refuse('oauth-public', { origin: PUBLIC_ORIGIN });
    await refuse('oauth-no-origin', {});
    await world.call('token-with-token', 'POST', `connectors/${tokened}/connect`, { token: TOKEN });
    await world.call('token-view', 'GET', `connectors/${tokened}`);
    await world.call('token-with-origin', 'POST', `connectors/${tokened}/connect`, {
      origin: origins.loopback,
      token: TOKEN,
    });
    // A return from a service reaches the page whether or not the agent is attached; nothing waits for it.
    await world.land('return-with-unknown-state', 'state=made-up&code=made-up');
    await world.land('return-without-state', '');

    await expectGolden(world.recorded(), 'origins-before-attach');
  }, 60_000);

  it('a token connector needs no origin; a given origin is still checked; the token and client secret are checked', async () => {
    const world = await startWorld(ALL_THREE);
    const { origins } = world;
    const fresh = (title: string) => world.add(title, TOKEN_HOST, 'token');
    const connect = (id: string, label: string, body: unknown) =>
      world.call(label, 'POST', `connectors/${id}/connect`, body);

    // Signing in.
    await connect(await fresh('Token a'), 'token-without-origin', { token: TOKEN });
    await connect(await fresh('Token b'), 'token-with-loopback-origin', {
      origin: origins.loopback,
      token: TOKEN,
    });
    await connect(await fresh('Token c'), 'token-with-public-origin', {
      origin: PUBLIC_ORIGIN,
      token: TOKEN,
    });
    const refused = await fresh('Token refused');
    await connect(refused, 'token-with-foreign-origin', {
      origin: 'https://evil.example',
      token: TOKEN,
    });
    await connect(refused, 'token-with-malformed-origin', { origin: 'not a url', token: TOKEN });
    await connect(refused, 'token-with-empty-origin', { origin: '', token: TOKEN });
    await connect(refused, 'no-token-no-origin', {});
    await connect(refused, 'no-token-with-good-origin', { origin: origins.loopback });
    await connect(refused, 'empty-token', { token: '' });
    await connect(refused, 'token-with-space', { token: 'has space' });
    await connect(refused, 'token-not-a-string', { token: 42 });
    await connect(refused, 'token-with-client-secret', { token: TOKEN, clientSecret: 'a-secret' });
    await connect(refused, 'client-secret-without-token', { clientSecret: 'a-secret' });
    await connect(refused, 'token-with-bad-client-secret', {
      token: TOKEN,
      clientSecret: 'has space',
    });
    await connect(refused, 'wrong-token', { token: 'a-wrong-token-for-the-service' });
    const oauth = await world.add('Oauth', NOTES_HOST);
    await connect(oauth, 'oauth-with-token', { origin: origins.loopback, token: TOKEN });
    await connect(oauth, 'oauth-with-token-and-no-origin', { token: TOKEN });
    const open = await world.add('Open', TOKEN_HOST, 'none');
    await connect(open, 'no-sign-in-needed', { origin: origins.loopback });

    // Replacing a held token.
    const held = await fresh('Token held');
    await connect(held, 'held-first-connect', { token: TOKEN });
    const replace = (id: string, label: string, body: unknown) =>
      world.call(label, 'POST', `connectors/${id}/token`, body);
    await replace(held, 'replace-with-same-token', { token: TOKEN });
    await replace(held, 'replace-with-wrong-token', { token: 'a-wrong-token-for-the-service' });
    await replace(held, 'replace-without-token', {});
    await replace(held, 'replace-with-empty-token', { token: '' });
    await replace(held, 'replace-with-spaced-token', { token: 'has space' });
    await replace(held, 'replace-with-token-and-client-secret', {
      token: TOKEN,
      clientSecret: 'a-secret',
    });
    await replace(held, 'replace-with-token-and-origin', {
      token: TOKEN,
      origin: 'https://x.test',
    });
    await replace(held, 'replace-with-no-body', undefined);
    await replace(await fresh('Token unconnected'), 'replace-before-connect', { token: TOKEN });
    await replace(oauth, 'replace-on-oauth-connector', { token: TOKEN });
    await replace(open, 'replace-on-connector-without-sign-in', { token: TOKEN });
    await world.call('replace-on-unknown-connector', 'POST', 'connectors/nothing-here/token', {
      token: TOKEN,
    });

    await expectGolden(world.recorded(), 'origins-token-connectors');
  }, 60_000);
});
