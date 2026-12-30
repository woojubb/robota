import type { IParameterSchema } from '@robota-sdk/agent-core';
import {
  ExecutionError,
  type ICapabilityExecutor,
  type IExecutionContext,
  type IUsage,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import { checkedProjectWebLimits, type IProjectWebLimits } from './agent-profile.js';
import { runAgentSegment, type TLoopMessage, type TModelCall } from './agent-loop.js';
import {
  AGENT_RUN,
  WEATHER_FORECAST,
  WEATHER_OBSERVATION,
  DAILY_FORTUNE,
  READ_PAGE,
  WEB_SEARCH,
  type IAgentRunResult,
  type IAgentRunRunRequest,
  type IAgentTool,
} from './agent-run.js';
import { AGENT_TURN, type IAgentTurnResult, type IAgentTurnRunRequest } from './agent-turn.js';
import { FIXTURE_FOUND, fixtureWeb } from './fixture-web.js';

/** A deterministic agent turn for local runs and tests: it echoes the input and reports estimated tokens. */
export class FixtureAgentTurn implements ICapabilityExecutor<
  IAgentTurnRunRequest,
  IAgentTurnResult
> {
  readonly capability = AGENT_TURN;

  constructor(private readonly delayMs = 0) {}

  isAvailable(): boolean {
    return true;
  }

  async execute({ input }: IAgentTurnRunRequest, signal: AbortSignal) {
    const output = `echo: ${input}`;
    const promptTokens = Math.ceil(input.length / 4);
    const completionTokens = Math.ceil(output.length / 4);
    if (this.delayMs > 0) await sleep(this.delayMs, signal);
    if (signal.aborted) {
      // The prompt was already sent when the stop arrived, so its tokens are spent.
      throw new ExecutionError('cancelled', 'The run was cancelled', {
        usage: {
          units: promptTokens,
          detail: { modelCalls: 1, chargeMicroUsd: 0, promptTokens },
          status: 'reported',
        },
      });
    }
    if (input.includes('[fixture:fail]')) {
      throw new ExecutionError('failed', 'The fixture was asked to fail');
    }
    const result: IAgentTurnResult = { output };
    return {
      result,
      usage: {
        units: promptTokens + completionTokens,
        detail: { modelCalls: 1, chargeMicroUsd: 0, promptTokens, completionTokens },
        status: 'reported' as const,
      },
    };
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
}

/** In an input, asks the stand-in to look the input up first. */
const SEARCHES = '[fixture:search]';

/**
 * A deterministic agent for local runs and tests. With function tools offered it calls the first one with
 * the input as `query`, or as whatever text the tool needs, then answers with what the tool returned;
 * without tools it echoes the input. An input with `[fixture:search]` searches a stand-in web and reads the
 * first page found before that, as far as the request's `web` allows. Tokens are estimated from characters.
 */
export class FixtureAgentRun implements ICapabilityExecutor<IAgentRunRunRequest, IAgentRunResult> {
  readonly capability = AGENT_RUN;
  private readonly projectWeb?: IProjectWebLimits;

  constructor(
    private readonly delayMs = 0,
    projectWeb?: IProjectWebLimits,
  ) {
    this.projectWeb = checkedProjectWebLimits(projectWeb);
  }

  isAvailable(): boolean {
    return true;
  }

  execute(
    request: IAgentRunRunRequest,
    signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<IAgentRunResult>> {
    const callModel: TModelCall = async (messages, options) => {
      if (this.delayMs > 0) await sleep(this.delayMs, signal);
      const last = messages.at(-1);
      const tool = nextTool(request, messages, options.tools);
      const prompt = messages.map((message) => message.content ?? '').join(' ');
      const usage = (reply: string): IUsage => {
        const promptTokens = Math.ceil(prompt.length / 4);
        const completionTokens = Math.ceil(reply.length / 4);
        const units = promptTokens + completionTokens;
        return {
          units,
          detail: { modelCalls: 1, chargeMicroUsd: 0, promptTokens, completionTokens },
          status: 'reported',
        };
      };
      if (tool) {
        const args = argumentsFor(tool, options.tools, request.input);
        return {
          content: `Looking that up with ${tool}.`,
          toolCalls: [
            { id: `call_${messages.length}`, name: tool, arguments: JSON.stringify(args) },
          ],
          usage: usage(tool),
        };
      }
      const reply =
        last?.role === 'tool'
          ? `${last.name} says: ${last.content}`
          : `echo: ${last?.content ?? ''}`;
      return { content: reply, toolCalls: [], usage: usage(reply) };
    };
    return runAgentSegment(request, context, callModel, signal, undefined, fixtureWeb, {
      projectWeb: this.projectWeb,
      forecast: async (city, day) => ({
        text: 'Fixture forecast for ' + city + ' ' + day + ', 17 C.',
        source: { title: 'Fixture weather', url: 'https://example.com/forecast' },
      }),
      observation: async (city) => ({
        text: 'Fixture observation for ' + city + ' at 10:00 KST, 16 C.',
        source: { title: 'Fixture observation', url: 'https://example.com/observation' },
      }),
    });
  }
}

/** The tool the stand-in has still to call in this run, if it is offered; undefined when it may answer. */
function nextTool(
  { input, tools: [own] }: IAgentRunRunRequest,
  messages: TLoopMessage[],
  offered: IAgentTool[],
): string | undefined {
  const called = messages
    .slice(messages.findLastIndex((message) => message.role === 'user'))
    .flatMap((message) => (message.role === 'assistant' ? (message.toolCalls ?? []) : []));
  return [
    ...(input.includes('[fixture:observation]') ? [WEATHER_OBSERVATION] : []),
    ...(input.includes('[fixture:weather]') ? [WEATHER_FORECAST] : []),
    ...(input.includes('[fixture:fortune]') ? [DAILY_FORTUNE] : []),
    ...(input.includes(SEARCHES) ? [WEB_SEARCH, READ_PAGE] : []),
    own?.name,
  ].find(
    (name) =>
      offered.some((tool) => tool.name === name) && !called.some((call) => call.name === name),
  );
}

function argumentsFor(name: string, offered: IAgentTool[], input: string): unknown {
  if (name === READ_PAGE) return { url: FIXTURE_FOUND };
  if (name === WEB_SEARCH) return { query: input.slice(0, 256) };
  const { properties, required = [] } = (offered.find((tool) => tool.name === name)?.parameters ??
    {}) as IParameterSchema;
  if (!properties) return { query: input };
  const asked = properties.query ? ['query', ...required] : required;
  return Object.fromEntries(
    asked.map((field) => [field, valueFor(properties[field] ?? {}, input)]),
  );
}

/** A value the schema takes, with the input for a text. */
function valueFor(schema: IParameterSchema, input: string): unknown {
  const { type, anyOf, properties = {}, required = [], items = {} } = schema;
  if (anyOf) return valueFor(anyOf[0] ?? {}, input);
  if (schema.enum) return schema.enum[0];
  if (type === 'integer' || type === 'number') return schema.minimum ?? schema.maximum ?? 1;
  if (type === 'boolean') return true;
  if (type === 'null') return null;
  if (type === 'array')
    return Array.from({ length: schema.minItems ?? 0 }, () => valueFor(items, input));
  if (type === 'object')
    return Object.fromEntries(
      required.map((field) => [field, valueFor(properties[field] ?? {}, input)]),
    );
  return input.slice(0, schema.maxLength);
}
