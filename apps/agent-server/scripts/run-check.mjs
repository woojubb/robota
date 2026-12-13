// One end-to-end check of the hosted server, shared by delivery and the canary: readiness, then a model
// turn that must succeed, submitted with a project key. It resolves to how long the turn waited before an
// executor started it.
const RUN_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;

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
  await call('PUT', run, {
    capability: 'agent.turn@1',
    request: { input: 'Reply with the single word: ok' },
  });
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = await call('GET', `${run}?wait=20`);
    if (state.status === 'succeeded')
      return (Date.parse(state.startedAt) - Date.parse(state.createdAt)) / 1000;
    if (!['queued', 'running'].includes(state.status)) {
      const why = [state.error?.reason, state.error?.message].filter(Boolean).join(', ');
      throw new Error(`the run ended ${state.status}: ${why}`);
    }
  }
  throw new Error(`the run did not finish in ${RUN_TIMEOUT_MS / 1000} s`);
}
