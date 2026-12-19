/** What a service's tests run against instead of the hosted platform. */

/** One step of what a run does, as the script of a test plans it. */
export interface IStage {
  /** What the platform reports for the run once it ends. */
  units?: number;
  /** Written beside the calls of this stage. */
  text?: string;
  calls?: { name: string; arguments: Record<string, unknown> }[];
  output?: string;
  /** The answer reached its longest length. */
  cut?: boolean;
  fail?: string;
  /** The kind of failure, as the run's `error.reason`. */
  reason?: string;
  /** Stay running until `resume`. */
  pause?: boolean;
}
interface IFakeRun {
  id: string;
  status: string;
  discard?: boolean;
  request: Record<string, unknown>;
  body: string;
  plan: IStage[];
  action?: {
    id: string;
    request: { toolCalls: { id: string; name: string; arguments: Record<string, unknown> }[] };
  };
  output?: string;
  units?: number;
  steps: unknown[];
  cut?: boolean;
  error?: { code: string; reason?: string };
  answered: {
    actionId: string;
    toolResults: { toolCallId: string; output?: string; isError?: boolean }[];
  }[];
}

/** A stand-in for the platform's HTTP API: statuses, actions, conflicts and quota. */
export function fakePlatform(options: { dailyUnitLimit?: number; units?: number } = {}) {
  const runs = new Map<string, IFakeRun>();
  const state = {
    refuseQuota: 0,
    /** Which limit those refusals name, and when it starts over. */
    quota: {} as { reason?: string; resetsAt?: string },
    down: false,
    fail5xx: 0,
    tooLarge: 0,
    answerBytes: [] as number[],
    failAnswers: 0,
    refuseAnswerQuota: false,
    refuseAnswerQuotaTimes: 0,
    onAnswer: undefined as undefined | ((id: string) => void),
    requests: 0,
    waits: [] as string[],
    dailyUnitLimit: options.dailyUnitLimit ?? 1_000_000,
    units: options.units ?? 0,
    script: ((): IStage[] => [{ output: 'Hello.' }]) as (run: {
      input: string;
      id: string;
    }) => IStage[],
    putCalls: 0,
    usageCalls: 0,
    expired: new Set<string>(),
  };
  let actions = 0;

  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const refusal = (status: number, code: string, message: string, detail = {}) =>
    reply(status, { error: { code, message, ...detail } });

  function advance(run: IFakeRun): void {
    const stage = run.plan.shift();
    delete run.action;
    if (!stage) {
      run.status = 'succeeded';
      run.output = run.output ?? '';
      return;
    }
    if (stage.pause) {
      run.status = 'running';
      return;
    }
    if (stage.units !== undefined) run.units = stage.units;
    if (stage.fail) {
      run.status = 'failed';
      run.error = { code: stage.fail, ...(stage.reason ? { reason: stage.reason } : {}) };
      return;
    }
    if (stage.calls) {
      if (stage.text) run.steps.push({ type: 'message', text: stage.text });
      for (const call of stage.calls)
        run.steps.push({ type: 'tool_call', name: call.name, arguments: call.arguments });
      actions += 1;
      run.status = 'requires_action';
      run.action = {
        id: `act_${actions}`,
        request: {
          toolCalls: stage.calls.map((call, index) => ({
            id: `call_${actions}_${index}`,
            name: call.name,
            arguments: call.arguments,
          })),
        },
      };
      return;
    }
    run.status = 'succeeded';
    if (stage.output) run.steps.push({ type: 'message', text: stage.output });
    run.output = run.steps
      .filter((step) => (step as { type: string }).type === 'message')
      .map((step) => (step as { text: string }).text)
      .join('\n\n');
    if (stage.cut) run.cut = true;
  }

  const view = (run: IFakeRun) => ({
    id: run.id,
    status: run.status,
    ...(run.status === 'succeeded'
      ? { result: { output: run.output, ...(run.cut ? { cut: true } : {}) } }
      : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.steps.length > 0 ? { steps: run.steps } : {}),
    ...(['succeeded', 'failed', 'cancelled'].includes(run.status)
      ? { usage: { units: run.units ?? 100, detail: {}, status: 'measured' } }
      : {}),
    ...(run.action ? { action: run.action } : {}),
  });

  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    state.requests += 1;
    if (state.down) throw new TypeError('network down');
    if (state.fail5xx > 0) {
      state.fail5xx -= 1;
      return refusal(503, 'unavailable', 'deploying');
    }
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (!/^Bearer \S+$/u.test(new Headers(init?.headers).get('authorization') ?? ''))
      return refusal(401, 'unauthorized', 'no key');
    if (url.pathname === '/v1/usage') {
      state.usageCalls += 1;
      return reply(200, {
        day: '2026-12-19',
        dailyUnitLimit: state.dailyUnitLimit,
        capabilities: { 'agent.run@1': { units: state.units, runs: runs.size } },
      });
    }
    const match = /^\/v1\/runs\/([^/]+)(\/answer)?$/u.exec(url.pathname);
    if (!match) return refusal(404, 'not_found', 'no such path');
    const id = decodeURIComponent(match[1] ?? '');
    if (method === 'DELETE' && !match[2]) {
      const run = runs.get(id);
      if (!run) return reply(200, { deleted: 0, stopping: 0, more: false });
      if (run.status === 'running') {
        run.discard = true;
        return reply(200, { deleted: 0, stopping: 1, more: false });
      }
      runs.delete(id);
      return reply(200, { deleted: 1, stopping: 0, more: false });
    }
    if (method === 'PUT' && !match[2]) {
      state.putCalls += 1;
      const body = JSON.parse(String(init?.body)) as {
        capability: string;
        request: Record<string, unknown>;
      };
      const existing = runs.get(id);
      if (existing) {
        if (existing.body !== String(init?.body)) return refusal(409, 'run_conflict', 'id used');
        return reply(200, view(existing));
      }
      if (state.refuseQuota > 0) {
        state.refuseQuota -= 1;
        return refusal(429, 'quota_exceeded', 'too many runs', state.quota);
      }
      if (body.capability !== 'agent.run@1') return refusal(400, 'invalid_request', 'capability');
      const request = body.request;
      const instructions = request.instructions;
      if (typeof request.input !== 'string' || request.input === '')
        return refusal(400, 'invalid_request', 'input: required');
      if (typeof instructions === 'string' && instructions.length > 16_384)
        return refusal(400, 'invalid_request', 'instructions: too long');
      if (Number(request.maxModelCalls) > 24 || Number(request.maxOutputTokens) > 4_096)
        return refusal(400, 'invalid_request', 'bounds');
      const run: IFakeRun = {
        id,
        status: 'queued',
        request,
        body: String(init?.body),
        plan: state.script({ input: String(request.input), id }),
        steps: [],
        answered: [],
      };
      runs.set(id, run);
      advance(run);
      return reply(200, view(run));
    }
    const run = runs.get(id);
    if (!run) return refusal(404, 'not_found', 'no such run');
    const expire = () => {
      if (state.expired.has(id) && run.status === 'requires_action') {
        run.status = 'failed';
        run.error = { code: 'expired' };
        delete run.action;
      }
    };
    if (method === 'GET') {
      state.waits.push(url.search);
      expire();
      return reply(200, view(run));
    }
    if (method === 'POST' && match[2]) {
      // The platform takes a body of this size and no more.
      if (new TextEncoder().encode(String(init?.body)).length > 128 * 1024) {
        state.tooLarge += 1;
        return refusal(413, 'payload_too_large', 'Request body too large');
      }
      state.answerBytes.push(new TextEncoder().encode(String(init?.body)).length);
      if (state.failAnswers > 0) {
        state.failAnswers -= 1;
        return refusal(503, 'unavailable', 'deploying');
      }
      if (state.refuseAnswerQuotaTimes > 0) {
        state.refuseAnswerQuotaTimes -= 1;
        return refusal(429, 'quota_exceeded', 'too many runs', state.quota);
      }
      if (state.refuseAnswerQuota)
        return refusal(429, 'quota_exceeded', 'too many runs', state.quota);
      state.onAnswer?.(id);
      expire();
      const body = JSON.parse(String(init?.body)) as {
        actionId: string;
        answer: { toolResults: { toolCallId: string; output?: string; isError?: boolean }[] };
      };
      if (run.status !== 'requires_action' || run.action?.id !== body.actionId)
        return refusal(409, 'run_conflict', 'not waiting for that');
      const asked = run.action.request.toolCalls.map((call) => call.id).sort();
      const given = body.answer.toolResults.map((result) => result.toolCallId).sort();
      if (asked.join() !== given.join())
        return refusal(400, 'invalid_request', 'answer each asked tool call exactly once');
      run.answered.push({ actionId: body.actionId, toolResults: body.answer.toolResults });
      advance(run);
      return reply(200, view(run));
    }
    return refusal(405, 'method_not_allowed', 'no');
  }) as typeof fetch;

  return {
    fetch: fetchImpl,
    runs,
    state,
    /** Lets a paused run go on to its next stage. */
    resume: (id: string) => {
      const run = runs.get(id);
      if (run) {
        advance(run);
        if (run.discard && run.status !== 'running') runs.delete(id);
      }
    },
  };
}
