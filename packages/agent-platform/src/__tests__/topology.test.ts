import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IMailer, IRunDispatcher } from '../application/ports.js';
import { PlatformApiError, PlatformClient } from '../client/client.js';
import { COMMAND_PROTOCOL_VERSION, EXECUTOR_DISPATCH_PATH } from '../contracts/internal.js';
import { createExecutorHost } from '../hosts/executor.js';
import { createDataHost, createGatewayHost } from '../hosts/split.js';
import { createStandaloneHost } from '../hosts/standalone.js';
import {
  CONSOLE_URL,
  SESSION_SECRET,
  TEST_KEYRING,
  capturingMailer,
  deferredWork,
  linkIn,
} from './helpers.js';
import { sqliteStorage } from './storages.js';
import {
  CONFIRMED_ADD,
  CONNECTION_READ,
  ConfirmedAddExecutor,
  ConnectionReadExecutor,
  connectionRead,
  demoConnectionKind,
  TEXT_ECHO,
  TextEchoExecutor,
  confirmedAdd,
  confirmedAddBinding,
  createGate,
  textEcho,
  textEchoBinding,
} from './toy.js';

const GATEWAY_TOKEN = 'gateway-token-0123456789';
const EXECUTOR_DATA_TOKEN = 'executor-data-token-0123456789';
const DISPATCH_TOKEN = 'dispatch-token-0123456789';
const OPERATOR = 'operator-token-0123456789';

/**
 * A split deployment assembled only from the public host builders, as a vendor would: a data host,
 * a stateless gateway and an executor, linked by fetch-compatible functions instead of a network.
 */
describe('split deployment', () => {
  const { defer, settled } = deferredWork();
  afterEach(settled);
  const clock = () => new Date('2026-12-19T10:00:00.000Z');

  function build({
    mailer,
    gate,
  }: { mailer?: IMailer; gate?: ReturnType<typeof createGate> } = {}) {
    const storage = sqliteStorage();
    const posted: { status: number; body: string }[] = [];
    let receiverStatus = 500;
    const data = createDataHost({
      storage,
      connectionKeys: TEST_KEYRING,
      webhookFetch: async (_input, init) => {
        posted.push({ status: receiverStatus, body: String(init?.body) });
        return new Response(null, { status: receiverStatus });
      },
      gatewayTokens: [GATEWAY_TOKEN],
      executorTokens: [EXECUTOR_DATA_TOKEN],
      defer,
      clock,
    });
    const link = (token: string) => (body: string) =>
      data.fetch(
        new Request('http://data.internal/', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body,
        }),
      );
    const executor = createExecutorHost({
      data: link(EXECUTOR_DATA_TOKEN),
      dispatchTokens: [DISPATCH_TOKEN],
      executors: [
        new TextEchoExecutor(gate ? { gate } : {}),
        new ConfirmedAddExecutor(),
        new ConnectionReadExecutor(),
      ],
      defer,
    });
    const dispatcher: IRunDispatcher = {
      dispatch: async (ref) => {
        const response = await executor.fetch(
          new Request(`http://executor.internal${EXECUTOR_DISPATCH_PATH}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${DISPATCH_TOKEN}` },
            body: JSON.stringify(ref),
          }),
        );
        if (response.status !== 202) throw new Error(`dispatch refused: ${response.status}`);
      },
    };
    const gatewayOps: string[] = [];
    /** Everything the data host sent the gateway, to show what a gateway can ever hold. */
    const gatewayReplies: string[] = [];
    const gatewayLink = async (body: string) => {
      gatewayOps.push((JSON.parse(body) as { op: string }).op);
      const response = await link(GATEWAY_TOKEN)(body);
      gatewayReplies.push(await response.clone().text());
      return response;
    };
    const gateway = createGatewayHost({
      data: gatewayLink,
      dispatcher,
      capabilities: [
        { capability: textEcho, isAvailable: () => true },
        { capability: confirmedAdd, isAvailable: () => true },
        { capability: connectionRead, isAvailable: () => true },
      ],
      connectionKinds: [demoConnectionKind],
      operatorTokens: [OPERATOR],
      ...(mailer
        ? { sessionSecret: SESSION_SECRET, accountMail: { mailer, publicUrl: CONSOLE_URL } }
        : {}),
      defer,
      clock,
    });
    const viaGateway = ((input: URL | RequestInfo, init?: RequestInit) =>
      gateway.fetch(new Request(input, init))) as typeof fetch;
    const call = (
      token: string,
      op: string,
      input: Record<string, unknown> = {},
      v = COMMAND_PROTOCOL_VERSION,
    ) =>
      data.fetch(
        new Request('http://data.internal/', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({ v, op, input }),
        }),
      );
    /** What the gateway itself says to an answer, which the client makes the best of. */
    const answered = async (token: string, runId: string, body: object) => {
      const response = await viaGateway(`http://gateway.test/v1/runs/${runId}/answer`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return ((await response.json()) as { error?: { code: string } }).error?.code;
    };
    return {
      call,
      answered,
      ledger: data.ledger,
      storage,
      posted,
      receiverOk: () => (receiverStatus = 200),
      gateway,
      executor,
      gatewayOps,
      gatewayReplies,
      client: new PlatformClient({
        baseUrl: 'http://gateway.test',
        token: OPERATOR,
        fetch: viaGateway,
      }),
    };
  }

  it('hands connection secrets to the executor holding the run, never to the gateway', async () => {
    const { client, gatewayReplies, storage } = build();
    const project = await client.createProject('connected');
    await client.putConnection(project.id, 'svc', {
      kind: 'demo',
      config: { endpoint: 'https://svc.example' },
      secrets: { authorization: 'Bearer s3cret' },
    });
    expect((await client.listConnections(project.id))[0]?.secretNames).toEqual(['authorization']);
    await client.putConnection(project.id, 'svc', {
      kind: 'demo',
      config: { endpoint: 'https://svc2.example' },
    });
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const run = await runner.runToCompletion('run-split-conn', {
      capability: CONNECTION_READ,
      request: { name: 'svc' },
    });
    expect(run.result).toEqual({
      kind: 'demo',
      config: { endpoint: 'https://svc2.example' },
      authorization: true,
    });
    expect(gatewayReplies.length).toBeGreaterThan(0);
    expect(gatewayReplies.join('\n')).not.toContain('s3cret');
    // The sealed value never leaves the data host either, and storage holds no plaintext.
    const stored = await storage.transaction((tx) => tx.getConnection(project.id, 'svc'));
    expect(stored?.sealedSecrets).toMatch(/^k2\./);
    expect(JSON.stringify(stored)).not.toContain('s3cret');
    expect(gatewayReplies.join('\n')).not.toContain(stored!.sealedSecrets!);
  });

  it('keeps webhooks on the data host and retries them from the gateway sweep', async () => {
    const { client, gatewayReplies, posted, receiverOk, gateway, storage } = build();
    const project = await client.createProject('hooked');
    await client.putWebhook(project.id, { url: 'https://receiver.test/' });
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    await runner.runToCompletion('run-split-hook', {
      capability: TEXT_ECHO,
      request: { text: 'hook' },
    });
    await settled();
    // The data host tried at once, without waiting for a sweep, and the receiver refused.
    const stored = await storage.transaction((tx) => tx.getWebhook(project.id));
    expect(stored).toMatchObject({ failures: 1, lastError: 'HTTP 500' });
    expect(posted).toHaveLength(1);
    // The sweep retries once the pause is over.
    await storage.transaction((tx) => tx.putWebhook({ ...stored!, nextAttemptAt: undefined }));
    receiverOk();
    expect((await gateway.sweep()).delivered).toBe(1);
    expect(posted.at(-1)).toMatchObject({ status: 200 });
    expect(JSON.parse(posted.at(-1)!.body).events[0]).toMatchObject({ runId: 'run-split-hook' });
    expect(gatewayReplies.join('\n')).not.toContain(stored!.sealedSecret);
  });

  it('runs a run end to end across the three hosts', async () => {
    const { client } = build();
    const project = await client.createProject('split');
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const run = await runner.runToCompletion('run-split-001', {
      capability: TEXT_ECHO,
      request: { text: 'over the wire' },
    });
    expect(run).toMatchObject({ status: 'succeeded', result: { text: 'over the wire' } });
    expect((await client.projectUsage(project.id)).capabilities[TEXT_ECHO]?.units).toBe(
      'over the wire'.length,
    );
    expect((await client.events()).events.map((e) => e.type)).toEqual([
      'run.admitted',
      'run.started',
      'run.finished',
    ]);
  });

  it('waits for a run with one data-host command instead of polling', async () => {
    const gate = createGate();
    const { client, gatewayOps, ledger } = build({ gate });
    const project = await client.createProject('wait');
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    await runner.putRun('run-split-wait', {
      capability: TEXT_ECHO,
      request: { text: 'x'.repeat(60) },
    });
    await gate.reached;
    // The run goes on only once the command that waits for it has begun to.
    const watch = ledger.watch.bind(ledger);
    vi.spyOn(ledger, 'watch').mockImplementation((...asked) => {
      const answer = watch(...asked);
      gate.open();
      return answer;
    });
    gatewayOps.length = 0;
    const run = await runner.getRun('run-split-wait', 20);
    expect(run.status).toBe('succeeded');
    expect(gatewayOps).toEqual(['directory.resolveKey', 'intake.watch']);
  });

  it('serves accounts across the data host without letting a password hash out', async () => {
    const { call } = build();
    const signedUp = await call(GATEWAY_TOKEN, 'accounts.signUp', {
      email: 'ada@example.com',
      password: 'correct horse battery',
    });
    const account = ((await signedUp.json()) as { result: { id: string } }).result;
    for (const reply of [
      JSON.stringify(account),
      await (await call(GATEWAY_TOKEN, 'accounts.get', { id: account.id })).text(),
      await (await call(GATEWAY_TOKEN, 'accounts.list')).text(),
      await (
        await call(GATEWAY_TOKEN, 'accounts.verify', {
          email: 'ada@example.com',
          password: 'correct horse battery',
        })
      ).text(),
    ]) {
      expect(reply).toContain('ada@example.com');
      expect(reply).not.toMatch(/"password"|"hash"|"salt"/);
    }
    expect((await call(EXECUTOR_DATA_TOKEN, 'accounts.get', { id: account.id })).status).toBe(403);
  });

  it('proves addresses, recovers passwords and deletes through the data host', async () => {
    const { mailer, sent } = capturingMailer();
    const { client, gateway, call, storage } = build({ mailer });
    const same = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
    const ask = (path: string, body: unknown, method = 'POST', cookie = '') =>
      gateway.fetch(
        new Request(`http://gateway.test${path}`, {
          method,
          headers: { ...same, ...(cookie ? { cookie } : {}) },
          body: JSON.stringify(body),
        }),
      );
    const up = await ask('/v1/accounts', { email: 'ada@example.com' });
    expect(up.status).toBe(202);
    await settled();
    expect(sent).toHaveLength(1);
    expect((await client.listAccounts())[0]?.status).toBe('unconfirmed');
    // The private mail ledger is stored but never leaves the data host's rules.
    const stored = await storage.transaction((tx) => tx.listAccounts());
    expect(stored[0]?.mailClaims).toBeDefined();
    expect(await (await call(GATEWAY_TOKEN, 'accounts.list')).text()).not.toMatch(/mailClaims/);
    const confirmed = await ask('/v1/accounts/confirm', {
      token: linkIn(sent[0]).token,
      password: 'correct horse battery',
    });
    expect(confirmed.status).toBe(200);
    const cookie = (confirmed.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(
      (
        await ask('/v1/accounts/confirm', {
          token: linkIn(sent[0]).token,
          password: 'correct horse battery',
        })
      ).status,
    ).toBe(400);
    const project = (await (
      await ask('/v1/projects', { name: 'mine' }, 'POST', cookie)
    ).json()) as { id: string };
    expect((await ask(`/v1/projects/${project.id}`, {}, 'DELETE', cookie)).status).toBe(200);
    expect((await client.listProjects()).length).toBe(0);
    expect(
      (await ask('/v1/account', { password: 'wrong password' }, 'DELETE', cookie)).status,
    ).toBe(403);
    expect(
      (await ask('/v1/account', { password: 'correct horse battery' }, 'DELETE', cookie)).status,
    ).toBe(200);
    expect(await client.listAccounts()).toEqual([]);
    // Only a gateway may use these faces, and arguments are typed before any rule runs.
    for (const op of ['accounts.claimMail', 'accounts.remove', 'directory.removeProject'])
      expect((await call(EXECUTOR_DATA_TOKEN, op, { email: 'x', id: 'x' })).status).toBe(403);
    const typed = await call(GATEWAY_TOKEN, 'accounts.confirm', {
      id: 'a',
      sessionVersion: 'one',
      password: 'x',
    });
    expect(((await typed.json()) as { error: { code: string } }).error.code).toBe(
      'invalid_request',
    );
  });

  it('answers a run and an answer a limit refuses as one process does', async () => {
    const one = createStandaloneHost({
      capabilities: [textEchoBinding(), confirmedAddBinding()],
      operatorTokens: [OPERATOR],
      clock,
    });
    const split = build();
    for (const { fetch, ledger } of [one, { ...split.gateway, ledger: split.ledger }]) {
      const client = new PlatformClient({
        baseUrl: 'http://gateway.test',
        token: OPERATOR,
        fetch: ((input: URL | RequestInfo, init?: RequestInit) =>
          fetch(new Request(input, init))) as typeof globalThis.fetch,
      });
      const { id } = await client.createProject('p', { maxConcurrentRuns: 1, dailyUnitLimit: 1 });
      const { secret } = await client.issueKey(id, 'k');
      const asked = await client.withToken(secret).runToCompletion('run-refused-01', {
        capability: CONFIRMED_ADD,
        request: { add: 1 },
      });
      const send = async (method: string, path: string, body: unknown) => {
        const response = await fetch(
          new Request(`http://gateway.test/v1/runs/${path}`, {
            method,
            headers: { authorization: `Bearer ${secret}` },
            body: JSON.stringify(body),
          }),
        );
        return [response.status, await response.json()];
      };
      const day = [
        429,
        {
          error: {
            code: 'quota_exceeded',
            message: `The daily limit of this project for ${CONFIRMED_ADD} is reached`,
            reason: 'project-units',
            resetsAt: '2026-12-20T00:00:00.000Z',
          },
        },
      ];
      const run = { capability: CONFIRMED_ADD, request: { add: 1 } };
      expect(await send('PUT', 'run-refused-02', run)).toEqual(day);
      const answer = { actionId: asked.action?.id, answer: { ok: true } };
      expect(await send('POST', 'run-refused-01/answer', answer)).toEqual(day);
      // Admitted and not dispatched, so it stays at work.
      await ledger.admit({
        projectId: id,
        runId: 'run-refused-03',
        capability: TEXT_ECHO,
        request: { text: 'x' },
        requestDigest: 'd',
      });
      expect(await send('PUT', 'run-refused-04', run)).toEqual([
        429,
        {
          error: {
            code: 'quota_exceeded',
            message: 'Too many runs are active in this project',
            reason: 'project-runs',
          },
        },
      ]);
    }
  });

  it('carries whom a run is for across the data host', async () => {
    const { client } = build();
    const project = await client.createProject('served');
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const body = { capability: TEXT_ECHO, request: { text: 'hello' }, endUserId: 'u_ann' };
    expect(await runner.runToCompletion('run-split-ann1', body)).toMatchObject({
      status: 'succeeded',
      endUserId: 'u_ann',
    });
    await expect(
      runner.putRun('run-split-ann1', { ...body, endUserId: 'u_ben' }),
    ).rejects.toMatchObject({ code: 'run_conflict' });
  });

  it('fences a run through the split gateway and data host before deleting it', async () => {
    const { client, gatewayOps } = build();
    const project = await client.createProject('retiring');
    const runner = client.withToken((await client.issueKey(project.id, 'key')).secret);
    const body = { capability: TEXT_ECHO, request: { text: 'hello' }, endUserId: 'u_ann' };
    await runner.runToCompletion('run-split-fence1', body);
    expect(await runner.retireRun('run-split-fence1', body)).toEqual({ present: true });
    expect(gatewayOps).toContain('intake.retire');
    expect((await runner.deleteRun('run-split-fence1')).deleted).toBe(1);
    await expect(runner.putRun('run-split-fence1', body)).rejects.toMatchObject({
      code: 'run_conflict',
    });
  });

  it('deletes the runs of an end user, one still working when its segment ends', async () => {
    const { client, ledger } = build();
    const project = await client.createProject('forgetting', { maxConcurrentRuns: 5 });
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const echo = (text: string) => ({
      capability: TEXT_ECHO,
      request: { text },
      endUserId: 'u_ann',
    });
    await runner.runToCompletion('run-split-gone1', echo('done'));
    expect(await runner.deleteRun('run-split-gone1')).toEqual({
      deleted: 1,
      stopping: 0,
      more: false,
    });
    await runner.runToCompletion('run-split-gone2', echo('done'));
    // Held by an executor that says nothing until it settles.
    const ref = { projectId: project.id, runId: 'run-split-gone3' };
    await ledger.admit({
      ...ref,
      capability: TEXT_ECHO,
      request: { text: 'x' },
      requestDigest: 'd',
      endUserId: 'u_ann',
    });
    await ledger.claim(ref, 'w', 45_000);
    expect(await runner.deleteEndUserRuns('u_ann')).toEqual({
      deleted: 1,
      stopping: 1,
      more: false,
    });
    const watching = runner.getRun('run-split-gone3', 20);
    await ledger.settle(ref, 'w', { status: 'succeeded', result: 'late' });
    await expect(watching).rejects.toMatchObject({ code: 'not_found' });
    expect((await client.listRuns(project.id)).runs).toEqual([]);
    expect((await runner.usage()).capabilities[TEXT_ECHO]).toEqual({
      units: 8,
      runs: 3,
    });
  });

  it('keeps domain errors recognizable across the command boundary', async () => {
    const { client } = build();
    const code = await client
      .getProject('p_missing')
      .catch((e: unknown) => (e instanceof PlatformApiError ? e.code : 'other'));
    expect(code).toBe('not_found');
  });

  it('opens each face of the data host only to the tokens granted it', async () => {
    const { call } = build();
    expect((await call('wrong-token-0123456789', 'directory.listProjects')).status).toBe(401);
    expect((await call(GATEWAY_TOKEN, 'directory.listProjects')).status).toBe(200);
    // The executor's token can settle runs but cannot mint keys or list projects.
    expect((await call(EXECUTOR_DATA_TOKEN, 'directory.listProjects')).status).toBe(403);
    expect(
      (await call(EXECUTOR_DATA_TOKEN, 'directory.issueKey', { projectId: 'p', label: 'x' }))
        .status,
    ).toBe(403);
    expect(
      (
        await call(GATEWAY_TOKEN, 'execution.claim', {
          ref: { projectId: 'p', runId: 'run-12345678' },
        })
      ).status,
    ).toBe(403);
  });

  it('refuses commands from another protocol version or that do not exist', async () => {
    const { call } = build();
    const future = await call(
      GATEWAY_TOKEN,
      'directory.listProjects',
      {},
      COMMAND_PROTOCOL_VERSION + 1,
    );
    expect(future.status).toBe(400);
    expect(await future.json()).toMatchObject({ error: { code: 'unsupported_command' } });
    expect((await call(GATEWAY_TOKEN, 'directory.putProject')).status).toBe(400);
    expect((await call(GATEWAY_TOKEN, 'constructor')).status).toBe(400);
    expect(() =>
      createDataHost({
        storage: sqliteStorage(),
        gatewayTokens: [''],
        executorTokens: [EXECUTOR_DATA_TOKEN],
      }),
    ).toThrow();
  });

  it('refuses malformed command inputs before any rule runs', async () => {
    const { call } = build();
    const code = async (response: Response) => [
      response.status,
      ((await response.json()) as { error?: { code: string } }).error?.code,
    ];
    expect(
      await code(
        await call(EXECUTOR_DATA_TOKEN, 'execution.claim', { ref: 'x', owner: 'w', leaseMs: 1 }),
      ),
    ).toEqual([422, 'invalid_request']);
    expect(
      await code(
        await call(GATEWAY_TOKEN, 'intake.admit', { input: { projectId: 'p', runId: 7 } }),
      ),
    ).toEqual([422, 'invalid_request']);
    expect(
      await code(await call(GATEWAY_TOKEN, 'directory.getProject', { id: 'p', extra: true })),
    ).toEqual([422, 'invalid_request']);
    expect(
      await code(
        await call(GATEWAY_TOKEN, 'intake.watch', { projectId: 'p', runId: 'r', waitMs: '5' }),
      ),
    ).toEqual([422, 'invalid_request']);
    expect(
      await code(
        await call(GATEWAY_TOKEN, 'directory.resolveKey', { secret: 'x'.repeat(2_000_000) }),
      ),
    ).toEqual([413, 'payload_too_large']);
    // Values are left to the rules, as in a single process: an unknown or oversized id or secret is not found.
    expect(
      await code(
        await call(GATEWAY_TOKEN, 'intake.watch', {
          projectId: 'p',
          runId: 'r'.repeat(300),
          waitMs: 0,
        }),
      ),
    ).toEqual([200, undefined]);
    expect(
      await code(await call(GATEWAY_TOKEN, 'directory.resolveKey', { secret: 's'.repeat(2_000) })),
    ).toEqual([200, undefined]);
    expect(await code(await call(GATEWAY_TOKEN, 'directory.getProject', { id: 'nope' }))).toEqual([
      422,
      'not_found',
    ]);
  });

  it('runs a run that waits for its caller, resumes on the answer and is continued later', async () => {
    const { client, answered } = build();
    const project = await client.createProject('waiting');
    const key = (await client.issueKey(project.id, 'k')).secret;
    const runner = client.withToken(key);
    const asked = await runner.runToCompletion('run-split-ask1', {
      capability: CONFIRMED_ADD,
      request: { add: 5 },
    });
    expect(asked).toMatchObject({
      status: 'requires_action',
      action: { request: { confirm: 5 } },
      steps: [{ type: 'asked', add: 5 }],
    });
    expect(JSON.stringify(asked)).not.toContain('total');
    const actionId = asked.action?.id ?? '';
    await runner.answerRun('run-split-ask1', { actionId, answer: { ok: true } });
    const done = await runner.waitForRun('run-split-ask1');
    expect(done).toMatchObject({
      status: 'succeeded',
      result: { total: 5 },
      usage: { units: 2 },
      steps: [{ type: 'asked' }, { type: 'answered', ok: true }],
    });
    const again = { actionId, answer: { ok: true } };
    expect(await answered(key, 'run-split-ask1', again)).toBe('run_conflict');
    expect(await runner.answerRun('run-split-ask1', again)).toEqual(done);

    const next = await runner.runToCompletion('run-split-ask2', {
      capability: CONFIRMED_ADD,
      request: { add: 3 },
      previousRunId: 'run-split-ask1',
    });
    expect(next).toMatchObject({ status: 'requires_action', previousRunId: 'run-split-ask1' });
    await expect(
      runner.answerRun('run-split-ask2', {
        actionId: next.action?.id ?? '',
        answer: { ok: 'yes' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await runner.answerRun('run-split-ask2', {
      actionId: next.action?.id ?? '',
      answer: { ok: true },
    });
    expect(await runner.waitForRun('run-split-ask2')).toMatchObject({ result: { total: 8 } });
    expect((await client.projectUsage(project.id)).capabilities[CONFIRMED_ADD]).toEqual({
      units: 4,
      runs: 2,
    });
  });

  it('refuses an answer to a capability that never waits', async () => {
    const { client, answered } = build();
    const project = await client.createProject('noanswers');
    const key = (await client.issueKey(project.id, 'k')).secret;
    const runner = client.withToken(key);
    await runner.runToCompletion('run-split-noask', {
      capability: TEXT_ECHO,
      request: { text: 'x' },
    });
    const answer = { actionId: 'act_x', answer: {} };
    expect(await answered(key, 'run-split-noask', answer)).toBe('run_conflict');
  });

  it('lets an owner answer from the console routes', async () => {
    const { client } = build();
    const project = await client.createProject('console-answer');
    const asked = await client.runInProject(project.id, 'run-split-own1', {
      capability: CONFIRMED_ADD,
      request: { add: 2 },
    });
    await client.answerProjectRun(project.id, 'run-split-own1', {
      actionId: asked.action?.id ?? '',
      answer: { ok: false },
    });
    let run = await client.getProjectRun(project.id, 'run-split-own1', 5);
    while (run.status === 'queued' || run.status === 'running')
      run = await client.getProjectRun(project.id, 'run-split-own1', 5);
    expect(run).toMatchObject({ status: 'succeeded', result: { total: 0 } });
  });

  it('opens the executor only to a dispatcher token', async () => {
    const { executor } = build();
    const denied = await executor.fetch(
      new Request(`http://executor.internal${EXECUTOR_DISPATCH_PATH}`, {
        method: 'POST',
        body: '{}',
      }),
    );
    expect(denied.status).toBe(401);
  });
});

describe('what an executor may report', () => {
  it('refuses a settlement that would reopen a run or report impossible usage', async () => {
    const data = createDataHost({
      storage: sqliteStorage(),
      gatewayTokens: [GATEWAY_TOKEN],
      executorTokens: [EXECUTOR_DATA_TOKEN],
    });
    const call = (token: string, op: string, input: Record<string, unknown>) =>
      data.fetch(
        new Request('http://data.internal/', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({ v: COMMAND_PROTOCOL_VERSION, op, input }),
        }),
      );
    const project = await data.directory.createProject('p');
    const ref = { projectId: project.id, runId: 'run-hostile01' };
    await data.ledger.admit({
      ...ref,
      capability: TEXT_ECHO,
      request: { text: 'x' },
      requestDigest: 'd',
    });
    expect(
      (await call(EXECUTOR_DATA_TOKEN, 'execution.claim', { ref, owner: 'w', leaseMs: 45_000 }))
        .status,
    ).toBe(200);

    for (const settlement of [
      { status: 'queued' },
      { status: 'running' },
      { status: 'succeeded', usage: { units: -1_000_000, detail: {}, status: 'reported' } },
      { status: 'succeeded', usage: { units: 1.5, detail: {}, status: 'reported' } },
      { status: 'failed', error: { code: 'anything', message: 'x' } },
    ]) {
      const response = await call(EXECUTOR_DATA_TOKEN, 'execution.settle', {
        ref,
        owner: 'w',
        settlement,
      });
      expect(response.status, JSON.stringify(settlement)).toBe(422);
    }
    expect(await data.ledger.get(project.id, ref.runId)).toMatchObject({ status: 'running' });
    expect(
      (await call(EXECUTOR_DATA_TOKEN, 'execution.claim', { ref, owner: 'other', leaseMs: 45_000 }))
        .status,
    ).toBe(200);
    expect((await data.ledger.get(project.id, ref.runId))?.lease?.owner).toBe('w');
  });
});
