import {
  ExecutionError,
  UNKNOWN_USAGE,
  addUsage,
  type IExecutionContext,
  type IUsage,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import {
  BROWSER_CLICK,
  BROWSER_TOOL_NAMES,
  outputText,
  type IBrowserCapture,
  type IAgentRunAction,
  type IAgentRunAnswer,
  type IAgentRunResult,
  type IAgentRunRunRequest,
  type IAgentTool,
  type IAgentToolCall,
  type TAgentStep,
} from './agent-run.js';
import { nothingWithinBound } from './length-bound.js';
import type { IHostedTool, IHostedTools } from './mcp-tools.js';
import { modelFailure } from './model-failure.js';
import { modelCeiling, type IModelSupplyPolicy, type IModelSupply } from './model-supply.js';
import { argumentsJudge, type TJudged } from './tool-arguments.js';
import { offeredParameters } from './tool-parameters.js';
import { checkAllowance, estimateTokens } from './unit-limit.js';
import type { IWebAccess, IWebSource, IWebUse, IWeatherAccess } from './web-access.js';
import type { IProjectWebLimits } from './agent-profile.js';
import { checkProjectWeb } from './project-web-execution.js';
import { createWebTools, type IWebTools, type TWebUnit } from './web-tools.js';
import {
  DEFAULT_OUTPUT_TOKENS,
  estimatedUse,
  failedCallUnits,
  unstatedCall,
} from './unstated-use.js';

export const DEFAULT_RUN_INSTRUCTIONS =
  'You are a helpful agent. Use the tools you are given when they help, and answer plainly when you are done.';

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
  usage: IUsage;
  /** The reply ended because it reached the most tokens it may write. */
  cut?: boolean;
}

/** Match the exact message because a model can reuse call IDs. Never save the attachment. */
interface IFrameImage {
  message: Extract<TLoopMessage, { role: 'user' | 'tool' }>;
  jpeg: string;
}

interface IBrowserObservation extends IFrameImage {
  /** Evidence only. Never use the prior frame to offer a tool or carry more than one pair. */
  beforeClick?: IFrameImage;
}

/** One model call: the conversation so far, and the tools offered on this call (none on the last). */
export type TModelCall = (
  messages: TLoopMessage[],
  options: {
    tools: IAgentTool[];
    signal: AbortSignal;
    observation?: IBrowserObservation;
    supply?: IModelSupply;
  },
) => Promise<IModelReply>;

/**
 * Saved between segments (and copied into a run that continues this one). `pending` holds results the
 * loop produced itself for calls it could not send to the caller, merged with the caller's answer in the
 * order the model made the calls.
 */
interface IAgentRunState {
  messages: TLoopMessage[];
  modelCalls: number;
  /** Earlier checkpoints counted loop iterations only. They cannot establish a provider call count. */
  countsProviderCalls?: true;
  /** Only for a tool wait in this run. A new conversation continuation starts fresh. */
  modelReceipts?: [string, string][];
  pending?: IPendingResult[];
  /** Preserve the approved target without persisting a server address, headers or grants. */
  mcpBindings?: (TMcpTarget & { id: string })[];
  /** What a waiting run used of the web, so its bounds hold for the whole run and no longer. */
  web?: IWebUse;
}

/** A result the loop already has: its own refusal, or an MCP or web tool it called itself. */
interface IPendingResult {
  toolCallId: string;
  name: string;
  content: string;
}

type TMcpTarget = Pick<IHostedTool, 'server' | 'toolName' | 'destination'>;

type TOffer =
  | { kind: 'function'; judge: (given: Record<string, unknown>) => TJudged }
  | ({ kind: 'mcp'; approval: boolean } & TMcpTarget)
  | { kind: 'web' };

/** Stands before a conversation the agent began: not every model takes one that no user opens. */
const AGENT_OPENS: TLoopMessage = { role: 'user', content: '(You begin this conversation.)' };

const STEP_OUTPUT_CHARS = 4_000;
/** Of the same output as JSON writes it, where one character can take six bytes. */
const STEP_OUTPUT_BYTES = 8 * 1024;
/** Below the platform's bound on a run's saved state, with room for the JSON around the messages. */
export const MAX_CONVERSATION_CHARS = 480 * 1024;
/** Below the platform's bound on a run's result, even at three bytes a character. */
const MAX_OUTPUT_CHARS = 80_000;

const tooLarge = (state: IAgentRunState): boolean =>
  JSON.stringify(state).length > MAX_CONVERSATION_CHARS;

/**
 * The agent loop, one segment at a time. It calls the model until the model answers without tools, or
 * until it calls a tool its caller must serve (a function tool, or an MCP tool that needs approval):
 * then it saves the conversation and asks the caller. MCP tools that need no approval it calls itself
 * through `hosted`, and the web tools of a request with `web` through `webAccess`. Each model message,
 * tool call and tool result is reported as a step as soon as it exists.
 */
export async function runAgentSegment(
  request: IAgentRunRunRequest,
  context: IExecutionContext,
  callModel: TModelCall,
  signal: AbortSignal,
  hosted?: IHostedTools,
  webAccess?: IWebAccess,
  services: IWeatherAccess & { projectWeb?: IProjectWebLimits; supply?: IModelSupplyPolicy } = {},
): Promise<TExecutionOutcome<IAgentRunResult>> {
  // The platform supplies previousRunId as state, outside the normalized request.
  if (request.visualInput && (context.state !== undefined || context.answer !== undefined))
    throw new ExecutionError('failed', 'A visual input requires a fresh run', {
      usage: { units: 0, detail: {}, status: 'reported' },
    });
  const saved = context.state as IAgentRunState | undefined;
  const messages: TLoopMessage[] = [...(saved?.messages ?? [])];
  const { projectWeb, supply, ...weather } = services;
  const receipts = supply && {
    run: context.run,
    digests: new Map(context.answer !== undefined ? saved?.modelReceipts : undefined),
  };
  /** What the calls stated, and an estimate where one stated nothing: both count. */
  let usage: IUsage | undefined;
  const grant = request.projectWeb;
  if (grant && (!projectWeb || !webAccess || (grant.browser && !webAccess.browser)))
    throw new ExecutionError('unavailable', 'The selected web tools are unavailable', {
      reason: 'agent.run/web-unsupported',
    });
  const checkGrant =
    grant && projectWeb ? () => checkProjectWeb(grant, projectWeb, context, signal) : undefined;
  const lookup = grant ?? request.web;
  const web =
    (lookup && webAccess) || request.builtins?.weather || request.builtins?.dailyFortune
      ? createWebTools(lookup ? webAccess : undefined, {
          checkGrant,
          supply: !!supply,
          bounds: lookup
            ? {
                searches: lookup.searches,
                pages: lookup.pages,
                browser: (!!grant || !request.agentProfile) && lookup.browser === true,
                browserVision: !grant && request.web?.browserVision === true,
              }
            : { searches: request.builtins?.weather ? 2 : 0, pages: 0 },
          currentInput: request.input,
          // A page-only profile can independently enable city weather without enabling free-form search.
          weatherOnly: !!request.agentProfile && lookup?.searches === 0,
          withhold: lookup?.withhold ?? [],
          weather: request.builtins?.weather ? weather : undefined,
          fortuneZone: request.builtins?.dailyFortune
            ? (request.builtins.timeZone ?? 'Asia/Seoul')
            : undefined,
          said: () =>
            grant
              ? [request.input]
              : messages.flatMap((message) => (message.role === 'user' ? [message.content] : [])),
          use: context.answer === undefined ? undefined : saved?.web,
          spending: async (detail) => {
            const reserved = addUsage(usage, { units: 0, detail, status: 'reported' });
            // The provider charge is recorded before a search result can be filtered or
            // delivered. Retain the same reservation through that update.
            const next: Record<string, number> = {};
            if (supply) {
              if (detail.webReadPages) next.nextReadPage = 1;
              else if (detail.webBrowserPages) next.nextBrowserPage = 1;
              else if (
                !webAccess?.freeSearchOnly &&
                (detail.webLookupSearches ||
                  detail.webChargeMicroUsd !== undefined ||
                  detail.webUnstatedCharges !== undefined)
              )
                next.nextPaidSearch = 1;
            }
            await context.spending({ ...reserved, detail: { ...reserved.detail, ...next } });
            // A project can withdraw consent while the reservation is in flight. A refusal here
            // stops the external call and leaves final usage at the last actual expenditure.
            if (checkGrant && (detail.webLookupSearches || detail.webPages)) await checkGrant();
            usage = reserved;
          },
        })
      : undefined;
  const offers = new Map<string, TOffer>(
    request.tools.map(
      ({ name, parameters }) =>
        [name, { kind: 'function', judge: argumentsJudge(parameters) }] as const,
    ),
  );
  for (const { name, server, toolName, destination, requireApproval } of hosted?.tools ?? [])
    offers.set(name, { kind: 'mcp', server, toolName, destination, approval: requireApproval });
  const offered: IAgentTool[] = [
    ...request.tools.map((tool) => ({
      ...tool,
      parameters: offeredParameters(tool.parameters).parameters,
    })),
    ...(hosted?.tools ?? []).map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
  ];

  const vision =
    !grant &&
    !request.agentProfile &&
    request.web?.browser === true &&
    request.web.browserVision === true;
  let observation: IBrowserObservation | undefined;
  let modelCalls: number;
  try {
    if (checkGrant) await checkGrant();
    if (context.answer !== undefined) {
      modelCalls = saved?.modelCalls ?? 0;
      const results = await resultsInCallOrder(
        messages,
        saved,
        context.answer as IAgentRunAnswer,
        offers,
        hosted,
        signal,
      );
      messages.push(...results.messages);
      await context.report(results.steps);
      if (!saved?.countsProviderCalls)
        usage = { units: 0, detail: { uncountedSegments: 1 }, status: 'reported' };
    } else {
      // A new run, possibly continuing an earlier conversation: its own bound starts from zero.
      modelCalls = 0;
      const input = { role: 'user' as const, content: request.input };
      messages.push(...(request.history ?? []), input);
      if (request.visualInput) observation = { message: input, jpeg: request.visualInput.jpeg };
      if (messages[0]?.role === 'assistant') messages.unshift(AGENT_OPENS);
    }

    for (;;) {
      if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
      if (modelCalls >= request.maxModelCalls) {
        throw new ExecutionError('failed', 'The agent used every model call it was allowed', {
          reason: 'agent.run/model-call-limit',
        });
      }
      // However the last call's results came, from a server or from the caller, they count here.
      if (modelCalls > 0 && tooLarge({ messages, modelCalls })) throw conversationTooLarge();
      // The last allowed call is made without tools, so the agent answers with what it has.
      const lastCall = modelCalls === request.maxModelCalls - 1;
      // A persisted request may own a name that became a built-in after admission.
      const webTools =
        web?.tools.filter(
          ({ name }) => !offers.has(name) && (name !== BROWSER_CLICK || observation !== undefined),
        ) ?? [];
      const tools = lastCall ? [] : [...offered, ...webTools];
      // Estimate the bounded encoded image for admission and unstated usage. A reported call
      // already includes its image charge.
      const prompt =
        estimateTokens(JSON.stringify([request.instructions ?? '', messages, tools])) +
        (observation ? estimateTokens(observation.jpeg) : 0) +
        (observation?.beforeClick ? estimateTokens(observation.beforeClick.jpeg) : 0);
      checkAllowance('agent.run', context.allowance, (usage?.units ?? 0) + prompt);
      const estimate = estimatedUse(prompt);
      const ceiling =
        supply &&
        modelCeiling(
          supply,
          request.model,
          request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
          {
            model: request.model,
            system: request.instructions ?? DEFAULT_RUN_INSTRUCTIONS,
            messages,
            tools,
          },
          !!observation,
        );
      await context.spending(
        addUsage(usage, { ...estimate, detail: { ...estimate.detail, ...ceiling } }),
      );
      if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
      let reply: IModelReply;
      try {
        reply = await callModel(messages, {
          tools,
          signal,
          ...(observation ? { observation } : {}),
          ...(supply && ceiling ? { supply: { ...supply, ceilings: [ceiling], receipts } } : {}),
        });
      } catch (error) {
        const maxOutput = request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
        const call = { prompt, maxOutput, stopped: signal.aborted };
        usage = addUsage(usage, unstatedCall(failedCallUnits(error, call)));
        if (error instanceof ExecutionError || signal.aborted) throw error;
        // Named here, at the call, so no other throw in the loop is mistaken for the model's.
        throw new ExecutionError('failed', 'The model call failed', {
          reason: modelFailure('agent.run', error).reason,
        });
      }
      modelCalls += 1;
      usage = addUsage(usage, reply.usage);
      if (reply.usage.status === 'unknown') {
        const written = estimateTokens(JSON.stringify([reply.content, reply.toolCalls]));
        usage = addUsage(usage, estimatedUse(prompt + written));
      }
      const toolCalls = lastCall ? [] : reply.toolCalls;
      if (observation && (toolCalls.length !== 1 || toolCalls[0].name !== BROWSER_CLICK))
        await web?.close();
      const beforeClick =
        vision &&
        request.web?.compareClick &&
        observation?.message.role === 'tool' &&
        toolCalls.length === 1 &&
        toolCalls[0].name === BROWSER_CLICK
          ? { message: observation.message, jpeg: observation.jpeg }
          : undefined;
      observation = undefined;
      messages.push({
        role: 'assistant',
        content: reply.content,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
      const steps: TAgentStep[] = [];
      if (reply.content) steps.push({ type: 'message', text: reply.content });

      if (toolCalls.length === 0) {
        if (steps.length > 0) await context.report(steps);
        const output = saidIn(messages);
        if (output === '' && reply.cut) throw nothingWithinBound('agent.run');
        const state: IAgentRunState = { messages, modelCalls: 0 };
        // A conversation too long to save still delivers its answer; it just cannot be continued.
        return {
          result: { output, modelCalls, ...(reply.cut ? { cut: true } : {}) },
          usage: usage ?? UNKNOWN_USAGE,
          ...(request.visualInput || tooLarge(state) ? {} : { state }),
        };
      }

      // Calls the caller must serve go to the caller; web calls and MCP calls without approval run
      // here; the loop answers the rest itself, as tool errors the model can read and recover from.
      const asked: IAgentToolCall[] = [];
      const mcpBindings: NonNullable<IAgentRunState['mcpBindings']> = [];
      const pending: IPendingResult[] = [];
      const resultSteps: TAgentStep[] = [];
      const runHere: { call: ILoopToolCall; args: Record<string, unknown>; server?: string }[] = [];
      let browserRequested = false;
      for (const call of toolCalls) {
        const parsed = parseArguments(call.arguments);
        const offer: TOffer | undefined = webTools.some(({ name }) => name === call.name)
          ? { kind: 'web' }
          : offers.get(call.name);
        const server = offer?.kind === 'mcp' ? offer.server : undefined;
        let judged = judgedCall(call.name, parsed, offer);
        if (offer?.kind === 'web' && BROWSER_TOOL_NAMES.includes(call.name)) {
          // The model has not yet seen the next set of marks.
          if (call.name === BROWSER_CLICK && toolCalls.length !== 1)
            judged = { refusal: 'A click must be the only action for the current browser view.' };
          else if (browserRequested)
            judged = { refusal: 'Read the new browser view before requesting another action.' };
          // Bound the ID like a caller's answer so a full capture always fits one step.
          else if (!call.id || call.id.length > 128)
            judged = { refusal: 'Invalid browser call identifier.' };
          browserRequested = true;
        }
        // What a function tool's project gets is what the step shows; a refused call shows what was sent.
        const args = 'refusal' in judged ? (parsed ?? {}) : judged.args;
        steps.push({
          type: 'tool_call',
          id: call.id,
          name: call.name,
          arguments: args,
          ...(server ? { server } : {}),
        });
        if ('refusal' in judged || !offer) {
          const result = selfAnswer(call, 'refusal' in judged ? judged.refusal : 'Invalid call.');
          pending.push(result);
          resultSteps.push(resultStep(result, true, server));
        } else if (offer.kind === 'web') {
          runHere.push({ call, args });
        } else if (offer.kind === 'mcp' && !offer.approval) {
          runHere.push({ call, args, server: offer.server });
        } else {
          if (offer.kind === 'mcp') {
            const { server, toolName, destination } = offer;
            mcpBindings.push({ id: call.id, server, toolName, destination });
          }
          asked.push({
            id: call.id,
            name: call.name,
            arguments: args,
            ...(offer.kind === 'mcp' ? { server: offer.server } : {}),
          });
        }
      }
      await context.report([...steps, ...resultSteps]);
      let freshJpeg: string | undefined;
      for (const { call, args, server } of runHere) {
        const outcome = await callTool(server ? hosted : web, call.name, args, signal);
        const result = { toolCallId: call.id, name: call.name, content: outcome.content };
        pending.push(result);
        const capture =
          !grant && server === undefined && !outcome.isError ? outcome.capture : undefined;
        // Only a single native action can bind a fresh view. A batch can also contain unrelated
        // tools, duplicate IDs or a wait for the caller.
        if (vision && browserRequested && toolCalls.length === 1) freshJpeg = capture?.jpeg;
        const step = resultStep(
          result,
          outcome.isError,
          server,
          outcome.text,
          outcome.sources,
          capture,
        );
        const delivered = await context.report([step]);
        if (supply && !server && !outcome.isError && outcome.unit) {
          const unit = delivered && !signal.aborted ? outcome.unit : 'unverifiedDeliveries';
          usage = addUsage(usage, { units: 0, detail: { [unit]: 1 }, status: 'reported' });
        }
      }
      if (browserRequested && !freshJpeg) await web?.close();
      if (asked.length > 0) {
        const action: IAgentRunAction = { toolCalls: asked };
        const state: IAgentRunState = {
          messages,
          modelCalls,
          countsProviderCalls: true,
          ...(receipts ? { modelReceipts: [...receipts.digests] } : {}),
          pending,
          ...(mcpBindings.length > 0 && { mcpBindings }),
          ...(web ? { web: web.use } : {}),
        };
        if (tooLarge(state)) throw conversationTooLarge();
        return { action, state, usage: usage ?? UNKNOWN_USAGE };
      }
      for (const call of toolCalls) {
        const result = pending.find((entry) => entry.toolCallId === call.id);
        if (!result) continue;
        const receipt = { role: 'tool' as const, ...result };
        messages.push(receipt);
        if (freshJpeg)
          observation = {
            message: receipt,
            jpeg: freshJpeg,
            ...(beforeClick ? { beforeClick } : {}),
          };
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
  } finally {
    await web?.close();
  }
}

const conversationTooLarge = (): ExecutionError =>
  new ExecutionError('failed', 'The conversation grew too long to continue', {
    reason: 'agent.run/conversation-too-large',
  });

/**
 * What the agent said in this run, in order: every text since the run's own question, the last `user`
 * message. Its last text is always whole; the earliest are left out when a result could not hold all.
 */
function saidIn(messages: TLoopMessage[]): string {
  const question = messages.findLastIndex((message) => message.role === 'user');
  const texts: string[] = [];
  let length = 0;
  for (const message of messages.slice(question + 1).reverse()) {
    const text = message.role === 'assistant' ? (message.content ?? '').trim() : '';
    if (text === '') continue;
    length += text.length;
    if (texts.length > 0 && length > MAX_OUTPUT_CHARS) break;
    texts.unshift(text);
  }
  return texts.join('\n\n');
}

/**
 * The tool messages for the last assistant message's calls, in the order the model made them: results
 * the loop already had, the caller's outputs, and approved MCP calls, which run now.
 */
async function resultsInCallOrder(
  messages: TLoopMessage[],
  saved: IAgentRunState | undefined,
  answer: IAgentRunAnswer,
  offers: Map<string, TOffer>,
  hosted: IHostedTools | undefined,
  signal: AbortSignal,
): Promise<{ messages: TLoopMessage[]; steps: TAgentStep[] }> {
  const last = [...messages].reverse().find((message) => message.role === 'assistant');
  const calls = last && last.role === 'assistant' ? (last.toolCalls ?? []) : [];
  // Discovery runs again on resume. Validate the whole approval batch before any server call.
  for (const result of answer.toolResults) {
    if (!('approve' in result) || !result.approve) continue;
    const matches = calls.filter(({ id }) => id === result.toolCallId);
    const offer = matches.length === 1 ? offers.get(matches[0].name) : undefined;
    const binding = saved?.mcpBindings?.find(({ id }) => id === result.toolCallId);
    if (
      !binding?.destination ||
      offer?.kind !== 'mcp' ||
      offer.server !== binding.server ||
      offer.toolName !== binding.toolName ||
      offer.destination !== binding.destination
    )
      throw new ExecutionError('failed', 'Cannot verify the original approved MCP tool', {
        reason: 'agent.run/mcp-refused',
      });
  }
  const out: TLoopMessage[] = [];
  const steps: TAgentStep[] = [];
  for (const call of calls) {
    const own = saved?.pending?.find((result) => result.toolCallId === call.id);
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
        ? await callTool(hosted, call.name, args, signal)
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

/** Calls a tool on the executor; an unreachable one is an error the model reads, not a failure. */
async function callTool(
  source: Pick<IHostedTools | IWebTools, 'call'> | undefined,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{
  content: string;
  text: string;
  isError: boolean;
  sources?: IWebSource[];
  capture?: IBrowserCapture;
  unit?: TWebUnit;
}> {
  if (!source)
    return {
      content: `Error: The tool "${name}" is not available.`,
      text: 'not available',
      isError: true,
    };
  const outcome = await source.call(name, args, signal);
  return { ...outcome, content: outcome.isError ? `Error: ${outcome.text}` : outcome.text };
}

function declined(reason?: string): { content: string; text: string; isError: boolean } {
  const said = reason?.trim();
  const text = said
    ? `The caller declined this call: ${/[.!?]$/.test(said) ? said : `${said}.`} Nothing was done.`
    : 'The caller declined this call. Nothing was done.';
  return { content: `Error: ${text}`, text, isError: true };
}

/** The start of what a tool returned, as its step keeps it; the agent reads the whole. */
function stepOutput(text: string): string {
  let shown = text.slice(0, STEP_OUTPUT_CHARS);
  for (;;) {
    const bytes = new TextEncoder().encode(JSON.stringify(shown)).byteLength;
    if (bytes <= STEP_OUTPUT_BYTES) return shown.length < text.length ? `${shown}…` : text;
    shown = shown.slice(0, Math.floor((shown.length * STEP_OUTPUT_BYTES) / bytes));
  }
}

function resultStep(
  result: IPendingResult,
  isError: boolean,
  server?: string,
  text?: string,
  sources?: IWebSource[],
  capture?: IBrowserCapture,
): TAgentStep {
  return {
    type: 'tool_result',
    id: result.toolCallId,
    name: result.name,
    output: stepOutput(text ?? result.content),
    ...(isError ? { isError: true } : {}),
    ...(server ? { server } : {}),
    ...(sources ? { sources } : {}),
    ...(capture ? { capture } : {}),
  };
}

/** Whether a call can be made, and with which arguments. A server judges the calls to its own tools. */
function judgedCall(
  name: string,
  parsed: Record<string, unknown> | undefined,
  offer: TOffer | undefined,
): TJudged {
  if (!offer) return { refusal: `There is no tool named "${name}".` };
  if (parsed === undefined)
    return { refusal: 'The arguments were not a JSON object; call it again.' };
  return offer.kind === 'function' ? offer.judge(parsed) : { args: parsed };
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
