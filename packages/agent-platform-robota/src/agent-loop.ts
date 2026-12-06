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
  type IAgentToolCall,
  type TAgentStep,
} from './agent-run.js';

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

/** One model call: the conversation so far, with or without the tools offered. */
export type TModelCall = (
  messages: TLoopMessage[],
  options: { tools: boolean; signal: AbortSignal },
) => Promise<IModelReply>;

/**
 * Saved between segments (and copied into a run that continues this one). `pending` holds results the
 * loop produced itself for calls it could not send to the caller, merged with the caller's answer in the
 * order the model made the calls.
 */
interface IAgentRunState {
  messages: TLoopMessage[];
  modelCalls: number;
  pending?: { toolCallId: string; name: string; content: string }[];
}

const STEP_OUTPUT_CHARS = 4_000;
/** Below the platform's bound on a run's saved state, with room for the JSON around the messages. */
export const MAX_CONVERSATION_CHARS = 480 * 1024;

const tooLarge = (state: IAgentRunState): boolean =>
  JSON.stringify(state).length > MAX_CONVERSATION_CHARS;

/**
 * The agent loop, one segment at a time. It calls the model until the model answers without tools, or
 * until it calls one of the caller's tools: then it saves the conversation and asks the caller for the
 * results. Each model message, tool call and tool result is reported as a step as soon as it exists.
 */
export async function runAgentSegment(
  request: IAgentRunRunRequest,
  context: IExecutionContext,
  callModel: TModelCall,
  signal: AbortSignal,
): Promise<TExecutionOutcome<IAgentRunResult>> {
  const saved = context.state as IAgentRunState | undefined;
  const messages: TLoopMessage[] = [...(saved?.messages ?? [])];
  let modelCalls: number;
  if (context.answer !== undefined) {
    modelCalls = saved?.modelCalls ?? 0;
    const results = resultsInCallOrder(
      messages,
      saved?.pending ?? [],
      context.answer as IAgentRunAnswer,
    );
    messages.push(...results.messages);
    await context.report(results.steps);
  } else {
    // A new run, possibly continuing an earlier conversation: its own bound starts from zero.
    modelCalls = 0;
    messages.push({ role: 'user', content: request.input });
  }

  let usage: IUsage | undefined;
  const offered = new Set(request.tools.map((tool) => tool.name));
  try {
    for (;;) {
      if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
      if (modelCalls >= request.maxModelCalls) {
        throw new ExecutionError('failed', 'The agent used every model call it was allowed', {
          reason: 'agent.run/model-call-limit',
        });
      }
      // The last allowed call is made without tools, so the agent answers with what it has.
      const lastCall = modelCalls === request.maxModelCalls - 1;
      const reply = await callModel(messages, {
        tools: offered.size > 0 && !lastCall,
        signal,
      });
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

      // Calls the caller can serve go to the caller; the loop answers the rest itself, as tool errors
      // the model can read and recover from.
      const asked: IAgentToolCall[] = [];
      const pending: NonNullable<IAgentRunState['pending']> = [];
      for (const call of toolCalls) {
        const parsed = parseArguments(call.arguments);
        steps.push({ type: 'tool_call', id: call.id, name: call.name, arguments: parsed ?? {} });
        if (!offered.has(call.name)) {
          pending.push(selfAnswer(call, `There is no tool named "${call.name}".`));
        } else if (parsed === undefined) {
          pending.push(selfAnswer(call, 'The arguments were not a JSON object; call it again.'));
        } else {
          asked.push({ id: call.id, name: call.name, arguments: parsed });
        }
      }
      for (const result of pending) {
        steps.push({
          type: 'tool_result',
          id: result.toolCallId,
          name: result.name,
          output: result.content,
          isError: true,
        });
      }
      await context.report(steps);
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
      for (const result of pending) messages.push({ role: 'tool', ...result });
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
    throw new ExecutionError('failed', 'The model call failed', {
      reason: 'agent.run/model-error',
      usage: usage ?? UNKNOWN_USAGE,
    });
  }
}

/** The tool messages for the last assistant message's calls, in the order the model made them. */
function resultsInCallOrder(
  messages: TLoopMessage[],
  pending: NonNullable<IAgentRunState['pending']>,
  answer: IAgentRunAnswer,
): { messages: TLoopMessage[]; steps: TAgentStep[] } {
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
    const text = outputText(given.output);
    const content = given.isError ? `Error: ${text}` : text;
    out.push({ role: 'tool', toolCallId: call.id, name: call.name, content });
    steps.push({
      type: 'tool_result',
      id: call.id,
      name: call.name,
      output: text.length > STEP_OUTPUT_CHARS ? `${text.slice(0, STEP_OUTPUT_CHARS)}…` : text,
      ...(given.isError ? { isError: true } : {}),
    });
  }
  return { messages: out, steps };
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
