import { isSpentBudget } from './incident.mjs';

// One end-to-end check of the hosted server, shared by delivery and the canary: readiness, then an agent
// run that must call a tool, wait for this caller to answer it, and finish with what the answer said. That
// is what the services on top of the server do. It resolves to how long the run waited before an executor
// started it.
const RUN_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;
const TOOL = {
  name: 'read_check_word',
  description: 'Returns the word of this check.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'What the word is for.' } },
    required: ['query'],
  },
};

/** A JSON call with a bearer token that throws on any refusal, naming the route and the answer. */
function caller(api, token) {
  return async (method, path, body) => {
    const response = await fetch(api + path, {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const reply = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        `${method} ${path} answered ${response.status} ${reply.error?.message ?? ''}`,
      );
    return reply;
  };
}

/** How much of the room a backup has it takes, read with a key that could not take one. */
export async function checkBackup(api, key) {
  const { bytes, limit } = await caller(api, key)('GET', '/v1/backup/size');
  return bytes / limit;
}

/**
 * The check after a delivery. A run that got as far as a model provider whose budget is spent shows that
 * the code delivered works, so in production, the one environment that spends, it does not fail the
 * delivery: no code could be delivered until the operator ends the cause at the provider.
 */
export async function checkDelivered(environment, api, key) {
  try {
    await checkRun(api, key);
    return 'a run succeeded';
  } catch (error) {
    if (environment !== 'production' || !isSpentBudget(error)) throw error;
    return `::warning title=No run can call a model::The budget at the model provider is spent, so what was delivered could be checked only up to the model call (${error.message}). Nobody gets an answer until the operator ends the cause at the provider.`;
  }
}

export async function checkRun(api, key) {
  // A data object adopts a deploy's code within 30 s, and may answer an error while it does; a new
  // hostname may not resolve at first either.
  let ready = 'no answer';
  for (let attempt = 0; attempt < 12 && ready !== 200; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 5000));
    ready = await fetch(`${api}/readyz`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      .then((response) => response.status)
      .catch((error) => error.message);
  }
  if (ready !== 200) throw new Error(`${api} is not ready (${ready})`);
  const call = caller(api, key);
  const run = `/v1/runs/check-${Date.now().toString(36)}`;
  // Made up here, so an answer that has it can only have come through the tool.
  const word = `word-${Math.random().toString(36).slice(2, 10)}`;
  let state = await call('PUT', run, {
    capability: 'agent.run@1',
    request: {
      input: `Call ${TOOL.name} once, then reply with exactly the word it returned and nothing else.`,
      tools: [TOOL],
      maxModelCalls: 3,
      // What the model thinks before it answers counts against this too.
      maxOutputTokens: 2_000,
    },
  });
  let answered = false;
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (state.status === 'requires_action') {
      const toolResults = state.action.request.toolCalls.map(({ id }) => ({
        toolCallId: id,
        output: word,
      }));
      answered = true;
      state = await call('POST', `${run}/answer`, {
        actionId: state.action.id,
        answer: { toolResults },
      });
    } else if (state.status === 'succeeded') {
      if (!answered) throw new Error('the agent answered without calling its tool');
      if (!String(state.result?.output).includes(word))
        throw new Error('the agent finished without what its tool returned');
      return (Date.parse(state.startedAt) - Date.parse(state.createdAt)) / 1000;
    } else if (['queued', 'running'].includes(state.status)) {
      state = await call('GET', `${run}?wait=20`);
    } else {
      const why = [state.error?.reason, state.error?.message].filter(Boolean).join(', ');
      throw new Error(`the run ended ${state.status}: ${why}`);
    }
  }
  throw new Error(`the run did not finish in ${RUN_TIMEOUT_MS / 1000} s`);
}
