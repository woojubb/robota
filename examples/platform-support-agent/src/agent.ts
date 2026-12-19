/**
 * The support agent, as this site defines it on the platform: its instructions, its two kinds of tools,
 * and how the site answers when the agent calls the ones it serves. The catalog tools are on the shop's
 * MCP server, registered once in the platform project as the `catalog` connection with its token, so a
 * run only names it and the platform calls those tools itself. The order tools are function tools: the run waits for
 * this site to run them; reading ones run at once, and one that changes something waits for the
 * customer to approve it on the page.
 */
import { PlatformError, type IPlatform, type IPlatformRun, type IToolCall } from './platform.js';
import { NEEDS_APPROVAL, ORDER_TOOLS, describeCall, runTool, type IReturnStore } from './shop.js';

export const CAPABILITY = 'agent.run@1';
export const MAX_MESSAGE_CHARS = 2_000;
/** Bounds one run's cost: a few rounds of tool use and a short answer. */
const MAX_MODEL_CALLS = 8;
/** With room for what the model thinks before it answers, which counts against it too. */
const MAX_OUTPUT_TOKENS = 2_000;
export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function instructions(today: Date): string {
  return [
    'You are the customer support agent of Kiln & Co., a small online shop for handmade ceramics.',
    'Help customers with products, stock, orders, shipping, care and returns, using your tools: the catalog__ tools for products and policies, lookup_order and start_return for orders. Never guess a fact a tool can tell you.',
    'Before sharing any order details or starting a return, you need both the order number and the email the order was placed with. Ask for whichever is missing; do not reveal whether an order exists without both.',
    'Before calling start_return, make sure you know which item, how many and why. Calling it shows the customer an approval card; a result with a returnId means they approved it and the return now exists, so confirm it as done. If they decline, accept that and ask if there is anything else.',
    'If a request is outside what the shop does, say so politely.',
    'Answer in the language the customer writes in. Keep answers short and warm: a few sentences, a short list when it helps. Prices are in US dollars.',
    `Today is ${today.toISOString().slice(0, 10)}.`,
  ].join(' ');
}

/** The project connection for the shop's MCP server: its address and token live in the project. */
export const CATALOG_CONNECTION = 'catalog';

export function agentRequest(message: string, today: Date) {
  return {
    input: message,
    instructions: instructions(today),
    tools: ORDER_TOOLS,
    connections: [CATALOG_CONNECTION],
    maxModelCalls: MAX_MODEL_CALLS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  };
}

export type TParsed<T> = { ok: true; value: T } | { ok: false; message: string };

/** A chat message from the page: the run id it chose, the text, and the run it continues. */
export function parseChat(
  body: unknown,
): TParsed<{ id: string; message: string; previousRunId?: string }> {
  if (typeof body !== 'object' || body === null) return refuse('Send a JSON object.');
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !['id', 'message', 'previousRunId'].includes(key)))
    return refuse('The request has fields this site does not accept.');
  const { id, message, previousRunId } = fields;
  if (typeof id !== 'string' || !RUN_ID_PATTERN.test(id)) return refuse('The run id is invalid.');
  if (typeof message !== 'string' || message.trim() === '') return refuse('Write a message first.');
  if (message.length > MAX_MESSAGE_CHARS)
    return refuse(`Messages are at most ${MAX_MESSAGE_CHARS.toLocaleString('en-US')} characters.`);
  if (
    previousRunId !== undefined &&
    (typeof previousRunId !== 'string' || !RUN_ID_PATTERN.test(previousRunId))
  )
    return refuse('The conversation id is invalid.');
  return {
    ok: true,
    value: { id, message, ...(typeof previousRunId === 'string' ? { previousRunId } : {}) },
  };
}

function refuse(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

export interface IToolDeps {
  platform: IPlatform;
  returns: IReturnStore;
  now: () => Date;
  newId: () => string;
}

/**
 * Answer the tool calls a waiting run made. With a call that needs approval and no decision yet, nothing
 * runs and the run is returned as it is, for the page to ask the customer. Otherwise every call runs (a
 * declined one is answered as declined) and the results go back to the platform in one answer.
 */
export async function serveToolCalls(
  run: IPlatformRun,
  deps: IToolDeps,
  decision?: { actionId: string; approve: boolean },
): Promise<IPlatformRun> {
  const action = run.action;
  if (run.status !== 'requires_action' || !action) return run;
  const calls = action.request.toolCalls ?? [];
  const needsApproval = calls.some((call) => NEEDS_APPROVAL.has(call.name));
  if (needsApproval && decision?.actionId !== action.id) return run;
  const today = deps.now();
  const toolResults = [];
  for (const call of calls) {
    if (NEEDS_APPROVAL.has(call.name) && decision?.approve !== true) {
      toolResults.push({
        toolCallId: call.id,
        output: 'The customer declined this on the page. Nothing was changed.',
        isError: true,
      });
      continue;
    }
    const outcome = await runTool(call.name, call.arguments, {
      today,
      returns: deps.returns,
      newId: deps.newId,
      callId: call.id,
    });
    toolResults.push(
      outcome.ok
        ? { toolCallId: call.id, output: outcome.output }
        : { toolCallId: call.id, output: outcome.error, isError: true },
    );
  }
  try {
    return await deps.platform.answerRun(run.id, action.id, { toolResults });
  } catch (error) {
    // Another request (a second tab, a retry) answered first: that answer stands, so read the run again.
    if (error instanceof PlatformError && error.code === 'run_conflict')
      return deps.platform.getRun(run.id, 0);
    throw error;
  }
}

/** What the page receives about a run: the answer, the steps and anything awaiting approval. */
export interface IRunReply {
  id: string;
  status: IPlatformRun['status'];
  createdAt: string;
  finishedAt?: string;
  output?: string;
  tokens?: number;
  steps: unknown[];
  approval?: { actionId: string; expiresAt: string; calls: { id: string; summary: string }[] };
  error?: { code: string; message: string };
}

export function reply(run: IPlatformRun, today: Date): IRunReply {
  const output = run.result?.output;
  const calls: IToolCall[] = run.action?.request.toolCalls ?? [];
  const pending = calls.filter((call) => NEEDS_APPROVAL.has(call.name));
  return {
    id: run.id,
    status: run.status,
    createdAt: run.createdAt,
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(typeof output === 'string' ? { output } : {}),
    ...(run.usage?.status === 'reported' ? { tokens: run.usage.units } : {}),
    steps: run.steps ?? [],
    ...(run.status === 'requires_action' && run.action && pending.length > 0
      ? {
          approval: {
            actionId: run.action.id,
            expiresAt: run.action.expiresAt,
            calls: pending.map((call) => ({
              id: call.id,
              summary: describeCall(call.name, call.arguments, today),
            })),
          },
        }
      : {}),
    ...(run.error ? { error: runError(run.error.code, run.error.reason) } : {}),
  };
}

function runError(code: string, reason?: string): { code: string; message: string } {
  if (code === 'expired')
    return { code, message: 'This waited too long for your approval. Ask again to continue.' };
  if (reason === 'agent.run/model-call-limit')
    return {
      code: 'failed',
      message: 'That took more steps than allowed. Try asking more simply.',
    };
  if (code === 'unavailable')
    return { code, message: 'The assistant is unavailable right now. Try again in a moment.' };
  if (code === 'interrupted')
    return { code, message: 'The assistant was interrupted. Send your message again.' };
  return { code: 'failed', message: 'The assistant could not finish this one. Try again.' };
}
