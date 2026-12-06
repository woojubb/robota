import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createStandaloneHost, DomainError } from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import { afterEach, describe, expect, it } from 'vitest';

import { AGENT_TURN, createAgentTurnCapability, fixtureAgentTurn, runAgentTurn } from '../index.js';

const CTX = { projectId: 'p_test', connections: [] };

describe('agent.turn@1 capability', () => {
  const capability = createAgentTurnCapability({ models: ['a', 'b'], defaultModel: 'a' });

  it('resolves the default model and keeps the rest of the request', () => {
    expect(capability.normalize({ input: 'hi', maxOutputTokens: 10 }, CTX)).toEqual({
      input: 'hi',
      maxOutputTokens: 10,
      model: 'a',
    });
    expect(capability.normalize({ input: 'hi', model: 'b' }, CTX)).toMatchObject({ model: 'b' });
  });

  it('refuses unknown fields, empty input and models the operator does not offer', () => {
    for (const raw of [{ input: '' }, { input: 'x', extra: 1 }, { input: 'x', model: 'c' }, null]) {
      expect(() => capability.normalize(raw, CTX)).toThrow(DomainError);
    }
  });

  it('describes its models, limits and an example a console can offer', () => {
    expect(capability.unit).toBe('token');
    expect(capability.describe()).toMatchObject({
      models: ['a', 'b'],
      defaultModel: 'a',
      example: { input: expect.any(String) },
    });
    expect(() => createAgentTurnCapability({ models: ['a'], defaultModel: 'z' })).toThrow();
  });
});

describe('agent.turn@1 on a standalone host', () => {
  let server: Server | undefined;
  afterEach(
    () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())),
  );

  it('runs through the public client with the fixture executor', async () => {
    const host = createStandaloneHost({
      capabilities: [fixtureAgentTurn()],
      operatorTokens: ['operator-token-for-tests'],
    });
    server = await serveFetch((req) => host.fetch(req), { port: 0, bind: '127.0.0.1' });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const operator = new PlatformClient({ baseUrl, token: 'operator-token-for-tests' });
    const project = await operator.createProject('turns');
    const caller = operator.withToken((await operator.issueKey(project.id, 'k')).secret);

    expect((await operator.capabilities()).capabilities).toMatchObject([
      { id: AGENT_TURN, unit: 'token', available: true },
    ]);
    const run = await runAgentTurn(caller, 'run-turn-0001', { input: 'hello' });
    expect(run.status).toBe('succeeded');
    expect(run.result?.output).toBe('echo: hello');
    expect(run.usage?.units).toBe(
      (run.usage?.detail.promptTokens ?? 0) + (run.usage?.detail.completionTokens ?? 0),
    );
  });
});
