/** The stand-in platform says what the real gateway says, refusals above all. */
import { createStandaloneHost } from '@robota-sdk/agent-platform';
import { MAX_BODY_BYTES, PlatformClient } from '@robota-sdk/agent-platform/client';
import { expect, it } from 'vitest';

import {
  AGENT_RUN,
  MAX_MODEL_CALLS,
  MAX_RUN_INSTRUCTIONS_CHARS,
  MAX_RUN_OUTPUT_TOKENS,
} from '../contract/index.js';
import { fixtureAgentRun } from '../index.js';
import { fakePlatform } from '../testing/index.js';

const BASE = 'https://platform.test';
const OPERATOR = 'operator-token-for-tests';
const TOOL = {
  name: 'lookup',
  description: 'Looks something up',
  parameters: { type: 'object', properties: { query: { type: 'string' } } },
};

/** What each of the calls gets, in turn: its status, and its code or what it says of the run. */
async function said(platform: typeof fetch, key: string) {
  const asking = { capability: AGENT_RUN, request: { input: 'Seoul', tools: [TOOL] } };
  const put = (request: object, id = 'run-00000001') => [
    'PUT',
    `/v1/runs/${id}`,
    { ...asking, request },
  ];
  const client = new PlatformClient({ baseUrl: BASE, token: key, fetch: platform });
  const call = async ([method, path, body]: unknown[], token = key) => {
    const answer = await platform(new URL(String(path), BASE), {
      method: String(method),
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const { error, status, ...rest } = (await answer.json()) as {
      error?: { code: string };
      status?: string;
    };
    return [answer.status, error?.code ?? status ?? rest];
  };
  const answers: unknown[] = [
    await call(['GET', '/v1/usage'], ''),
    await call(['GET', '/v1/nothing']),
    await call(['GET', '/v1/runs/run-00000000']),
    await call(['POST', '/v1/runs/run-00000000/cancel']),
    await call(['DELETE', '/v1/runs/run-00000000']),
    await call(['DELETE', '/v1/end-users/u_nobody/runs']),
    await call(put({ input: '' })),
    await call(put({ input: 'x', instructions: 'x'.repeat(MAX_RUN_INSTRUCTIONS_CHARS + 1) })),
    await call(put({ input: 'x', maxModelCalls: MAX_MODEL_CALLS + 1 })),
    await call(put({ input: 'x', maxOutputTokens: MAX_RUN_OUTPUT_TOKENS + 1 })),
  ];
  const run = await client.runToCompletion('run-00000001', { ...asking, endUserId: 'u_ann' });
  const answer = (actionId: string | undefined, output: string, calls = run.action) => [
    'POST',
    '/v1/runs/run-00000001/answer',
    {
      actionId,
      answer: {
        toolResults: (calls?.request as { toolCalls: { id: string }[] }).toolCalls.map(
          ({ id }) => ({
            toolCallId: id,
            output,
          }),
        ),
      },
    },
  ];
  const none = { id: '', request: { toolCalls: [{ id: 'call_x' }] }, expiresAt: '' };
  answers.push(
    run.steps?.map((step) => Object.keys(step as object).sort()),
    Object.keys(run).sort(),
    await call(put({ input: 'Another' })),
    await call(answer('act_other', 'x')),
    await call(answer(run.action?.id, 'x', none)),
    await call(answer(run.action?.id, 'x'.repeat(MAX_BODY_BYTES))),
    await call(['POST', '/v1/runs/run-00000001/cancel']),
    await call(['DELETE', '/v1/end-users/u_ann/runs']),
    await call(['GET', '/v1/runs/run-00000001']),
  );
  return answers;
}

it('answers and refuses like the real one', async () => {
  const host = createStandaloneHost({
    capabilities: [fixtureAgentRun()],
    operatorTokens: [OPERATOR],
  });
  const real = ((input: URL, init: RequestInit) =>
    host.fetch(new Request(input, init))) as typeof fetch;
  const operator = new PlatformClient({ baseUrl: BASE, token: OPERATOR, fetch: real });
  const project = await operator.createProject('service');
  const { secret } = await operator.issueKey(project.id, 'service');

  const stand = fakePlatform();
  stand.state.script = () => [
    { text: 'Let me look that up.', calls: [{ name: 'lookup', arguments: { query: 'Seoul' } }] },
  ];
  expect(await said(stand.fetch, 'key')).toEqual(await said(real, secret));
});
