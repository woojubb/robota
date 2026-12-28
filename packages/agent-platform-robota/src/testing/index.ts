/** What the tests of a service run against instead of the platform it is a customer of. */
import {
  DomainError,
  parseSubmitRun,
  readRetireRun,
  stableStringify,
} from '@robota-sdk/agent-platform';
import {
  MAX_BODY_BYTES,
  TERMINAL_RUN_STATUSES,
  type IAnswerRunBody,
  type IRetireRunBody,
  type IRunDeletionView,
  type IRunView,
  type ISubmitRunBody,
  type IUsageView,
  type TErrorCode,
  type TRunErrorCode,
  type TRunStatus,
} from '@robota-sdk/agent-platform/client';

import { runDefaults } from '../agent-run-defaults.js';
import {
  AGENT_RUN,
  MAX_MODEL_CALLS,
  MAX_RUN_INSTRUCTIONS_CHARS,
  MAX_RUN_OUTPUT_TOKENS,
  type IAgentRunAction,
  type IAgentRunAnswer,
  type IAgentRunRequest,
  type IAgentRunResult,
  type IAgentToolCall,
  type IAgentToolOutput,
  type IAgentToolResult,
  type TAgentStep,
} from '../contract/index.js';

/** One step of what a run does, as the script of a test plans it. */
export interface IStage {
  /** What the platform reports for the run once it ends. */
  units?: number;
  /** Written beside the calls of this stage. */
  text?: string;
  calls?: Pick<IAgentToolCall, 'name' | 'arguments' | 'server'>[];
  output?: string;
  /** The answer reached its longest length. */
  cut?: boolean;
  fail?: TRunErrorCode;
  /** The kind of failure, as the run's `error.reason`. */
  reason?: string;
  /** Stay running until `resume`. */
  pause?: boolean;
}
/** A run as the stand-in keeps it: how it was asked, how far it is, and what it was answered. */
export interface IFakeRun {
  id: string;
  status: TRunStatus;
  endUserId?: string;
  request: IAgentRunRequest;
  body: string;
  plan: IStage[];
  action?: { id: string; request: IAgentRunAction };
  output?: string;
  units?: number;
  steps: TAgentStep[];
  cut?: boolean;
  error?: { code: TRunErrorCode; message: string; reason?: string };
  answered: { actionId: string; toolResults: IAgentToolResult[] }[];
}

/**
 * What a run was given for the calls of one of its actions, by a service whose own tools answer with text.
 * Throws when that action was not answered, and for a decision on an MCP call, which is no output.
 */
export function outputsOf(run: IFakeRun | undefined, action = 0): IAgentToolOutput<string>[] {
  const given = run?.answered[action];
  if (!given) throw new Error(`The run has no answer to its action ${action}`);
  return given.toolResults.map((result) => {
    if (!('output' in result) || typeof result.output !== 'string')
      throw new TypeError(`${result.toolCallId} was not given text`);
    return { ...result, output: result.output };
  });
}

const CREATED_AT = '2026-12-19T00:00:00.000Z';
const EXPIRES_AT = '2026-12-19T00:56:00.000Z';

function retryKey(body: ISubmitRunBody): string {
  const request = body.request as IAgentRunRequest;
  return stableStringify({ ...body, request: { ...request, ...runDefaults(request) } });
}

/** A stand-in for the platform's HTTP API: statuses, actions, conflicts, quota and deletion. */
export function fakePlatform(
  options: { dailyUnitLimit?: number; units?: number; maxBodyBytes?: number } = {},
) {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const runs = new Map<string, IFakeRun>();
  const retired = new Map<string, string>();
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

  const reply = (status: number, body: unknown) => Response.json(body, { status });
  const refusal = (status: number, code: TErrorCode, message: string, detail = {}) =>
    reply(status, { error: { code, message, ...detail } });
  /** What stands in front of the platform while a new version takes over. */
  const deploying = () => new Response('deploying', { status: 503 });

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
      run.error = {
        code: stage.fail,
        message: 'The run failed',
        ...(stage.reason ? { reason: stage.reason } : {}),
      };
      return;
    }
    if (stage.calls) {
      if (stage.text) run.steps.push({ type: 'message', text: stage.text });
      actions += 1;
      const toolCalls = stage.calls.map((call, index) => ({
        id: `call_${actions}_${index}`,
        ...call,
      }));
      for (const call of toolCalls) run.steps.push({ type: 'tool_call', ...call });
      run.status = 'requires_action';
      run.action = { id: `act_${actions}`, request: { toolCalls } };
      return;
    }
    run.status = 'succeeded';
    if (stage.output) run.steps.push({ type: 'message', text: stage.output });
    run.output = run.steps
      .flatMap((step) => (step.type === 'message' ? [step.text] : []))
      .join('\n\n');
    if (stage.cut) run.cut = true;
  }

  const isOver = (run: IFakeRun) => TERMINAL_RUN_STATUSES.includes(run.status);

  const view = (run: IFakeRun): IRunView<IAgentRunResult> => ({
    id: run.id,
    projectId: 'project-1',
    capability: AGENT_RUN,
    status: run.status,
    createdAt: CREATED_AT,
    startedAt: CREATED_AT,
    ...(run.endUserId === undefined ? {} : { endUserId: run.endUserId }),
    ...(run.status === 'succeeded'
      ? { result: { output: run.output ?? '', modelCalls: 1, ...(run.cut ? { cut: true } : {}) } }
      : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.steps.length > 0 ? { steps: run.steps } : {}),
    ...(run.status === 'running'
      ? {}
      : { usage: { units: run.units ?? 100, detail: {}, status: 'reported' as const } }),
    ...(run.action ? { action: { ...run.action, expiresAt: EXPIRES_AT } } : {}),
  });

  /** Whether it had to be asked: one that works has stopped only the next time somebody looks. */
  function stop(run: IFakeRun): boolean {
    const works = run.status === 'running';
    if (!isOver(run)) run.status = 'cancelled';
    delete run.action;
    return works;
  }

  function remove(chosen: IFakeRun[]): IRunDeletionView {
    const stopping = chosen.filter(stop);
    for (const run of chosen) if (!stopping.includes(run)) runs.delete(run.id);
    return { deleted: chosen.length - stopping.length, stopping: stopping.length, more: false };
  }

  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    state.requests += 1;
    if (state.down) throw new TypeError('network down');
    if (state.fail5xx > 0) {
      state.fail5xx -= 1;
      return deploying();
    }
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (!/^Bearer \S+$/u.test(new Headers(init?.headers).get('authorization') ?? ''))
      return refusal(401, 'unauthenticated', 'no key');
    if (url.pathname === '/v1/usage') {
      state.usageCalls += 1;
      return reply(200, {
        projectId: 'project-1',
        day: '2026-12-19',
        dailyUnitLimit: state.dailyUnitLimit,
        capabilities: { [AGENT_RUN]: { units: state.units, runs: runs.size } },
      } satisfies IUsageView);
    }
    const [, endUser] = /^\/v1\/end-users\/([^/]+)\/runs$/u.exec(url.pathname) ?? [];
    if (endUser !== undefined && method === 'DELETE') {
      const theirs = decodeURIComponent(endUser);
      return reply(200, remove([...runs.values()].filter((run) => run.endUserId === theirs)));
    }
    const match = /^\/v1\/runs\/([^/]+)(?:\/(answer|cancel|retire))?$/u.exec(url.pathname);
    if (!match) return refusal(404, 'not_found', 'Unknown route');
    const id = decodeURIComponent(match[1] ?? '');
    const bytes = new TextEncoder().encode(String(init?.body ?? '')).byteLength;
    if (bytes > maxBodyBytes && !(method === 'POST' && match[2] === 'retire')) {
      state.tooLarge += 1;
      return refusal(413, 'payload_too_large', 'Request body too large');
    }
    if (method === 'PUT' && !match[2]) {
      state.putCalls += 1;
      let body: ISubmitRunBody;
      try {
        body = parseSubmitRun(JSON.parse(String(init?.body)));
      } catch {
        return refusal(400, 'invalid_request', 'Invalid submission');
      }
      if (retired.has(id)) return refusal(409, 'run_conflict', 'id retired');
      const existing = runs.get(id);
      if (existing) {
        if (
          !body.request ||
          retryKey(JSON.parse(existing.body) as ISubmitRunBody) !== retryKey(body)
        )
          return refusal(409, 'run_conflict', 'id used');
        return reply(200, view(existing));
      }
      if (state.refuseQuota > 0) {
        state.refuseQuota -= 1;
        return refusal(429, 'quota_exceeded', 'too many runs', state.quota);
      }
      if (body.capability !== AGENT_RUN) return refusal(400, 'invalid_request', 'capability');
      const request = body.request as IAgentRunRequest;
      if (!request) return refusal(400, 'invalid_request', 'request: required');
      const { instructions = '', maxModelCalls = 1, maxOutputTokens = 1 } = request;
      if (typeof request.input !== 'string' || request.input === '')
        return refusal(400, 'invalid_request', 'input: required');
      if (instructions.length > MAX_RUN_INSTRUCTIONS_CHARS)
        return refusal(400, 'invalid_request', 'instructions: too long');
      if (maxModelCalls > MAX_MODEL_CALLS || maxOutputTokens > MAX_RUN_OUTPUT_TOKENS)
        return refusal(400, 'invalid_request', 'bounds');
      const run: IFakeRun = {
        id,
        status: 'queued',
        ...(body.endUserId === undefined ? {} : { endUserId: body.endUserId }),
        request,
        body: String(init?.body),
        plan: state.script({ input: request.input, id }),
        steps: [],
        answered: [],
      };
      runs.set(id, run);
      advance(run);
      return reply(202, view(run));
    }
    if (method === 'POST' && match[2] === 'retire') {
      let proof: IRetireRunBody;
      try {
        proof = await readRetireRun(new Request(url, init), maxBodyBytes);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        if (error.code === 'payload_too_large') state.tooLarge += 1;
        return refusal(error.code === 'payload_too_large' ? 413 : 400, error.code, error.message);
      }
      const identity = stableStringify(proof);
      if (retired.has(id) && retired.get(id) !== identity)
        return refusal(409, 'run_conflict', 'id retired by another request');
      const existing = runs.get(id);
      if (
        existing &&
        ('submission' in proof
          ? stableStringify({ submission: JSON.parse(existing.body) }) !== identity
          : proof.legacy.capability !== AGENT_RUN || existing.endUserId !== proof.legacy.endUserId)
      )
        return refusal(409, 'run_conflict', 'id used');
      retired.set(id, identity);
      return reply(200, { present: existing !== undefined });
    }
    const run = runs.get(id);
    if (method === 'DELETE' && !match[2]) return reply(200, remove(run ? [run] : []));
    if (!run) return refusal(404, 'not_found', 'no such run');
    if (method === 'POST' && match[2] === 'cancel') {
      const asked = stop(run);
      return reply(200, { ...view(run), ...(asked ? { status: 'running' } : {}) });
    }
    const expire = () => {
      if (state.expired.has(id) && run.status === 'requires_action') {
        run.status = 'failed';
        run.error = { code: 'expired', message: 'The answer did not come in time' };
        delete run.action;
      }
    };
    if (method === 'GET' && !match[2]) {
      state.waits.push(url.search);
      expire();
      return reply(200, view(run));
    }
    if (method === 'POST' && match[2] === 'answer') {
      state.answerBytes.push(bytes);
      if (state.failAnswers > 0) {
        state.failAnswers -= 1;
        return deploying();
      }
      if (state.refuseAnswerQuotaTimes > 0) {
        state.refuseAnswerQuotaTimes -= 1;
        return refusal(429, 'quota_exceeded', 'too many runs', state.quota);
      }
      if (state.refuseAnswerQuota)
        return refusal(429, 'quota_exceeded', 'too many runs', state.quota);
      state.onAnswer?.(id);
      expire();
      const { actionId, answer } = JSON.parse(String(init?.body)) as IAnswerRunBody;
      if (run.status !== 'requires_action' || run.action?.id !== actionId)
        return refusal(409, 'run_conflict', 'not waiting for that');
      const toolResults = (answer as IAgentRunAnswer).toolResults;
      const { toolCalls } = run.action.request;
      const asked = toolCalls.map((call) => call.id).sort();
      const given = toolResults.map((result) => result.toolCallId).sort();
      if (asked.join() !== given.join())
        return refusal(400, 'invalid_request', 'answer each asked tool call exactly once');
      run.answered.push({ actionId, toolResults });
      for (const result of toolResults) {
        const { toolCallId: id } = result;
        const call = toolCalls.find((entry) => entry.id === id);
        const name = call?.name ?? '';
        const approved = 'approve' in result ? result.approve : undefined;
        run.steps.push({
          type: 'tool_result', id, name,
          output: approved === undefined ? ('output' in result ? String(result.output) : '') :
            approved ? 'External service replied.' : 'Declined.',
          ...((('isError' in result && result.isError) || approved === false) ? { isError: true } : {}),
          ...(call?.server ? { server: call.server } : {}),
        });
      }
      advance(run);
      return reply(200, view(run));
    }
    return refusal(404, 'not_found', 'Unknown route');
  }) as typeof fetch;

  return {
    fetch: fetchImpl,
    runs,
    state,
    /** Lets a paused run go on to its next stage. */
    resume: (id: string) => {
      const run = runs.get(id);
      if (run) advance(run);
    },
  };
}
