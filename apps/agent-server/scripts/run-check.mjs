import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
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

/** The capability's public reasons only; arbitrary executor detail must never reach an incident. */
const RUN_REASONS = new Set([
  'agent.run/connection-missing',
  'agent.run/connection-needs-consent',
  'agent.run/connection-signed-out',
  'agent.run/connection-unavailable',
  'agent.run/conversation-too-large',
  'agent.run/mcp-refused',
  'agent.run/mcp-unavailable',
  'agent.run/mcp-unsupported',
  'agent.run/model-aborted',
  'agent.run/model-authentication',
  'agent.run/model-billing',
  'agent.run/model-call-limit',
  'agent.run/model-error',
  'agent.run/model-invalid-request',
  'agent.run/model-network',
  'agent.run/model-overloaded',
  'agent.run/model-rate-limit',
  'agent.run/model-server-error',
  'agent.run/model-service-unavailable',
  'agent.run/model-unavailable',
  'agent.run/output-limit',
  'agent.run/unit-limit',
  'agent.run/web-unsupported',
]);

/** Only numbers and fixed status words from a run or its project may enter an incident notice. */
function counted(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function statusOf(value) {
  return ['queued', 'running', 'requires_action', 'succeeded', 'failed', 'cancelled'].includes(
    value,
  )
    ? value
    : 'unavailable';
}

function runUsage(state) {
  const units = counted(state.usage?.units);
  const status = ['reported', 'unknown'].includes(state.usage?.status)
    ? state.usage.status
    : 'unavailable';
  return `run usage ${units ?? 'unavailable'} (${status})`;
}

function reasonOf(state) {
  const reason = state.error?.reason;
  return RUN_REASONS.has(reason) ? reason : 'unknown';
}

async function projectUsage(call) {
  try {
    const usage = await call('GET', '/v1/usage');
    const limit = counted(usage.dailyUnitLimit);
    const used = counted(usage.capabilities?.['agent.run@1']?.units);
    if (limit !== undefined && used !== undefined) return `; project units ${used}/${limit}`;
  } catch {
    // The original run failure is still the incident when this extra read is unavailable.
  }
  return '; project usage unavailable';
}

/** JSON over the project key. Delivery also checks two expected refusals on the wire. */
function request(api, token, method, path, body, redirect = 'follow') {
  return fetch(api + path, {
    method,
    redirect,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

/** A one-character ID fails after proof parsing and before the ledger can store a retirement. */
async function checkRetirement(api, key) {
  // A 128 KiB submission plus the 15 bytes of the compact submission envelope.
  for (const [bytes, status, code] of [
    [131_087, 400, 'invalid_request'],
    [131_088, 413, 'payload_too_large'],
  ]) {
    const requestBody = { input: '\u20ac'.repeat(32_768), instructions: '\u20ac'.repeat(10_000) };
    const proof = { submission: { capability: 'agent.run@1', request: requestBody } };
    requestBody.instructions += 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(proof)));
    const response = await request(api, key, 'POST', '/v1/runs/x/retire', proof, 'error').catch(
      () => null,
    );
    if (!response) throw new Error(`Retirement check failed at ${bytes} bytes (no HTTP response)`);
    const reply = await response.json().catch(() => null);
    if (
      response.status !== status ||
      reply?.error?.code !== code ||
      (status === 400 &&
        (typeof reply.error.message !== 'string' || !reply.error.message.startsWith('runId: ')))
    )
      throw new Error(`Retirement check failed at ${bytes} bytes (HTTP ${response.status})`);
  }
  console.log(
    'Retirement verified: 131087 bytes reached HTTP 400 runId, 131088 bytes returned HTTP 413 payload_too_large',
  );
}

/** A JSON call with a bearer token that throws on any refusal, naming the route and the answer. */
function caller(api, token) {
  return async (method, path, body) => {
    const response = await request(api, token, method, path, body);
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
 * The check after a delivery. On an unchanged executor, a production run that reached a model provider
 * with a spent budget leaves a warning. A changed executor must answer the run to prove its delivery.
 */
export async function checkDelivered(environment, api, key, { requireRun = false } = {}) {
  let result = 'a run succeeded';
  try {
    await checkRun(api, key);
  } catch (error) {
    if (requireRun || environment !== 'production' || !isSpentBudget(error)) throw error;
    result = `::warning title=No run can call a model::The budget at the model provider is spent, so what was delivered could be checked only up to the model call (${error.message}). Nobody gets an answer until the operator ends the cause at the provider.`;
  }
  await checkRetirement(api, key);
  await checkSupply(api, key);
  return result;
}

/** Read only the dedicated delivery project's quote. No user session, account data or new work. */
async function checkSupply(api, key) {
  // The hourly canary checks out only the scripts. Read the release's catalog at delivery time.
  const expected = JSON.parse(
    readFileSync(new URL('../src/supply-rates.json', import.meta.url), 'utf8'),
  );
  const prices = await fetch(api + '/v1/pricing', {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: 'error',
  });
  const catalog = await prices.json().catch(() => null);
  if (
    !prices.ok ||
    !catalog?.id ||
    catalog.currency !== 'USD' ||
    !isDeepStrictEqual(catalog, expected) ||
    catalog.liveBilling !== false ||
    catalog.chargeEffectiveFrom !== null ||
    catalog.automaticEnrollment !== false ||
    catalog.defaultPaidSpendCapUsdCents !== 0 ||
    catalog.automaticRecharge !== false ||
    catalog.automaticOverage !== false
  )
    throw new Error('Expected a quote-only schedule');
  const reply = await request(api, key, 'GET', '/v1/usage/quote', undefined, 'error');
  const quote = await reply.json().catch(() => null);
  if (
    !reply.ok ||
    quote?.version !== catalog.id ||
    !Array.isArray(quote?.lines) ||
    typeof quote.grossPicoUsd !== 'string' ||
    !/^\d+$/u.test(quote.grossPicoUsd) ||
    !Number.isSafeInteger(quote.unverified) ||
    'budget' in quote
  )
    throw new Error('Expected a project-only quote');
  console.log('Supply verified on the delivery project, collection disabled');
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
  const runId = run.slice('/v1/runs/'.length);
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
      const reason = reasonOf(state);
      const project = reason === 'agent.run/unit-limit' ? await projectUsage(call) : '';
      throw new Error(
        `the run ended ${statusOf(state.status)}: ${reason}; id ${runId}; ${runUsage(state)}${project}`,
      );
    }
  }
  throw new Error(
    `the run ${runId} did not finish in ${RUN_TIMEOUT_MS / 1000} s; status ${statusOf(state.status)}; ${runUsage(state)}`,
  );
}
