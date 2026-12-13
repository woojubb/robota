import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { toProviderError, type IAIProvider } from '@robota-sdk/agent-core';
import { createStandaloneHost, DomainError, ExecutionError } from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AGENT_TURN,
  createAgentTurnCapability,
  fixtureAgentTurn,
  RobotaAgentTurn,
  runAgentTurn,
} from '../index.js';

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

describe('agent.turn@1 on a Robota session whose model call fails', () => {
  const VENDOR_TEXT = 'vendor-own-words about this account';
  /** Runs the real session on a provider that only throws, and returns what the executor threw. */
  const failWith = (error: Error): Promise<unknown> => {
    const provider: IAIProvider = {
      name: 'stub',
      version: 'test',
      chat: async () => {
        throw error;
      },
      generateResponse: async () => ({ content: '' }),
      supportsTools: () => true,
      validateConfig: () => true,
    };
    return new RobotaAgentTurn({ createProvider: () => provider })
      .execute({ input: 'hi', model: 'a' }, new AbortController().signal)
      .catch((thrown: unknown) => thrown);
  };
  /** The typed error an adapter's catch block builds from a vendor response with this status. */
  const vendorFailure = (status: number): Error =>
    toProviderError(Object.assign(new Error(VENDOR_TEXT), { status }), 'stub', 'chat');

  it.each([
    [402, 'agent.turn/model-billing'],
    [401, 'agent.turn/model-authentication'],
  ])('names the kind of a failure with status %i and none of its text', async (status, reason) => {
    const thrown = await failWith(vendorFailure(status));
    expect(thrown).toBeInstanceOf(ExecutionError);
    expect(thrown).toMatchObject({
      code: 'failed',
      message: 'The model call failed',
      reason,
      usage: { status: expect.any(String) },
    });
    expect(String(thrown)).not.toContain(VENDOR_TEXT);
  });

  it('names no reason when the failure says nothing of its kind', async () => {
    const thrown = await failWith(new Error(VENDOR_TEXT));
    expect(thrown).toBeInstanceOf(ExecutionError);
    expect(thrown).toMatchObject({
      code: 'failed',
      message: 'The agent run did not complete',
      usage: { status: expect.any(String) },
    });
    expect((thrown as ExecutionError).reason).toBeUndefined();
    expect(String(thrown)).not.toContain(VENDOR_TEXT);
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
