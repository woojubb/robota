/**
 * Records what the connectors' part of the personal API answers (status, body shape, error text and the
 * words that decide behaviour, such as a connection's state and what each tool was given) for an OAuth
 * service, a service that takes a token, a service that needs no sign-in and a connector provisioned by
 * key, so that any change of an answer appears as a change of a golden file instead of passing unnoticed.
 * No answer may carry a credential value or a credential field; every call checks that.
 *
 * Connector routes do not depend on the agent's own browser, yet the harness would look for a Chromium on
 * the machine; it is stated here so the recordings are the same with and without one.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { expectGolden, startProbe } from '../../testing/api-probe.js';
import { createFixtureWebRoot, startHarness } from '../../testing/harness.js';
import { toolResults } from '../../testing/scripted-model.js';
import {
  startStandInAuthorizationServer,
  startStandInConnector,
  virtualHostFetch,
  withTokenCheck,
} from '../../testing/stand-in-connector.js';

import type { IApiReply } from '../../testing/harness.js';
import type {
  IStandInAuthorizationOptions,
  IStandInTool,
} from '../../testing/stand-in-connector.js';

const AUTH_HOST = 'auth.stand-in.test';
const NOTES_HOST = 'notes.stand-in.test';
const TOKENED_HOST = 'tokened.stand-in.test';
const HEADED_HOST = 'headed.stand-in.test';
const OPEN_HOST = 'open.stand-in.test';
const PROVISIONED_HOST = 'provisioned.stand-in.test';
const REGISTRY_HOST = 'registry.stand-in.test';

const TOKEN = 'static-token-for-standin-0001';
const WRONG_TOKEN = 'a-token-the-service-refuses-01';
const REPLACEMENT = 'replacement-token-for-standin-02';
const CLIENT_SECRET = 'registered-client-secret-123';
const PROVISION_TOKEN = 'provision-token-for-standin-03';
const PROVISION_OTHER_TOKEN = 'provision-other-token-standin-4';
/** Values that must never appear in any answer. */
const SECRETS = [
  TOKEN,
  WRONG_TOKEN,
  REPLACEMENT,
  CLIENT_SECRET,
  PROVISION_TOKEN,
  PROVISION_OTHER_TOKEN,
];
/** Names of fields that would carry a credential; no answer may have one. */
const SECRET_FIELD = /^(token|clientSecret|secret|accessToken|refreshToken|password|code)$/iu;

const NOTES: IStandInTool[] = [
  {
    name: 'search_notes',
    description: 'Find notes',
    annotations: { readOnlyHint: true },
    run: () => 'Trip to Busan on May 3.',
  },
  {
    name: 'create_note',
    description: 'Write a note',
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: (args) => `created ${JSON.stringify(args)}`,
  },
  // A tool that claims nothing about itself is treated as a write.
  { name: 'delete_note', run: () => 'deleted' },
];

const PROVISIONED: IStandInTool[] = [
  { name: 'search_notes', annotations: { readOnlyHint: true }, run: () => 'Found a note.' },
  { name: 'list_titles', annotations: { readOnlyHint: true }, run: () => 'A title' },
  { name: 'create_note', annotations: { readOnlyHint: false }, run: () => 'Created a note' },
];

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A stand-in for the public registry of services; what it answers is switched by the test. */
async function startRegistry() {
  const state = { mode: 'ok' as 'ok' | 'refused', asked: [] as string[] };
  const server = createServer((request, response) => {
    state.asked.push(request.url ?? '');
    if (state.mode === 'refused') {
      response.writeHead(503).end('no');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        servers: [
          {
            server: {
              name: 'example.test/notes',
              title: 'Example notes',
              description: 'Find and file notes',
              remotes: [{ type: 'streamable-http', url: 'https://notes.example.test/mcp' }],
            },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active' } },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return {
    state,
    port: typeof address === 'object' && address !== null ? address.port : 0,
  };
}

/** The key names of a recorded shape, however deep. */
function shapeKeys(shape: unknown): string[] {
  if (Array.isArray(shape)) return shape.flatMap(shapeKeys);
  if (typeof shape !== 'object' || shape === null) return [];
  return Object.entries(shape).flatMap(([key, child]) => [key, ...shapeKeys(child)]);
}

interface IWorldOptions {
  readonly authorization?: Omit<IStandInAuthorizationOptions, 'publicBase'>;
  /** The registry the add form searches: a stand-in port, `null` for none. */
  readonly registryPort?: number | null;
}

/** The services, one agent and a probe signed in to it as a browser is. */
async function world(options: IWorldOptions = {}) {
  const auth = withTokenCheck(
    await startStandInAuthorizationServer({
      publicBase: `https://${AUTH_HOST}`,
      ...options.authorization,
    }),
  );
  const notes = await startStandInConnector({
    authorization: auth,
    tools: NOTES,
    publicBase: `https://${NOTES_HOST}`,
  });
  const tokened = await startStandInConnector({
    access: { token: TOKEN },
    tools: NOTES,
    publicBase: `https://${TOKENED_HOST}`,
  });
  const headed = await startStandInConnector({
    access: { token: TOKEN, header: 'x-api-key' },
    tools: NOTES,
    publicBase: `https://${HEADED_HOST}`,
  });
  const open = await startStandInConnector({
    access: 'open',
    tools: NOTES,
    publicBase: `https://${OPEN_HOST}`,
  });
  const provisioned = await startStandInConnector({
    access: { token: PROVISION_TOKEN },
    tools: PROVISIONED,
    publicBase: `https://${PROVISIONED_HOST}`,
  });
  cleanups.push(
    auth.close,
    notes.close,
    tokened.close,
    headed.close,
    open.close,
    provisioned.close,
  );
  const transport = virtualHostFetch({
    [AUTH_HOST]: auth.port,
    [NOTES_HOST]: notes.port,
    [TOKENED_HOST]: tokened.port,
    [HEADED_HOST]: headed.port,
    [OPEN_HOST]: open.port,
    [PROVISIONED_HOST]: provisioned.port,
    ...(options.registryPort != null && { [REGISTRY_HOST]: options.registryPort }),
  });
  const webRoot = createFixtureWebRoot();
  cleanups.push(() => rmSync(webRoot, { recursive: true, force: true }));
  const harness = await startHarness({
    gui: true,
    webRoot,
    browserAvailable: () => false,
    connectorNetwork: { fetch: transport, lookup: async () => ['203.0.113.10'] },
    connectorRegistryUrl: options.registryPort == null ? null : `https://${REGISTRY_HOST}`,
  });
  cleanups.push(() => harness.close());
  const probe = await startProbe(harness);
  const words: Record<string, unknown> = {};
  const origin = new URL(harness.local.gui!.url).origin;

  /** A probed call that also proves no credential value is in the answer. */
  const call = async (
    label: string,
    method: string,
    path: string,
    body?: unknown,
    request?: { cookie?: boolean; write?: boolean },
  ): Promise<IApiReply> => {
    const reply = await probe.call(label, method, path, body, request);
    const text = JSON.stringify(reply.body);
    for (const secret of SECRETS) expect(text, label).not.toContain(secret);
    const spoken = wordsOf(reply.body);
    if (spoken !== undefined) words[label] = spoken;
    return reply;
  };
  /** An unrecorded call, for the reads that only prepare the next recorded one. */
  const quiet = (method: string, path: string, body?: unknown) =>
    probe.client.send(method, path, body);

  /** A connector that must be created, as setup rather than as the thing recorded. */
  const add = async (label: string, body: Record<string, unknown>): Promise<string> => {
    const reply = await call(label, 'POST', 'connectors', body);
    expect(reply.status, label).toBe(200);
    return (reply.body as { connector: { id: string } }).connector.id;
  };
  /**
   * Waits until a connector is in `state` and its case settings have settled. A sign-in that ended, by
   * consent or by refusal, is still being completed in the background for a moment: its state is already
   * visible while the case settings still read as signing in, so a read before this settles is not stable.
   * Only a sign-in the person has yet to answer is read without waiting, and it reads the same until then.
   */
  const settled = (id: string, state: string) =>
    vi.waitFor(
      async () => {
        const view = ((await quiet('GET', `connectors/${id}`)).body as any).connector;
        expect(view.status.state).toBe(state);
        if (state !== 'connecting') {
          expect(view.caseActionSigningIn).toBeUndefined();
          expect(view.caseActionTransition).toBeUndefined();
          expect(view.caseActionChangePending).toBeUndefined();
          expect(view.caseActionScopeError).toBeUndefined();
        }
      },
      { timeout: 10_000, interval: 25 },
    );
  /** What the person's browser does: consent at the service, then follow the redirect back. */
  const consent = async (authorizationUrl: string, decision: 'approve' | 'deny' = 'approve') => {
    const page = await (await transport(authorizationUrl)).text();
    const link = new RegExp(`id="${decision}" href="([^"]+)"`, 'u').exec(page)?.[1];
    if (link === undefined) throw new Error('the consent page offers no such choice');
    const redirect = await transport(new URL(link, authorizationUrl).href, { redirect: 'manual' });
    expect((await fetch(redirect.headers.get('location')!)).status).toBe(200);
  };
  /** Sign an OAuth connector in as setup (outside the recorded calls). */
  const signIn = async (id: string, decision: 'approve' | 'deny' = 'approve') => {
    const started = await quiet('POST', `connectors/${id}/connect`, { origin });
    expect(started.status).toBe(200);
    await consent((started.body as any).status.authorizationUrl, decision);
    await settled(id, decision === 'approve' ? 'connected' : 'failed');
  };
  /** The revision the case settings of a connector are at, read for the next change. */
  const revision = async (id: string): Promise<string> =>
    ((await quiet('GET', `connectors/${id}/case-actions`)).body as any).connector
      .caseActionRevision;

  /** Writes the golden after proving no answer has a credential field. */
  const record = async (name: string, extra: Record<string, unknown> = {}) => {
    const credentialFields = shapeKeys(
      Object.values(probe.results).map((result) => result.shape),
    ).filter((key) => SECRET_FIELD.test(key));
    expect(credentialFields).toEqual([]);
    const answers = Object.fromEntries(
      Object.entries(probe.results).map(([label, result]) => [
        label,
        words[label] === undefined ? result : { ...result, words: words[label] },
      ]),
    );
    await expectGolden({ ...answers, ...extra }, `connectors-${name}`);
  };

  return {
    auth,
    notes,
    tokened,
    open,
    provisioned,
    harness,
    origin,
    probe,
    call,
    quiet,
    add,
    settled,
    consent,
    signIn,
    revision,
    record,
  };
}

/**
 * The enumerated words and counts of an answer (states, reasons, access labels, decisions, the tools a
 * connector was given): the shape alone says only that a field is a string, and these are what a
 * change of behaviour would flip. Nothing here can carry a credential, an id or a time.
 */
function wordsOf(body: unknown): Record<string, unknown> | undefined {
  const isRecord = (value: unknown): value is Record<string, any> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const pick = (source: Record<string, any>, keys: readonly string[]) =>
    Object.fromEntries(
      keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
    );
  const status = (value: unknown) =>
    isRecord(value) ? pick(value, ['state', 'reason', 'scope']) : undefined;
  const connector = (value: unknown): Record<string, unknown> | undefined => {
    if (!isRecord(value)) return undefined;
    return {
      ...pick(value, [
        'title',
        'kind',
        'auth',
        'tokenHeader',
        'attention',
        'caseActionTools',
        'caseActionScopeError',
        'caseActionTransition',
        'caseActionSigningIn',
        'caseActionChangePending',
      ]),
      ...(isRecord(value['oauth']) && {
        oauth: pick(value['oauth'], ['clientId', 'scopes', 'authorizationParams']),
      }),
      ...(isRecord(value['status']) && { status: status(value['status']) }),
      ...(isRecord(value['sync']) && { sync: pick(value['sync'], ['everyMinutes']) }),
      ...(Array.isArray(value['tools']) && {
        tools: value['tools'].map((tool: Record<string, any>) =>
          [tool['name'], tool['access'], tool['decision']]
            .filter((part) => part !== undefined)
            .join(':'),
        ),
      }),
    };
  };
  if (!isRecord(body)) return undefined;
  const words: Record<string, unknown> = {};
  if (isRecord(body['connector'])) words['connector'] = connector(body['connector']);
  if (Array.isArray(body['connectors'])) words['connectors'] = body['connectors'].map(connector);
  if (isRecord(body['status'])) words['status'] = status(body['status']);
  if (isRecord(body['operation']))
    words['operation'] = pick(body['operation'], ['state', 'reason']);
  if (isRecord(body['outcome']))
    words['outcome'] = pick(body['outcome'], ['removed', 'revocation']);
  if (Array.isArray(body['entries'])) {
    words['entries'] = body['entries'].map((entry: Record<string, any>) =>
      pick(entry, ['title', 'endpoint', 'kind', 'auth', 'source']),
    );
  }
  if (Array.isArray(body['fenced'])) words['fenced'] = body['fenced'].length;
  for (const key of [
    'replaced',
    'reason',
    'forgotten',
    'count',
    'registry',
    'connectorRemoved',
    'caseActionScopeCleanupFailed',
  ]) {
    if (body[key] !== undefined) words[key] = body[key];
  }
  return Object.keys(words).length === 0 ? undefined : words;
}

/** A model that reads, keeps one fact and reports, whatever else it is shown. */
function syncScript(id: string) {
  return (request: Parameters<typeof toolResults>[0]) => {
    const done = toolResults(request).length;
    if (done === 0) {
      return {
        tool: 'ConnectorRead',
        args: { connector: id, tool: 'search_notes', argumentsJson: '{"query":"trip"}' },
      };
    }
    if (done === 1) {
      return {
        tool: 'ConnectorKeep',
        args: {
          connector: id,
          page: 'Trips',
          kind: 'topic',
          claim: 'Trip to Busan on May 3',
          reference: 'Trip note',
        },
      };
    }
    return { text: 'Kept 1 fact on Trips.' };
  };
}

it('lists, creates and reads connectors, and answers a route it has no verb for', async () => {
  const w = await world();
  const { call } = w;
  await call('no-cookie-list', 'GET', 'connectors', undefined, { cookie: false });
  await call('no-write-header-create', 'POST', 'connectors', {}, { write: false });
  await call('list-empty', 'GET', 'connectors');

  const valid = { title: 'Notes', kind: 'notes', endpoint: `https://${NOTES_HOST}/mcp` };
  const refusedCreations: Record<string, unknown> = {
    'create-body-not-an-object': 'text',
    'create-body-list': [],
    'create-empty': {},
    'create-title-only': { title: 'Notes' },
    'create-title-blank': { ...valid, title: '  ' },
    'create-unknown-kind': { ...valid, kind: 'gadget' },
    'create-plain-http-endpoint': { ...valid, endpoint: `http://${NOTES_HOST}/mcp` },
    'create-endpoint-not-an-address': { ...valid, endpoint: 'not an address' },
    'create-endpoint-with-credentials': {
      ...valid,
      endpoint: `https://user:pass@${NOTES_HOST}/mcp`,
    },
    'create-scopes-not-a-list': { ...valid, scopes: 'notes.read' },
    'create-client-id-not-a-string': { ...valid, clientId: 7 },
    'create-auth-not-a-string': { ...valid, auth: 7 },
    'create-auth-unknown': { ...valid, auth: 'password' },
    'create-token-header-not-a-string': { ...valid, auth: 'token', tokenHeader: 7 },
    'create-token-header-owned-by-the-connection': {
      ...valid,
      auth: 'token',
      tokenHeader: 'content-type',
    },
    'create-oauth-options-on-a-token-connector': { ...valid, auth: 'token', clientId: 'my-client' },
    'create-authorization-params-not-words': { ...valid, authorizationParams: { access_type: 7 } },
    'create-authorization-params-a-list': { ...valid, authorizationParams: ['offline'] },
  };
  for (const [label, body] of Object.entries(refusedCreations)) {
    await call(label, 'POST', 'connectors', body);
  }
  // Only the shape of the address is checked on creation; a private address is refused when signing in.
  await call('create-endpoint-on-a-private-address', 'POST', 'connectors', {
    ...valid,
    endpoint: 'https://127.0.0.1/mcp',
  });
  const oauth = await w.add('create-oauth-with-options', {
    title: 'Notes (OAuth)',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
    clientId: 'registered-client',
    scopes: ['notes.read', 'notes.write'],
    authorizationParams: { access_type: 'offline' },
  });
  const minimal = await w.add('create-oauth-minimal', {
    title: 'Notes (minimal)',
    kind: 'other',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  const token = await w.add('create-token-with-header', {
    title: 'Notes (token)',
    kind: 'notes',
    endpoint: `https://${TOKENED_HOST}/mcp`,
    auth: 'token',
    tokenHeader: 'X-Api-Key',
  });
  const none = await w.add('create-none', {
    title: 'Notes (open)',
    kind: 'mail',
    endpoint: `https://${OPEN_HOST}/mcp`,
    auth: 'none',
  });
  await call('create-same-endpoint-again', 'POST', 'connectors', {
    title: 'Notes (OAuth)',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  await call('create-title-trimmed', 'POST', 'connectors', {
    title: '   Padded title   ',
    kind: 'calendar',
    endpoint: `https://${NOTES_HOST}/other`,
  });

  await call('list-after-creating', 'GET', 'connectors');
  await call('read-oauth', 'GET', `connectors/${oauth}`);
  await call('read-minimal', 'GET', `connectors/${minimal}`);
  await call('read-token', 'GET', `connectors/${token}`);
  await call('read-none-refreshed', 'GET', `connectors/${none}?refresh=1`);
  await call('read-refresh-other-value', 'GET', `connectors/${oauth}?refresh=yes`);
  await call('read-unknown', 'GET', 'connectors/connector-unknown');

  await call('put-on-the-list', 'PUT', 'connectors', {});
  await call('delete-on-the-list', 'DELETE', 'connectors');
  await call('delete-one', 'DELETE', `connectors/${oauth}`);
  await call('put-one', 'PUT', `connectors/${oauth}`, {});
  await call('get-unknown-action', 'GET', `connectors/${oauth}/nonexistent`);
  await call('post-unknown-action', 'POST', `connectors/${oauth}/nonexistent`, {});
  await call('get-on-a-post-only-action', 'GET', `connectors/${oauth}/connect`);
  await call('get-on-sync', 'GET', `connectors/${oauth}/sync`);
  await call('post-on-pulled', 'POST', `connectors/${oauth}/pulled`, {});
  await call('post-on-attention', 'POST', `connectors/${oauth}/attention`, { text: 'x' });
  await call('put-on-tools', 'PUT', `connectors/${oauth}/tools/search_notes`, {
    decision: 'read',
  });
  await call('tools-without-a-tool-name', 'POST', `connectors/${oauth}/tools`, {
    decision: 'read',
  });
  await call('extra-segment-after-tool', 'POST', `connectors/${oauth}/tools/search_notes/extra`, {
    decision: 'read',
  });
  await call('post-to-the-catalog', 'POST', 'connectors/catalog', {});
  await call('post-to-the-summary', 'POST', 'connectors/case-actions/summary', {});
  await call('get-the-fence', 'GET', 'connectors/case-actions/fence');
  await call('list-unchanged-by-the-refusals', 'GET', 'connectors');
  await w.record('list-create-read');
});

it('signs an OAuth connector in through the person’s browser, and says why it cannot', async () => {
  const w = await world();
  const { call } = w;
  const id = await w.add('create', {
    title: 'Notes',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  const withClient = await w.add('create-with-client-id', {
    title: 'Notes with a client',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/other`,
    clientId: 'registered-client',
  });
  const path = `connectors/${id}`;

  await call(
    'connect-no-cookie',
    'POST',
    `${path}/connect`,
    { origin: w.origin },
    { cookie: false },
  );
  await call(
    'connect-no-write-header',
    'POST',
    `${path}/connect`,
    { origin: w.origin },
    { write: false },
  );
  await call('connect-without-a-body', 'POST', `${path}/connect`);
  await call('connect-empty-body', 'POST', `${path}/connect`, {});
  await call('connect-origin-not-a-string', 'POST', `${path}/connect`, { origin: 7 });
  await call('connect-origin-blank', 'POST', `${path}/connect`, { origin: ' ' });
  await call('connect-origin-not-an-address', 'POST', `${path}/connect`, {
    origin: 'not an address',
  });
  await call('connect-origin-another-site', 'POST', `${path}/connect`, {
    origin: 'https://evil.example',
  });
  await call('connect-token-for-an-oauth-service', 'POST', `${path}/connect`, {
    origin: w.origin,
    token: WRONG_TOKEN,
  });
  await call('connect-secret-without-a-client-id', 'POST', `${path}/connect`, {
    origin: w.origin,
    clientSecret: CLIENT_SECRET,
  });
  await call('connect-secret-with-spaces', 'POST', `connectors/${withClient}/connect`, {
    origin: w.origin,
    clientSecret: 'two words',
  });
  await call('replace-token-on-an-oauth-service', 'POST', `${path}/token`, { token: WRONG_TOKEN });
  await call('read-before-connecting', 'GET', path);

  const started = await call('connect', 'POST', `${path}/connect`, { origin: w.origin });
  expect(started.status).toBe(200);
  await call('connect-again-while-waiting', 'POST', `${path}/connect`, { origin: w.origin });
  await call('read-while-connecting', 'GET', path);
  await call('list-while-connecting', 'GET', 'connectors');
  await call('pulled-while-connecting', 'GET', `${path}/pulled`);
  await call('replace-token-while-connecting', 'POST', `${path}/token`, { token: WRONG_TOKEN });
  await call('sync-while-connecting', 'POST', `${path}/sync`, { everyMinutes: 60 });
  await w.consent((started.body as any).status.authorizationUrl, 'deny');
  await w.settled(id, 'failed');
  await call('read-after-a-declined-consent', 'GET', path);
  await call('sync-after-a-declined-consent', 'POST', `${path}/sync`, { everyMinutes: 60 });

  const second = await call('connect-after-a-failure', 'POST', `${path}/connect`, {
    origin: w.origin,
  });
  expect(second.status).toBe(200);
  await w.consent((second.body as any).status.authorizationUrl);
  await w.settled(id, 'connected');
  await call('read-connected', 'GET', path);
  await call('read-connected-refreshed', 'GET', `${path}?refresh=1`);
  await call('list-connected', 'GET', 'connectors');
  await call('connect-again-when-connected', 'POST', `${path}/connect`, { origin: w.origin });
  await call('read-after-a-second-sign-in', 'GET', path);
  // Leave nothing waiting for a person who is not there.
  await w.quiet('POST', `${path}/disconnect`, {});
  await w.record('oauth-sign-in');
});

it('signs in with a client secret the person registered, and never repeats it', async () => {
  const w = await world({
    authorization: { requiredClientSecret: CLIENT_SECRET, refreshOnlyWhenOfflineRequested: true },
  });
  const { call } = w;
  const id = await w.add('create', {
    title: 'Notes',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
    clientId: 'registered-client',
    authorizationParams: { access_type: 'offline', prompt: 'consent' },
  });
  const path = `connectors/${id}`;
  await call('connect-secret-not-a-string', 'POST', `${path}/connect`, {
    origin: w.origin,
    clientSecret: 7,
  });
  const withoutSecret = await call('connect-without-the-secret', 'POST', `${path}/connect`, {
    origin: w.origin,
  });
  expect(withoutSecret.status).toBe(200);
  await w.consent((withoutSecret.body as any).status.authorizationUrl);
  await w.settled(id, 'failed');
  await call('read-after-the-service-refused-the-client', 'GET', path);
  const withSecret = await call('connect-with-the-secret', 'POST', `${path}/connect`, {
    origin: w.origin,
    clientSecret: CLIENT_SECRET,
  });
  expect(withSecret.status).toBe(200);
  await w.consent((withSecret.body as any).status.authorizationUrl);
  await w.settled(id, 'connected');
  await call('read-connected', 'GET', path);
  await call('list-connected', 'GET', 'connectors');
  await w.record('oauth-client-secret');
});

it('manages a connected OAuth connector: attention, tool decisions, sync, disconnect and removal', async () => {
  const w = await world();
  const { call } = w;
  const id = await w.add('create', {
    title: 'Notes',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  const path = `connectors/${id}`;
  await call('attention-before-connecting', 'PUT', `${path}/attention`, {
    text: 'Ask me about travel plans.',
  });
  await call('tool-decision-before-connecting', 'POST', `${path}/tools/create_note`, {
    decision: 'blocked',
  });
  await call('sync-before-connecting', 'POST', `${path}/sync`, { everyMinutes: 60 });
  await call('sync-off-before-connecting', 'POST', `${path}/sync`, { everyMinutes: null });
  await call('disconnect-before-connecting', 'POST', `${path}/disconnect`, {});
  await w.signIn(id);

  await call('pulled-nothing', 'GET', `${path}/pulled`);
  await call('attention-not-an-object', 'PUT', `${path}/attention`, 'text');
  await call('attention-no-text', 'PUT', `${path}/attention`, {});
  await call('attention-text-a-number', 'PUT', `${path}/attention`, { text: 7 });
  await call('attention-set', 'PUT', `${path}/attention`, {
    text: 'Ask me about anything that mentions money.',
  });
  await call('attention-read-back', 'GET', path);
  await call('attention-empty-restores-the-default', 'PUT', `${path}/attention`, { text: '' });
  await call('attention-no-cookie', 'PUT', `${path}/attention`, { text: 'x' }, { cookie: false });
  await call(
    'attention-no-write-header',
    'PUT',
    `${path}/attention`,
    { text: 'x' },
    { write: false },
  );
  await call('attention-unknown-connector', 'PUT', 'connectors/connector-unknown/attention', {
    text: 'x',
  });

  await call('decision-no-body', 'POST', `${path}/tools/search_notes`);
  await call('decision-missing', 'POST', `${path}/tools/search_notes`, {});
  await call('decision-not-a-word', 'POST', `${path}/tools/search_notes`, { decision: 'allow' });
  await call('decision-a-number', 'POST', `${path}/tools/search_notes`, { decision: 1 });
  await call('decision-read-a-read-tool', 'POST', `${path}/tools/search_notes`, {
    decision: 'read',
  });
  await call('decision-write-a-read-tool', 'POST', `${path}/tools/search_notes`, {
    decision: 'write',
  });
  await call('decision-read-a-write-tool', 'POST', `${path}/tools/create_note`, {
    decision: 'read',
  });
  await call('decision-write-an-unmarked-tool', 'POST', `${path}/tools/delete_note`, {
    decision: 'write',
  });
  await call('decision-block-a-tool', 'POST', `${path}/tools/create_note`, {
    decision: 'blocked',
  });
  await call('decision-block-a-tool-twice', 'POST', `${path}/tools/create_note`, {
    decision: 'blocked',
  });
  await call('decision-block-a-tool-the-service-lacks', 'POST', `${path}/tools/missing_tool`, {
    decision: 'blocked',
  });
  await call('decision-clear-with-null', 'POST', `${path}/tools/create_note`, { decision: null });
  await call('decision-clear-a-cleared-tool', 'POST', `${path}/tools/create_note`, {
    decision: null,
  });
  await call('decision-unknown-connector', 'POST', 'connectors/connector-unknown/tools/x', {
    decision: 'blocked',
  });
  await call('decisions-read-back', 'GET', path);

  await call('sync-not-a-number', 'POST', `${path}/sync`, { everyMinutes: '60' });
  await call('sync-no-body', 'POST', `${path}/sync`);
  await call('sync-missing-interval', 'POST', `${path}/sync`, {});
  await call('sync-zero-minutes', 'POST', `${path}/sync`, { everyMinutes: 0 });
  await call('sync-too-often', 'POST', `${path}/sync`, { everyMinutes: 1 });
  await call('sync-fraction-of-a-minute', 'POST', `${path}/sync`, { everyMinutes: 60.5 });
  await call('sync-too-rarely', 'POST', `${path}/sync`, { everyMinutes: 10_000_000 });
  await call('sync-enable', 'POST', `${path}/sync`, { everyMinutes: 60 });
  await call('sync-change-the-interval', 'POST', `${path}/sync`, { everyMinutes: 120 });
  await call('sync-read-back', 'GET', path);
  await call('sync-unknown-connector', 'POST', 'connectors/connector-unknown/sync', {
    everyMinutes: 60,
  });
  await call('sync-disable', 'POST', `${path}/sync`, { everyMinutes: null });
  await call('sync-read-back-disabled', 'GET', path);
  await call('sync-disable-again', 'POST', `${path}/sync`, { everyMinutes: null });

  await call('disconnect-no-cookie', 'POST', `${path}/disconnect`, {}, { cookie: false });
  await call('disconnect', 'POST', `${path}/disconnect`, {});
  await call('read-after-disconnect', 'GET', path);
  await call('disconnect-again', 'POST', `${path}/disconnect`, {});
  await call('sync-after-disconnect', 'POST', `${path}/sync`, { everyMinutes: 60 });
  await call('decision-after-disconnect', 'POST', `${path}/tools/create_note`, {
    decision: 'blocked',
  });
  await call('disconnect-unknown-connector', 'POST', 'connectors/connector-unknown/disconnect', {});
  await call('remove-unknown-connector', 'POST', 'connectors/connector-unknown/remove', {});
  await call('remove-no-write-header', 'POST', `${path}/remove`, {}, { write: false });
  await call('remove', 'POST', `${path}/remove`, {});
  await call('read-after-remove', 'GET', path);
  await call('remove-again', 'POST', `${path}/remove`, {});
  await call('pulled-after-remove', 'GET', `${path}/pulled`);
  await call('list-after-remove', 'GET', 'connectors');
  await w.record('oauth-manage');
});

it('counts what a sync pulled and forgets it on request, when a connector leaves', async () => {
  const w = await world();
  const { call } = w;
  const id = await w.add('create', {
    title: 'Notes',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  const path = `connectors/${id}`;
  await w.signIn(id);
  const enabled = await call('sync-enable', 'POST', `${path}/sync`, { everyMinutes: 60 });
  expect(enabled.status).toBe(200);
  w.harness.model.script(syncScript(id));
  const runner = w.harness.capabilities.runner()!;
  await runner.runDue();
  await runner.settled();
  await call('pulled-after-a-run', 'GET', `${path}/pulled`);
  await call('read-after-a-run', 'GET', path);
  await call('list-after-a-run', 'GET', 'connectors');
  await call('disconnect-forget-not-true', 'POST', `${path}/disconnect`, { forgetPulled: 'yes' });
  await w.signIn(id);
  await call('sync-enable-again', 'POST', `${path}/sync`, { everyMinutes: 60 });
  await call('disconnect-and-forget', 'POST', `${path}/disconnect`, { forgetPulled: true });
  await call('pulled-after-forgetting', 'GET', `${path}/pulled`);
  await call('read-after-forgetting', 'GET', path);

  // A second connector keeps what it pulled when the person does not ask to forget it.
  const kept = await w.add('create-second', {
    title: 'Notes again',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  await w.signIn(kept);
  await call('sync-enable-second', 'POST', `connectors/${kept}/sync`, { everyMinutes: 60 });
  w.harness.model.script(syncScript(kept));
  await runner.runDue();
  await runner.settled();
  await call('pulled-second', 'GET', `connectors/${kept}/pulled`);
  await call('remove-and-forget', 'POST', `connectors/${kept}/remove`, { forgetPulled: true });
  await call('pulled-after-removal', 'GET', `connectors/${kept}/pulled`);
  await w.record('oauth-pulled');
});

it('signs a token connector in with a typed token, replaces it, and holds it back from every answer', async () => {
  const w = await world();
  const { call } = w;
  const id = await w.add('create', {
    title: 'Tokened notes',
    kind: 'notes',
    endpoint: `https://${TOKENED_HOST}/mcp`,
    auth: 'token',
  });
  const headed = await w.add('create-with-header', {
    title: 'Tokened notes (header)',
    kind: 'notes',
    endpoint: `https://${HEADED_HOST}/mcp`,
    auth: 'token',
    tokenHeader: 'x-api-key',
  });
  const path = `connectors/${id}`;
  await call('read-before-connecting', 'GET', path);
  await call('connect-without-a-token', 'POST', `${path}/connect`, {});
  await call('connect-empty-token', 'POST', `${path}/connect`, { token: '' });
  await call('connect-token-a-number', 'POST', `${path}/connect`, { token: 7 });
  await call('connect-token-with-a-space', 'POST', `${path}/connect`, { token: 'two words' });
  await call('connect-token-too-long', 'POST', `${path}/connect`, { token: 'x'.repeat(4097) });
  await call('connect-with-a-client-secret', 'POST', `${path}/connect`, {
    token: TOKEN,
    clientSecret: CLIENT_SECRET,
  });
  await call('connect-origin-another-site', 'POST', `${path}/connect`, {
    token: TOKEN,
    origin: 'https://evil.example',
  });
  await call('replace-before-connecting', 'POST', `${path}/token`, { token: REPLACEMENT });
  await call('connect-with-a-refused-token', 'POST', `${path}/connect`, { token: WRONG_TOKEN });
  await call('read-after-a-refused-token', 'GET', path);
  await call('replace-after-a-refused-connect', 'POST', `${path}/token`, { token: REPLACEMENT });
  await call('connect', 'POST', `${path}/connect`, { token: TOKEN });
  await call('read-connected', 'GET', path);
  await call('list-connected', 'GET', 'connectors');
  await call('connect-again-with-the-same-token', 'POST', `${path}/connect`, { token: TOKEN });
  await call('connect-again-with-a-refused-token', 'POST', `${path}/connect`, {
    token: WRONG_TOKEN,
  });
  await call('read-after-a-refused-second-token', 'GET', path);

  await call('replace-without-a-body', 'POST', `${path}/token`);
  await call('replace-without-a-token', 'POST', `${path}/token`, {});
  await call('replace-empty-token', 'POST', `${path}/token`, { token: '' });
  await call('replace-token-with-a-space', 'POST', `${path}/token`, { token: 'two words' });
  await call('replace-with-a-refused-token', 'POST', `${path}/token`, { token: WRONG_TOKEN });
  await call('read-after-a-refused-replacement', 'GET', path);
  w.tokened.rotateToken(REPLACEMENT);
  await call('replace-with-the-new-token', 'POST', `${path}/token`, { token: REPLACEMENT });
  await call('read-after-replacing', 'GET', path);
  await call(
    'replace-no-write-header',
    'POST',
    `${path}/token`,
    { token: REPLACEMENT },
    { write: false },
  );
  await call('replace-unknown-connector', 'POST', 'connectors/connector-unknown/token', {
    token: REPLACEMENT,
  });
  await call('connect-unknown-connector', 'POST', 'connectors/connector-unknown/connect', {
    token: REPLACEMENT,
  });

  await call('decision-block', 'POST', `${path}/tools/create_note`, { decision: 'blocked' });
  await call('sync-enable', 'POST', `${path}/sync`, { everyMinutes: 60 });
  await call('sync-read-back', 'GET', path);
  await call('disconnect', 'POST', `${path}/disconnect`, {});
  await call('read-after-disconnect', 'GET', path);
  await call('replace-after-disconnect', 'POST', `${path}/token`, { token: REPLACEMENT });

  await call('connect-with-a-header-name', 'POST', `connectors/${headed}/connect`, {
    token: TOKEN,
  });
  await call('read-with-a-header-name', 'GET', `connectors/${headed}`);
  await call('remove-connected', 'POST', `connectors/${headed}/remove`, {});
  await call('list-after-remove', 'GET', 'connectors');
  await w.record('token');
});

it('reads a connector that needs no sign-in at once, and refuses to sign it in', async () => {
  const w = await world();
  const { call } = w;
  const id = await w.add('create', {
    title: 'Open notes',
    kind: 'notes',
    endpoint: `https://${OPEN_HOST}/mcp`,
    auth: 'none',
  });
  const path = `connectors/${id}`;
  await call('read', 'GET', path);
  await call('read-refreshed', 'GET', `${path}?refresh=1`);
  await call('list', 'GET', 'connectors');
  await call('connect', 'POST', `${path}/connect`, {});
  await call('connect-with-a-token', 'POST', `${path}/connect`, { token: TOKEN });
  await call('replace-token', 'POST', `${path}/token`, { token: TOKEN });
  await call('pulled', 'GET', `${path}/pulled`);
  await call('attention-set', 'PUT', `${path}/attention`, { text: 'Ask me about travel.' });
  await call('decision-block', 'POST', `${path}/tools/create_note`, { decision: 'blocked' });
  await call('decision-write', 'POST', `${path}/tools/delete_note`, { decision: 'write' });
  await call('decision-read-a-write-tool', 'POST', `${path}/tools/create_note`, {
    decision: 'read',
  });
  await call('sync-enable', 'POST', `${path}/sync`, { everyMinutes: 30 });
  await call('read-after-changes', 'GET', path);
  await call('disconnect', 'POST', `${path}/disconnect`, {});
  await call('read-after-disconnect', 'GET', path);
  await call('sync-after-disconnect', 'POST', `${path}/sync`, { everyMinutes: 30 });
  await call('remove', 'POST', `${path}/remove`, {});
  await call('read-after-remove', 'GET', path);
  await w.record('none');
});

it('settles the case-request tools: summary, fence, per-tool allow and revoke, reset', async () => {
  const w = await world();
  const { call } = w;
  await call('summary-empty', 'GET', 'connectors/case-actions/summary');
  await call('fence-empty', 'POST', 'connectors/case-actions/fence', {});
  await call('fence-no-cookie', 'POST', 'connectors/case-actions/fence', {}, { cookie: false });
  await call(
    'fence-no-write-header',
    'POST',
    'connectors/case-actions/fence',
    {},
    { write: false },
  );
  await call('summary-no-cookie', 'GET', 'connectors/case-actions/summary', undefined, {
    cookie: false,
  });
  const id = await w.add('create', {
    title: 'Notes',
    kind: 'notes',
    endpoint: `https://${NOTES_HOST}/mcp`,
  });
  const open = await w.add('create-open', {
    title: 'Open notes',
    kind: 'notes',
    endpoint: `https://${OPEN_HOST}/mcp`,
    auth: 'none',
  });
  const path = `connectors/${id}/case-actions`;
  await call('summary-not-connected', 'GET', 'connectors/case-actions/summary');
  await call('settings-not-connected', 'GET', path);
  await w.signIn(id);
  await call('summary-connected', 'GET', 'connectors/case-actions/summary');
  await call('settings-connected', 'GET', path);
  await call('settings-unknown-connector', 'GET', 'connectors/connector-unknown/case-actions');
  await call('settings-extra-segment', 'GET', `${path}/create_note`);

  // Opening a page: fences old requests for every connector and answers each one's settings.
  await call('fence-all', 'POST', 'connectors/case-actions/fence', {});
  await call('fence-all-with-a-body', 'POST', 'connectors/case-actions/fence', { x: 1 });
  await call('fence-all-get', 'GET', 'connectors/case-actions/fence');
  await call('open-the-page-settings', 'POST', path, { open: true });
  await call('open-with-another-field', 'POST', path, { open: true, tool: 'create_note' });
  await call('open-unknown-connector', 'POST', 'connectors/connector-unknown/case-actions', {
    open: true,
  });
  await call('fence-by-revision-not-current', 'POST', path, { fence: 'not-a-revision' });
  await call('fence-by-revision-with-another-field', 'POST', path, {
    fence: await w.revision(id),
    allowed: true,
  });
  await call('fence-by-current-revision', 'POST', path, { fence: await w.revision(id) });
  await call(
    'fence-by-revision-unknown-connector',
    'POST',
    'connectors/connector-unknown/case-actions',
    {
      fence: 'x',
    },
  );

  // Allowing a tool for case requests.
  await call('allow-no-body', 'POST', path);
  await call('allow-empty-body', 'POST', path, {});
  await call('allow-no-revision', 'POST', `${path}/create_note`, { allowed: true });
  await call('allow-not-a-boolean', 'POST', `${path}/create_note`, {
    allowed: 'yes',
    revision: await w.revision(id),
  });
  await call('allow-a-reading-tool', 'POST', `${path}/search_notes`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('allow-a-tool-the-service-lacks', 'POST', `${path}/missing_tool`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('allow-with-a-stale-revision', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: 'stale',
  });
  await call('allow-tool-named-in-the-body-and-path', 'POST', `${path}/create_note`, {
    tool: 'delete_note',
    allowed: true,
    revision: await w.revision(id),
  });
  await call(
    'allow-no-cookie',
    'POST',
    `${path}/create_note`,
    {
      allowed: true,
      revision: await w.revision(id),
    },
    { cookie: false },
  );
  await call('allow-tool-in-the-path', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('read-with-the-tool-allowed', 'GET', `connectors/${id}`);
  await call('summary-with-the-tool-allowed', 'GET', 'connectors/case-actions/summary');
  await call('allow-the-same-tool-again', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('allow-tool-in-the-body', 'POST', path, {
    tool: 'delete_note',
    allowed: true,
    revision: await w.revision(id),
  });
  await call('settings-two-tools-allowed', 'GET', path);
  await call('revoke-tool-in-the-body', 'POST', path, {
    tool: 'delete_note',
    allowed: false,
    revision: await w.revision(id),
  });
  await call('revoke-without-a-revision', 'POST', `${path}/create_note`, { allowed: false });
  await call('revoke-tool-in-the-path', 'POST', `${path}/create_note`, {
    allowed: false,
    revision: await w.revision(id),
  });
  await call('revoke-a-tool-not-allowed', 'POST', `${path}/create_note`, {
    allowed: false,
    revision: await w.revision(id),
  });
  await call(
    'allow-unknown-connector',
    'POST',
    'connectors/connector-unknown/case-actions/create_note',
    {
      allowed: true,
      revision: 'x',
    },
  );

  // Blocking an allowed tool also closes its case-request permission.
  await call('allow-before-blocking', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('block-an-allowed-tool', 'POST', `connectors/${id}/tools/create_note`, {
    decision: 'blocked',
  });
  await call('allow-a-blocked-tool', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('unblock-the-tool', 'POST', `connectors/${id}/tools/create_note`, { decision: null });
  await call('settings-after-unblocking', 'GET', path);

  // Reset closes every tool's permission.
  await call('allow-before-reset', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('reset-not-true', 'POST', path, { reset: false });
  await call('reset-without-a-revision', 'POST', path, { reset: true });
  await call('reset-with-a-revision-not-a-string', 'POST', path, { reset: true, revision: 7 });
  await call('reset-with-a-stale-revision', 'POST', path, { reset: true, revision: 'stale' });
  await call('reset-with-a-tool-in-the-path', 'POST', `${path}/create_note`, {
    reset: true,
    revision: await w.revision(id),
  });
  await call('reset-with-a-tool-in-the-body', 'POST', path, {
    reset: true,
    tool: 'create_note',
    revision: await w.revision(id),
  });
  await call('reset-with-allowed-in-the-body', 'POST', path, {
    reset: true,
    allowed: true,
    revision: await w.revision(id),
  });
  await call('reset-unknown-connector', 'POST', 'connectors/connector-unknown/case-actions', {
    reset: true,
    revision: 'x',
  });
  await call('reset', 'POST', path, { reset: true, revision: await w.revision(id) });
  await call('settings-after-reset', 'GET', path);

  // A connector that needs no sign-in has its own settings.
  const openPath = `connectors/${open}/case-actions`;
  await call('open-connector-settings', 'GET', openPath);
  await call('open-connector-allow', 'POST', `${openPath}/create_note`, {
    allowed: true,
    revision: await w.revision(open),
  });
  await call('open-connector-allow-a-reading-tool', 'POST', `${openPath}/search_notes`, {
    allowed: true,
    revision: await w.revision(open),
  });
  await call('summary-two-connectors', 'GET', 'connectors/case-actions/summary');
  await call('fence-two-connectors', 'POST', 'connectors/case-actions/fence', {});

  // Disconnecting and removing close what was allowed.
  await call('allow-before-disconnect', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('disconnect', 'POST', `connectors/${id}/disconnect`, {});
  await call('settings-after-disconnect', 'GET', path);
  await call('allow-when-not-connected', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: await w.revision(id),
  });
  await call('remove', 'POST', `connectors/${id}/remove`, {});
  await call('settings-after-remove', 'GET', path);
  await call('allow-after-remove', 'POST', `${path}/create_note`, {
    allowed: true,
    revision: 'x',
  });
  await call('summary-after-remove', 'GET', 'connectors/case-actions/summary');
  await w.record('case-actions');
});

it('provisions a connector for a host by key: create, repeat, change, read and refuse', async () => {
  const w = await world();
  const { call } = w;
  const settings = {
    title: 'Team notes',
    endpoint: `https://${PROVISIONED_HOST}/mcp`,
    auth: 'token',
    readTools: ['search_notes', 'list_titles'],
  };
  const route = 'connectors/provision/team-notes';
  await call('read-before-provisioning', 'GET', route);
  await call(
    'put-no-cookie',
    'PUT',
    route,
    { ...settings, token: PROVISION_TOKEN },
    { cookie: false },
  );
  await call(
    'put-no-write-header',
    'PUT',
    route,
    { ...settings, token: PROVISION_TOKEN },
    { write: false },
  );
  await call('read-after-refused-requests', 'GET', route);
  await call('key-with-a-space', 'PUT', 'connectors/provision/unsafe%20key', {
    ...settings,
    token: PROVISION_TOKEN,
  });
  await call('key-starting-with-a-dot', 'PUT', 'connectors/provision/.hidden', {
    ...settings,
    token: PROVISION_TOKEN,
  });
  await call('key-read-invalid', 'GET', 'connectors/provision/unsafe%20key');
  await call('key-too-long', 'PUT', `connectors/provision/${'k'.repeat(97)}`, {
    ...settings,
    token: PROVISION_TOKEN,
  });
  await call('no-body', 'PUT', route);
  const withToken = { ...settings, token: PROVISION_TOKEN };
  const refusedBodies: Record<string, unknown> = {
    'body-a-list': [],
    'body-empty': {},
    'auth-oauth': { ...withToken, auth: 'oauth' },
    'auth-missing': { ...withToken, auth: undefined },
    'unexpected-field': { ...withToken, kind: 'notes' },
    'token-missing': settings,
    'token-with-a-space': { ...settings, token: 'two words' },
    'token-a-number': { ...settings, token: 7 },
    'token-for-an-open-service': { ...withToken, auth: 'none' },
    'header-for-an-open-service': { ...settings, auth: 'none', tokenHeader: 'x-api-key' },
    'endpoint-with-a-query': {
      ...withToken,
      endpoint: `https://${PROVISIONED_HOST}/mcp?unexpected=yes`,
    },
    'endpoint-plain-http': { ...withToken, endpoint: `http://${PROVISIONED_HOST}/mcp` },
    'title-missing': { ...withToken, title: undefined },
    'read-tools-empty': { ...withToken, readTools: [] },
    'read-tools-not-a-list': { ...withToken, readTools: 'search_notes' },
    'read-tool-blank': { ...withToken, readTools: [''] },
    'read-tool-with-a-space': { ...withToken, readTools: ['two words'] },
    'read-tools-too-many': {
      ...withToken,
      readTools: Array.from({ length: 33 }, (_, index) => `tool_${index}`),
    },
  };
  for (const [label, body] of Object.entries(refusedBodies)) {
    await call(label, 'PUT', route, body);
  }
  await call('read-after-refused-bodies', 'GET', route);
  await call('connectors-after-refused-bodies', 'GET', 'connectors');

  const created = await call('create', 'PUT', route, { ...settings, token: PROVISION_TOKEN });
  expect(created.status).toBe(200);
  expect((created.body as any).operation.state).toBe('installed');
  const id = (created.body as any).operation.connectorId as string;
  await call('repeat-the-same-settings', 'PUT', route, { ...settings, token: PROVISION_TOKEN });
  await call('repeat-with-another-token', 'PUT', route, {
    ...settings,
    token: PROVISION_OTHER_TOKEN,
  });
  await call('repeat-without-the-token', 'PUT', route, settings);
  await call('repeat-with-the-title-padded-and-the-tools-reordered', 'PUT', route, {
    ...settings,
    title: '  Team   notes ',
    readTools: ['list_titles', 'search_notes', 'list_titles'],
    token: PROVISION_TOKEN,
  });
  await call('repeat-with-another-title', 'PUT', route, {
    ...settings,
    title: 'Another connector',
    token: PROVISION_TOKEN,
  });
  await call('repeat-with-another-endpoint', 'PUT', route, {
    ...settings,
    endpoint: `https://${PROVISIONED_HOST}/other`,
    token: PROVISION_TOKEN,
  });
  await call('repeat-with-fewer-tools', 'PUT', route, {
    ...settings,
    readTools: ['search_notes'],
    token: PROVISION_TOKEN,
  });
  await call('repeat-with-open-access', 'PUT', route, {
    ...settings,
    auth: 'none',
    token: undefined,
  });
  await call('read-found', 'GET', route);
  await call('read-another-key', 'GET', 'connectors/provision/other-key');
  await call('read-found-no-cookie', 'GET', route, undefined, { cookie: false });
  await call('post-to-a-key', 'POST', route, { ...settings, token: PROVISION_TOKEN });
  await call('delete-a-key', 'DELETE', route);
  await call('extra-segment-after-the-key', 'GET', `${route}/extra`);

  await call('the-provisioned-connector', 'GET', `connectors/${id}`);
  await call('list-with-the-provisioned-connector', 'GET', 'connectors');
  await call('decision-on-a-granted-read-tool', 'POST', `connectors/${id}/tools/search_notes`, {
    decision: 'blocked',
  });
  await call(
    'decision-write-on-a-tool-outside-the-grant',
    'POST',
    `connectors/${id}/tools/create_note`,
    {
      decision: 'write',
    },
  );
  await call(
    'decision-read-on-a-tool-outside-the-grant',
    'POST',
    `connectors/${id}/tools/create_note`,
    {
      decision: 'read',
    },
  );
  await call('decision-clear-a-granted-tool', 'POST', `connectors/${id}/tools/search_notes`, {
    decision: null,
  });
  await call('replace-token-of-a-provisioned-connector', 'POST', `connectors/${id}/token`, {
    token: PROVISION_TOKEN,
  });
  await call('remove-the-provisioned-connector', 'POST', `connectors/${id}/remove`, {});
  await call('read-found-after-removal', 'GET', route);
  await call('repeat-after-removal', 'PUT', route, { ...settings, token: PROVISION_TOKEN });
  await call('connectors-after-removal', 'GET', 'connectors');

  // A service that refuses the token, one that lacks a requested read tool, and one that needs no token.
  await call('refused-token', 'PUT', 'connectors/provision/refused', {
    ...settings,
    token: PROVISION_OTHER_TOKEN,
  });
  await call('refused-token-read', 'GET', 'connectors/provision/refused');
  await call('refused-token-repeat-with-the-right-token', 'PUT', 'connectors/provision/refused', {
    ...settings,
    token: PROVISION_TOKEN,
  });
  await call('missing-read-tool', 'PUT', 'connectors/provision/missing', {
    ...settings,
    readTools: ['search_notes', 'not_offered'],
    token: PROVISION_TOKEN,
  });
  await call('missing-read-tool-read', 'GET', 'connectors/provision/missing');
  await call('write-tool-as-a-read-tool', 'PUT', 'connectors/provision/write', {
    ...settings,
    readTools: ['create_note'],
    token: PROVISION_TOKEN,
  });
  await call('token-header-named', 'PUT', 'connectors/provision/headed', {
    ...settings,
    endpoint: `https://${HEADED_HOST}/mcp`,
    readTools: ['search_notes'],
    tokenHeader: 'X-Api-Key',
    token: TOKEN,
  });
  await call('token-header-read', 'GET', 'connectors/provision/headed');
  await call('open-service-refused-without-a-token', 'PUT', 'connectors/provision/open-refused', {
    ...settings,
    auth: 'none',
  });
  await call('open-service', 'PUT', 'connectors/provision/open', {
    title: 'Open notes',
    endpoint: `https://${OPEN_HOST}/mcp`,
    auth: 'none',
    readTools: ['search_notes'],
  });
  await call('open-service-read', 'GET', 'connectors/provision/open');
  await call('list-at-the-end', 'GET', 'connectors');
  await w.record('provision');
});

it('suggests services to add from the registry and the owner’s file, and says when the registry is off', async () => {
  const registry = await startRegistry();
  const w = await world({ registryPort: registry.port });
  const { call } = w;
  await call('catalog-no-cookie', 'GET', 'connectors/catalog', undefined, { cookie: false });
  await call('catalog-nothing-typed', 'GET', 'connectors/catalog');
  await call('catalog-query', 'GET', 'connectors/catalog?query=notes');
  await call('catalog-query-with-spaces', 'GET', 'connectors/catalog?query=%20Notes%20');
  await call('catalog-query-the-registry-decides', 'GET', 'connectors/catalog?query=zzzz');
  await call('catalog-query-repeated', 'GET', 'connectors/catalog?query=a&query=b');
  expect(registry.state.asked.length).toBeGreaterThan(0);
  writeFileSync(
    join(w.harness.stateDir, 'connector-catalog.json'),
    JSON.stringify({
      entries: [
        {
          title: 'Shipped mail',
          endpoint: 'https://mail.example.test/mcp',
          kind: 'mail',
          oauth: {
            clientId: 'shipped-client',
            clientSecret: 'must-never-be-offered',
            scopes: ['mail.read'],
            authorizationParams: { access_type: 'offline', prompt: 'consent' },
          },
        },
        {
          title: 'Team notes',
          endpoint: 'https://notes.example.test/mcp',
          kind: 'notes',
        },
      ],
    }),
  );
  const withFile = await call(
    'catalog-with-the-owners-file',
    'GET',
    'connectors/catalog?query=notes',
  );
  expect(JSON.stringify(withFile.body)).not.toContain('must-never-be-offered');
  const allOfThem = await call('catalog-everything-with-the-file', 'GET', 'connectors/catalog');
  expect(JSON.stringify(allOfThem.body)).not.toContain('must-never-be-offered');
  registry.state.mode = 'refused';
  await call('catalog-registry-refuses', 'GET', 'connectors/catalog?query=calendar');
  registry.state.mode = 'ok';
  await call('catalog-registry-recovers', 'GET', 'connectors/catalog?query=calendar');
  await call('catalog-post', 'POST', 'connectors/catalog', {});
  await call('catalog-put', 'PUT', 'connectors/catalog', {});
  await call('catalog-extra-segment', 'GET', 'connectors/catalog/extra');
  await call('suggestion-creates-nothing', 'GET', 'connectors');
  await w.record('catalog', { 'registry-was-asked': registry.state.asked });
});

it('says the registry is off, with the owner’s own entries, when it is turned off', async () => {
  const w = await world({ registryPort: null });
  const { call } = w;
  await call('catalog-registry-off', 'GET', 'connectors/catalog');
  await call('catalog-registry-off-query', 'GET', 'connectors/catalog?query=notes');
  writeFileSync(
    join(w.harness.stateDir, 'connector-catalog.json'),
    JSON.stringify({
      entries: [
        { title: 'Team notes', endpoint: 'https://notes.example.test/mcp', kind: 'notes' },
        { title: 'Calendar', endpoint: 'https://calendar.example.test/mcp', kind: 'calendar' },
      ],
    }),
  );
  await call('catalog-owner-file-only', 'GET', 'connectors/catalog');
  await call('catalog-owner-file-filtered', 'GET', 'connectors/catalog?query=cal');
  writeFileSync(join(w.harness.stateDir, 'connector-catalog.json'), 'not json');
  await call('catalog-owner-file-unreadable', 'GET', 'connectors/catalog');
  await w.record('catalog-registry-off');
});
