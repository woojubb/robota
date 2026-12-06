import { afterEach, describe, expect, it } from 'vitest';

import { createCommandClients } from '../adapters/rpc/client.js';
import { createCommandHandler } from '../adapters/rpc/server.js';
import { COMMAND_METHODS } from '../adapters/rpc/commands.js';
import { FixtureAgentTurn } from '../adapters/execution/fixture.js';
import { createExecutorEndpoint } from '../adapters/transport/executor-endpoint.js';
import { createGateway } from '../adapters/transport/gateway.js';
import { Authenticator } from '../application/authenticator.js';
import { createAgentTurnCapability } from '../application/capabilities/agent-turn.js';
import { CapabilityRegistry } from '../application/capabilities/registry.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type { IRunDispatcher } from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import { ServerApiError, ServerClient } from '../client/client.js';
import { DomainError } from '../kernel/errors.js';
import { sqliteStorage } from './storages.js';

/**
 * The deployed shape: a data host serving commands, a gateway and an executor that reach it only
 * through those commands, and a dispatcher that crosses to the executor's HTTP endpoint.
 */
describe('split topology', () => {
  const pending: Promise<unknown>[] = [];
  afterEach(async () => {
    await Promise.all(pending.splice(0));
  });

  function build() {
    const storage = sqliteStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage);
    const dataHost = createCommandHandler({ directory, ledger });
    const send = (body: string) =>
      dataHost(new Request('http://data.internal/rpc', { method: 'POST', body }));
    const remote = createCommandClients(send);

    const worker = new RunWorker(remote.ledger, [new FixtureAgentTurn(10)], {
      owner: 'container-1',
      leaseMs: 45_000,
      heartbeatMs: 15_000,
    });
    const executor = createExecutorEndpoint({ worker, internalToken: 'internal-token-0123456' });
    const dispatcher: IRunDispatcher = {
      dispatch: (ref) =>
        void pending.push(
          executor(
            new Request('http://executor.internal/internal/runs/dispatch', {
              method: 'POST',
              headers: { authorization: 'Bearer internal-token-0123456' },
              body: JSON.stringify(ref),
            }),
          ),
        ),
    };
    const gateway = createGateway({
      directory: remote.directory,
      intake: remote.ledger,
      recovery: remote.ledger,
      dispatcher,
      authenticator: new Authenticator(remote.directory, 'operator-token-0123456'),
      capabilities: new CapabilityRegistry([
        createAgentTurnCapability({ models: ['fixture-echo'], defaultModel: 'fixture-echo' }),
      ]),
      available: () => true,
      ready: async () => void (await remote.directory.listProjects()),
    });
    const fetchLike = ((input: URL | RequestInfo, init?: RequestInit) =>
      gateway.fetch(new Request(input, init))) as typeof fetch;
    return {
      gateway,
      remote,
      executor,
      client: new ServerClient({
        baseUrl: 'http://gateway.test',
        token: 'operator-token-0123456',
        fetch: fetchLike,
      }),
    };
  }

  it('runs a run end to end through commands only', async () => {
    const { client } = build();
    const project = await client.createProject('split');
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const run = await runner.runToCompletion('run-split-001', { input: 'over the wire' });
    expect(run.status).toBe('succeeded');
    expect(run.result?.output).toBe('echo: over the wire');
    expect((await client.projectUsage(project.id)).runs).toBe(1);
  });

  it('keeps domain errors recognizable across the command boundary', async () => {
    const { remote, client } = build();
    await expect(remote.directory.getProject('p_missing')).rejects.toBeInstanceOf(DomainError);
    const code = await client
      .getProject('p_aaaaaaaaaaaaaaaa')
      .catch((e: unknown) => (e instanceof ServerApiError ? e.code : 'other'));
    expect(code).toBe('not_found');
  });

  it('serves only the declared commands and requires the internal token', async () => {
    const { executor } = build();
    const denied = await executor(
      new Request('http://executor.internal/internal/runs/dispatch', {
        method: 'POST',
        body: '{}',
      }),
    );
    expect(denied.status).toBe(401);
    expect(COMMAND_METHODS.ledger).not.toContain('putRun');
    const dataHost = createCommandHandler({
      directory: new Directory(sqliteStorage()),
      ledger: new Ledger(sqliteStorage()),
    });
    const reply = await dataHost(
      new Request('http://x', {
        method: 'POST',
        body: JSON.stringify({ target: 'ledger', method: 'constructor', args: [] }),
      }),
    );
    expect(reply.status).toBe(500);
  });
});
