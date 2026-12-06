import { afterEach, describe, expect, it } from 'vitest';

import { EXECUTOR_DISPATCH_PATH } from '../contracts/internal.js';
import type { IRunDispatcher } from '../application/ports.js';
import { ServerApiError, ServerClient } from '../client/client.js';
import { createExecutorHost } from '../hosts/executor.js';
import { createDataHost, createGatewayHost, type TDataLink } from '../hosts/split.js';
import { sqliteStorage } from './storages.js';
import { TEXT_ECHO, TextEchoExecutor, textEcho } from './toy.js';

const DATA_TOKEN = 'data-token-0123456789';
const EXECUTOR_TOKEN = 'executor-token-0123456789';
const OPERATOR = 'operator-token-0123456789';

/**
 * A split deployment assembled only from the public host builders, as a vendor would: a data host,
 * a stateless gateway and an executor, linked by fetch-compatible functions instead of a network.
 */
describe('split deployment', () => {
  const pending: Promise<unknown>[] = [];
  afterEach(async () => {
    await Promise.all(pending.splice(0));
  });

  function build() {
    const dataHost = createDataHost({ storage: sqliteStorage(), token: DATA_TOKEN });
    const data: TDataLink = (body) =>
      dataHost(
        new Request('http://data.internal/', {
          method: 'POST',
          headers: { authorization: `Bearer ${DATA_TOKEN}` },
          body,
        }),
      );
    const executor = createExecutorHost({
      data,
      internalToken: EXECUTOR_TOKEN,
      executors: [new TextEchoExecutor(10)],
    });
    const dispatcher: IRunDispatcher = {
      dispatch: (ref) =>
        void pending.push(
          executor(
            new Request(`http://executor.internal${EXECUTOR_DISPATCH_PATH}`, {
              method: 'POST',
              headers: { authorization: `Bearer ${EXECUTOR_TOKEN}` },
              body: JSON.stringify(ref),
            }),
          ),
        ),
    };
    const gateway = createGatewayHost({
      data,
      dispatcher,
      capabilities: [{ capability: textEcho, isAvailable: () => true }],
      operatorToken: OPERATOR,
    });
    const viaGateway = ((input: URL | RequestInfo, init?: RequestInit) =>
      gateway.fetch(new Request(input, init))) as typeof fetch;
    return {
      dataHost,
      executor,
      client: new ServerClient({
        baseUrl: 'http://gateway.test',
        token: OPERATOR,
        fetch: viaGateway,
      }),
    };
  }

  it('runs a run end to end across the three hosts', async () => {
    const { client } = build();
    const project = await client.createProject('split');
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const run = await runner.runToCompletion('run-split-001', {
      capability: TEXT_ECHO,
      request: { text: 'over the wire' },
    });
    expect(run).toMatchObject({ status: 'succeeded', result: { text: 'over the wire' } });
    expect((await client.projectUsage(project.id)).units).toBe('over the wire'.length);
  });

  it('keeps domain errors recognizable across the command boundary', async () => {
    const { client } = build();
    const code = await client
      .getProject('p_aaaaaaaaaaaaaaaa')
      .catch((e: unknown) => (e instanceof ServerApiError ? e.code : 'other'));
    expect(code).toBe('not_found');
  });

  it('opens the data host only to its token and only for declared commands', async () => {
    const { dataHost } = build();
    const call = (method: string, token?: string) =>
      dataHost(
        new Request('http://data.internal/', {
          method: 'POST',
          headers: token ? { authorization: `Bearer ${token}` } : {},
          body: JSON.stringify({ target: 'directory', method, args: [] }),
        }),
      );
    expect((await call('listProjects')).status).toBe(401);
    expect((await call('listProjects', 'wrong-token-0123456789')).status).toBe(401);
    expect((await call('listProjects', DATA_TOKEN)).status).toBe(200);
    expect((await call('putProject', DATA_TOKEN)).status).toBe(500);
    expect((await call('constructor', DATA_TOKEN)).status).toBe(500);
    expect(() => createDataHost({ storage: sqliteStorage(), token: '' })).toThrow();
  });

  it('opens the executor only to its internal token', async () => {
    const { executor } = build();
    const denied = await executor(
      new Request(`http://executor.internal${EXECUTOR_DISPATCH_PATH}`, {
        method: 'POST',
        body: '{}',
      }),
    );
    expect(denied.status).toBe(401);
  });
});
