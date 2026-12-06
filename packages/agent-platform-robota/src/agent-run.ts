import { DomainError, type ICapability, type ICapabilityOffer } from '@robota-sdk/agent-platform';
import { z } from 'zod';

/**
 * An agent run: the model reasons, calls tools, reads their results and goes on until it answers. The
 * tools are the caller's: when the agent calls them the run waits (`requires_action`) for the caller's
 * server to answer with their results, so the caller's data and side effects never leave its own side.
 * A unit is one token, summed over every model call of the run.
 */
export const AGENT_RUN = 'agent.run@1';
export const MAX_RUN_INPUT_CHARS = 32_768;
export const MAX_RUN_INSTRUCTIONS_CHARS = 16_384;
export const MAX_TOOLS = 32;
export const MAX_TOOL_SCHEMA_CHARS = 16_384;
export const MAX_TOOL_OUTPUT_CHARS = 32_768;
export const MAX_MODEL_CALLS = 24;
export const DEFAULT_MODEL_CALLS = 12;
export const MAX_RUN_OUTPUT_TOKENS = 4_096;

export interface IAgentTool {
  name: string;
  description: string;
  /** A JSON Schema object describing the tool's arguments. */
  parameters: Record<string, unknown>;
}

export interface IAgentRunRequest {
  input: string;
  instructions?: string;
  tools?: IAgentTool[];
  model?: string;
  /** The most model calls this run may make; each answer to a tool call costs one more. */
  maxModelCalls?: number;
  /** The most tokens one model call may write. */
  maxOutputTokens?: number;
}

/** The request after normalization: the model and the bounds are always resolved. */
export interface IAgentRunRunRequest extends IAgentRunRequest {
  model: string;
  tools: IAgentTool[];
  maxModelCalls: number;
}

export interface IAgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** What a waiting agent run asks: run these tools and answer with their results. */
export interface IAgentRunAction {
  toolCalls: IAgentToolCall[];
}

export interface IAgentToolResult {
  toolCallId: string;
  /** Text, or any JSON value, which the agent reads as JSON. */
  output: unknown;
  /** The tool failed; the output says why, and the agent may try another way. */
  isError?: boolean;
}

/** The caller's answer: one result for every tool call the run asked, by id. */
export interface IAgentRunAnswer {
  toolResults: IAgentToolResult[];
}

/** The public record of a run, appended while it works. */
export type TAgentStep =
  | { type: 'message'; text: string }
  | { type: 'tool_call'; id: string; name: string; arguments: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; output: string; isError?: boolean };

export interface IAgentRunResult {
  output: string;
  /** Model calls this run made. */
  modelCalls: number;
}

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const toolSchema = z
  .object({
    name: z.string().regex(TOOL_NAME, 'a letter, then letters, digits, _ or -, at most 64'),
    description: z.string().min(1).max(1_024),
    parameters: z
      .record(z.string(), z.unknown())
      .refine((schema) => schema.type === 'object', 'a JSON Schema with "type": "object"')
      .refine(
        (schema) => JSON.stringify(schema).length <= MAX_TOOL_SCHEMA_CHARS,
        `at most ${MAX_TOOL_SCHEMA_CHARS} characters`,
      ),
  })
  .strict();

const requestSchema: z.ZodType<IAgentRunRequest> = z
  .object({
    input: z.string().min(1).max(MAX_RUN_INPUT_CHARS),
    instructions: z.string().min(1).max(MAX_RUN_INSTRUCTIONS_CHARS).optional(),
    tools: z
      .array(toolSchema)
      .max(MAX_TOOLS)
      .refine(
        (tools) => new Set(tools.map((tool) => tool.name)).size === tools.length,
        'tool names must be unique',
      )
      .optional(),
    model: z.string().min(1).max(120).optional(),
    maxModelCalls: z.number().int().min(1).max(MAX_MODEL_CALLS).optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_RUN_OUTPUT_TOKENS).optional(),
  })
  .strict();

const answerSchema = z
  .object({
    toolResults: z
      .array(
        z
          .object({
            toolCallId: z.string().min(1).max(128),
            output: z
              .unknown()
              .refine((value) => value !== undefined, 'required')
              .refine(
                (value) => outputText(value).length <= MAX_TOOL_OUTPUT_CHARS,
                `at most ${MAX_TOOL_OUTPUT_CHARS} characters`,
              ),
            isError: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

/** A tool output as the agent reads it: text as is, anything else as JSON. */
export function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function refuse(issue: z.core.$ZodIssue | undefined, root: string): never {
  throw new DomainError(
    'invalid_request',
    `${[root, ...(issue?.path ?? [])].filter((part) => part !== '').join('.')}: ${issue?.message ?? 'invalid'}`,
  );
}

export interface IAgentRunOptions {
  models: string[];
  defaultModel: string;
}

export function createAgentRunCapability(
  options: IAgentRunOptions,
): ICapability<IAgentRunRunRequest> {
  if (!options.models.includes(options.defaultModel)) {
    throw new Error('The default model must be one of the offered models');
  }
  return {
    id: AGENT_RUN,
    unit: 'token',
    normalize(raw: unknown): IAgentRunRunRequest {
      const parsed = requestSchema.safeParse(raw);
      if (!parsed.success) refuse(parsed.error.issues[0], '');
      const model = parsed.data.model ?? options.defaultModel;
      if (!options.models.includes(model)) {
        throw new DomainError('invalid_request', `model: ${model} is not offered`);
      }
      return {
        ...parsed.data,
        model,
        tools: parsed.data.tools ?? [],
        maxModelCalls: parsed.data.maxModelCalls ?? DEFAULT_MODEL_CALLS,
      };
    },
    normalizeAnswer(raw: unknown, asked: unknown): IAgentRunAnswer {
      const parsed = answerSchema.safeParse(raw);
      if (!parsed.success) refuse(parsed.error.issues[0], 'answer');
      const pending = new Set(((asked as IAgentRunAction).toolCalls ?? []).map((call) => call.id));
      const answered = parsed.data.toolResults.map((result) => result.toolCallId);
      const missing = [...pending].filter((id) => !answered.includes(id));
      const unknown = answered.filter((id) => !pending.has(id));
      if (missing.length > 0 || unknown.length > 0 || answered.length !== pending.size) {
        throw new DomainError(
          'invalid_request',
          `answer.toolResults: answer each asked tool call exactly once (${[...pending].join(', ')})`,
        );
      }
      return parsed.data as IAgentRunAnswer;
    },
    describe: () => ({
      models: options.models,
      defaultModel: options.defaultModel,
      maxInputChars: MAX_RUN_INPUT_CHARS,
      maxInstructionsChars: MAX_RUN_INSTRUCTIONS_CHARS,
      maxTools: MAX_TOOLS,
      maxModelCalls: MAX_MODEL_CALLS,
      maxOutputTokens: MAX_RUN_OUTPUT_TOKENS,
      continues: true,
      example: {
        input: 'What is the weather in Seoul, and should I take an umbrella?',
        instructions: 'You are a concise assistant. Use the tools when they help.',
        tools: [
          {
            name: 'get_weather',
            description: 'Current weather for a city.',
            parameters: {
              type: 'object',
              properties: { city: { type: 'string', description: 'City name' } },
              required: ['city'],
            },
          },
        ],
      },
    }),
  };
}

/**
 * `agent.run@1` as a gateway offers it when the executor runs elsewhere: the gateway needs only to know
 * whether an executor with a credential is configured.
 */
export function agentRunOffer(
  options: IAgentRunOptions,
  isAvailable: () => boolean,
): ICapabilityOffer {
  return {
    capability: createAgentRunCapability(options) as ICapabilityOffer['capability'],
    isAvailable,
  };
}
