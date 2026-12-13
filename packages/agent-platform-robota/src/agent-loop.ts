import {
  ExecutionError,
  UNKNOWN_USAGE,
  type IExecutionContext,
  type IUsage,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import {
  outputText,
  type IAgentRunAction,
  type IAgentRunAnswer,
  type IAgentRunResult,
  type IAgentRunRunRequest,
  type IAgentTool,
  type IAgentToolCall,
  type TAgentStep,
} from './agent-run.js';
import type { IHostedTools } from './mcp-tools.js';
import { modelFailure } from './model-failure.js';

/** The conversation as the loop keeps it between segments and runs: plain JSON, no provider objects. */
export type TLoopMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ILoopToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

/** A tool call as the model wrote it: arguments are the model's JSON text. */
export interface ILoopToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface IModelReply {
  content: string | null;
  toolCalls: ILoopToolCall[];
  usage?: { promptTokens: number; completionTokens: number };
}

/** One model call: the conversation so far, and the tools offered on this call (none on the last). */
export type TModelCall = (
  messages: TLoopMessage[],
  options: { tools: IAgentTool[]; signal: AbortSignal },
) => Promise<IModelReply>;

/**
 * Saved between segments (and copied into a run that continues this one). `pending` holds results the
 * loop produced itself for calls it could not send to the caller, merged with the caller's answer in the
 * order the model made the calls.
 */
interface IAgentRunState {
  messages: TLoopMessage[];
  modelCalls: number;
  pending?: IPendingResult[];
}

/** A result the loop already has: its own refusal, or an MCP tool it called itself. */
interface IPendingResult {
  toolCallId: string;
  name: string;
  content: string;
}

type TOffer = { kind: 'function' } | { kind: 'mcp'; server: string; approval: boolean };

const STEP_OUTPUT_CHARS = 4_000;
/** Below the platform's bound on a run's saved state, with room for the JSON around the messages. */
export const MAX_CONVERSATION_CHARS = 480 * 1024;

const tooLarge = (state: IAgentRunState): boolean =>
  JSON.stringify(state).length > MAX_CONVERSATION_CHARS;

/**
 * The agent loop, one segment at a time. It calls the model until the model answers without tools, or
 * until it calls a tool its caller must serve (a function tool, or an MCP tool that needs approval):
 * then it saves the conversation and asks the caller. MCP tools that need no approval it calls itself
 * through `hosted`. Each model message, tool call and tool result is reported as a step as soon as it
 * exists.
 */
export async function runAgentSegment(
  request: IAgentRunRunRequest,
  context: IExecutionContext,
  callModel: TModelCall,
  signal: AbortSignal,
  hosted?: IHostedTools,
): Promise<TExecutionOutcome<IAgentRunResult>> {
  const saved = context.state as IAgentRunState | undefined;
  const messages: TLoopMessage[] = [...(saved?.messages ?? [])];
  const offers = new Map<string, TOffer>(
    request.tools.map((tool) => [tool.name, { kind: 'function' }] as const),
  );
  for (const tool of hosted?.tools ?? [])
    offers.set(tool.name, { kind: 'mcp', server: tool.server, approval: tool.requireApproval });
  const offered: IAgentTool[] = [
    ...request.tools,
    ...(hosted?.tools ?? []).map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
  ];

  let usage: IUsage | undefined;
  let modelCalls: number;
  try {
    if (context.answer !== undefined) {
      modelCalls = saved?.modelCalls ?? 0;
      const results = await resultsInCallOrder(
        messages,
        saved?.pending ?? [],
        context.answer as IAgentRunAnswer,
        offers,
        hosted,
        signal,
      );
      messages.push(...results.messages);
      await context.report(results.steps);
    } else {
      // A new run, possibly continuing an earlier conversation: its own bound starts from zero.
      modelCalls = 0;
      messages.push({ role: 'user', content: request.input });
    }

    for (;;) {
      if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
      if (modelCalls >= request.maxModelCalls) {
        throw new ExecutionError('failed', 'The agent used every model call it was allowed', {
          reason: 'agent.run/model-call-limit',
        });
      }
      // The last allowed call is made without tools, so the agent answers with what it has.
      const lastCall = modelCalls === request.maxModelCalls - 1;
      let reply: IModelReply;
      try {
        reply = await callModel(messages, { tools: lastCall ? [] : offered, signal });
      } catch (error) {
        if (error instanceof ExecutionError || signal.aborted) throw error;
        // Named here, at the call, so no other throw in the loop is mistaken for the model's.
        throw new ExecutionError('failed', 'The model call failed', {
          reason: modelFailure('agent.run', error).reason,
        });
      }
      modelCalls += 1;
      usage = add(usage, reply.usage);
      const toolCalls = lastCall ? [] : reply.toolCalls;
      messages.push({
        role: 'assistant',
        content: reply.content,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
      const steps: TAgentStep[] = [];
      if (reply.content) steps.push({ type: 'message', text: reply.content });

      if (toolCalls.length === 0) {
        if (steps.length > 0) await context.report(steps);
        const state: IAgentRunState = { messages, modelCalls: 0 };
        // A conversation too long to save still delivers its answer; it just cannot be continued.
        return {
          result: { output: reply.content ?? '', modelCalls },
          usage: usage ?? UNKNOWN_USAGE,
          ...(tooLarge(state) ? {} : { state }),
        };
      }

      // Calls the caller must serve go to the caller; MCP calls without approval run here; the loop
      // answers the rest itself, as tool errors the model can read and recover from.
      const asked: IAgentToolCall[] = [];
      const pending: IPendingResult[] = [];
      const resultSteps: TAgentStep[] = [];
      const hostedNow: { call: ILoopToolCall; args: Record<string, unknown>; server: string }[] =
        [];
      for (const call of toolCalls) {
        const parsed = parseArguments(call.arguments);
        const offer = offers.get(call.name);
        const server = offer?.kind === 'mcp' ? offer.server : undefined;
        steps.push({
          type: 'tool_call',
          id: call.id,
          name: call.name,
          arguments: parsed ?? {},
          ...(server ? { server } : {}),
        });
        let refusal: string | undefined;
        if (!offer) refusal = `There is no tool named "${call.name}".`;
        else if (parsed === undefined)
          refusal = 'The arguments were not a JSON object; call it again.';
        if (refusal !== undefined || parsed === undefined || !offer) {
          const result = selfAnswer(call, refusal ?? 'Invalid call.');
          pending.push(result);
          resultSteps.push(resultStep(result, true, server));
        } else if (offer.kind === 'mcp' && !offer.approval) {
          hostedNow.push({ call, args: parsed, server: offer.server });
        } else {
          asked.push({
            id: call.id,
            name: call.name,
            arguments: parsed,
            ...(offer.kind === 'mcp' ? { server: offer.server } : {}),
          });
        }
      }
      await context.report([...steps, ...resultSteps]);
      for (const { call, args, server } of hostedNow) {
        const outcome = await callHosted(hosted, call.name, args, signal);
        const result = { toolCallId: call.id, name: call.name, content: outcome.content };
        pending.push(result);
        await context.report([resultStep(result, outcome.isError, server, outcome.text)]);
      }
      if (asked.length > 0) {
        const action: IAgentRunAction = { toolCalls: asked };
        const state: IAgentRunState = { messages, modelCalls, pending };
        if (tooLarge(state)) {
          throw new ExecutionError('failed', 'The conversation grew too long to continue', {
            reason: 'agent.run/conversation-too-large',
          });
        }
        return { action, state, usage: usage ?? UNKNOWN_USAGE };
      }
      for (const call of toolCalls) {
        const result = pending.find((entry) => entry.toolCallId === call.id);
        if (result) messages.push({ role: 'tool', ...result });
      }
    }
  } catch (error) {
    if (error instanceof ExecutionError) {
      throw new ExecutionError(error.code, error.message, {
        ...(error.reason ? { reason: error.reason } : {}),
        usage: usage ?? error.usage ?? UNKNOWN_USAGE,
      });
    }
    if (signal.aborted)
      throw new ExecutionError('cancelled', 'The run was cancelled', {
        usage: usage ?? UNKNOWN_USAGE,
      });
    throw new ExecutionError('failed', 'The agent run failed', { usage: usage ?? UNKNOWN_USAGE });
  }
}

/**
 * The tool messages for the last assistant message's calls, in the order the model made them: results
 * the loop already had, the caller's outputs, and approved MCP calls, which run now.
 */
async function resultsInCallOrder(
  messages: TLoopMessage[],
  pending: IPendingResult[],
  answer: IAgentRunAnswer,
  offers: Map<string, TOffer>,
  hosted: IHostedTools | undefined,
  signal: AbortSignal,
): Promise<{ messages: TLoopMessage[]; steps: TAgentStep[] }> {
  const last = [...messages].reverse().find((message) => message.role === 'assistant');
  const calls = last && last.role === 'assistant' ? (last.toolCalls ?? []) : [];
  const out: TLoopMessage[] = [];
  const steps: TAgentStep[] = [];
  for (const call of calls) {
    const own = pending.find((result) => result.toolCallId === call.id);
    if (own) {
      out.push({ role: 'tool', ...own });
      continue;
    }
    const given = answer.toolResults.find((result) => result.toolCallId === call.id);
    if (!given) continue;
    const offer = offers.get(call.name);
    const server = offer?.kind === 'mcp' ? offer.server : undefined;
    if ('approve' in given) {
      const args = parseArguments(call.arguments) ?? {};
      const outcome = given.approve
        ? await callHosted(hosted, call.name, args, signal)
        : declined(given.reason);
      const result = { toolCallId: call.id, name: call.name, content: outcome.content };
      out.push({ role: 'tool', ...result });
      steps.push(resultStep(result, outcome.isError, server, outcome.text));
      continue;
    }
    const text = outputText(given.output);
    const content = given.isError ? `Error: ${text}` : text;
    out.push({ role: 'tool', toolCallId: call.id, name: call.name, content });
    steps.push(
      resultStep(
        { toolCallId: call.id, name: call.name, content },
        given.isError === true,
        server,
        text,
      ),
    );
  }
  return { messages: out, steps };
}

/** Calls an MCP tool on the executor; an unreachable tool is an error the model reads, not a failure. */
async function callHosted(
  hosted: IHostedTools | undefined,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ content: string; text: string; isError: boolean }> {
  if (!hosted)
    return {
      content: `Error: The tool "${name}" is not available.`,
      text: 'not available',
      isError: true,
    };
  const { text, isError } = await hosted.call(name, args, signal);
  return { content: isError ? `Error: ${text}` : text, text, isError };
}

function declined(reason?: string): { content: string; text: string; isError: boolean } {
  const said = reason?.trim();
  const text = said
    ? `The caller declined this call: ${/[.!?]$/.test(said) ? said : `${said}.`} Nothing was done.`
    : 'The caller declined this call. Nothing was done.';
  return { content: `Error: ${text}`, text, isError: true };
}

function resultStep(
  result: IPendingResult,
  isError: boolean,
  server?: string,
  text?: string,
): TAgentStep {
  const output = text ?? result.content;
  return {
    type: 'tool_result',
    id: result.toolCallId,
    name: result.name,
    output: output.length > STEP_OUTPUT_CHARS ? `${output.slice(0, STEP_OUTPUT_CHARS)}…` : output,
    ...(isError ? { isError: true } : {}),
    ...(server ? { server } : {}),
  };
}

function selfAnswer(call: ILoopToolCall, message: string) {
  return { toolCallId: call.id, name: call.name, content: `Error: ${message}` };
}

function parseArguments(text: string): Record<string, unknown> | undefined {
  if (text.trim() === '') return {};
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Sums token counts over model calls; once any call could not say, the total is `unknown`. */
function add(total: IUsage | undefined, reply: IModelReply['usage']): IUsage {
  if (!reply)
    return total
      ? { ...total, status: 'unknown' }
      : { units: 0, detail: { promptTokens: 0, completionTokens: 0 }, status: 'unknown' };
  const promptTokens = (total?.detail.promptTokens ?? 0) + reply.promptTokens;
  const completionTokens = (total?.detail.completionTokens ?? 0) + reply.completionTokens;
  return {
    units: promptTokens + completionTokens,
    detail: { promptTokens, completionTokens },
    status: total?.status === 'unknown' ? 'unknown' : 'reported',
  };
}
