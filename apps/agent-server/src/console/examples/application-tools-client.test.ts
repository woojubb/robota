import { DatabaseSync } from 'node:sqlite';

import { createStandaloneHost } from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { AGENT_RUN, type IAgentToolCall } from '@robota-sdk/agent-platform-robota/contract';
import { fixtureAgentRun } from '@robota-sdk/agent-platform-robota';
import { expect, it, vi } from 'vitest';

import { resume, type IHost } from './application-tools.js';

it('recovers an accepted answer after both POST replies vanish without repeating the write', async () => {
  const now = () => Date.parse('2030-01-01T12:00:00Z');
  const platform = createStandaloneHost({
    capabilities: [fixtureAgentRun()],
    operatorTokens: ['operator-token-for-tests'],
    clock: () => new Date(now()),
  });
  const { id: projectId } = await platform.directory.createProject('library');
  const { secret } = await platform.directory.issueKey(projectId, 'loans');
  const replies: number[] = [];
  const client = new PlatformClient({
    baseUrl: 'https://platform.test',
    token: secret,
    pause: async () => {},
    async fetch(input, init) {
      const request = new Request(input, init);
      const response = await platform.fetch(request);
      if (request.url.endsWith('/answer')) {
        replies.push(response.status);
        throw new Error('Connection lost after delivery');
      }
      return response;
    },
  });
  const endUserId = 'u_reader';
  const runId = 'renew-loan';
  const waiting = await client.runToCompletion(runId, {
    capability: AGENT_RUN,
    endUserId,
    request: {
      input: 'loan-42',
      tools: [
        {
          name: 'renew',
          description: 'Renew a library loan',
          parameters: {
            type: 'object',
            properties: { loan: { type: 'string' } },
            required: ['loan'],
          },
        },
      ],
    },
  });
  if (!waiting.action) throw new Error('Expected a renewal request');
  const scope = { projectId, endUserId, runId, actionId: waiting.action.id };
  const loan = { id: 'loan-42', owner: 'u_reader', version: '1', autoRenew: true };
  const canRenew = (call: IAgentToolCall) =>
    loan.owner === endUserId &&
    loan.autoRenew &&
    call.name === 'renew' &&
    call.server === undefined &&
    call.arguments.loan === loan.id;
  const execute = vi.fn<IHost['execute']>(async (call, _key, expected) => {
    if (!canRenew(call) || loan.version !== expected) return { status: 'failed' };
    loan.version = '2';
    return { status: 'done', value: 'renewed' };
  });
  const app: IHost = {
    now,
    policy: (call) => ({ mode: canRenew(call) ? 'allow' : 'deny', version: loan.version }),
    execute,
    lookup: async () => undefined,
  };
  const db = new DatabaseSync(':memory:');
  try {
    const recovered = await resume(db, client, app, scope);
    expect(recovered.status).toBe('answered');
    expect(await client.waitForRun(runId)).toMatchObject({
      status: 'succeeded',
      result: { output: expect.stringContaining('renewed') },
    });
    expect((await resume(db, client, app, scope)).status).toBe('advanced');
    expect(replies).toEqual([200, 409]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(loan.version).toBe('2');
  } finally {
    db.close();
  }
});
