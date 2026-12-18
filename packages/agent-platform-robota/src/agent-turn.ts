import { DomainError, type ICapability, type ICapabilityOffer } from '@robota-sdk/agent-platform';
import { z } from 'zod';

import { AGENT_TURN_GUIDE } from './guides.js';

/** One agent turn over text, on a model the operator offers. A unit is one token. */
export const AGENT_TURN = 'agent.turn@1';
export const MAX_INPUT_CHARS = 32_768;
export const MAX_INSTRUCTIONS_CHARS = 8_192;
export const MAX_OUTPUT_TOKENS = 4_096;

export interface IAgentTurnRequest {
  input: string;
  instructions?: string;
  model?: string;
  maxOutputTokens?: number;
}

/** The request after normalization: the model is always resolved. */
export interface IAgentTurnRunRequest extends IAgentTurnRequest {
  model: string;
}

export interface IAgentTurnResult {
  output: string;
}

const requestSchema: z.ZodType<IAgentTurnRequest> = z
  .object({
    input: z.string().min(1).max(MAX_INPUT_CHARS),
    instructions: z.string().min(1).max(MAX_INSTRUCTIONS_CHARS).optional(),
    model: z.string().min(1).max(120).optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_OUTPUT_TOKENS).optional(),
  })
  .strict();

export interface IAgentTurnOptions {
  models: string[];
  defaultModel: string;
}

export function createAgentTurnCapability(
  options: IAgentTurnOptions,
): ICapability<IAgentTurnRunRequest> {
  if (!options.models.includes(options.defaultModel)) {
    throw new Error('The default model must be one of the offered models');
  }
  return {
    id: AGENT_TURN,
    unit: 'token',
    normalize(raw: unknown): IAgentTurnRunRequest {
      const parsed = requestSchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new DomainError(
          'invalid_request',
          `${issue?.path.join('.') || 'request'}: ${issue?.message ?? 'invalid'}`,
        );
      }
      const model = parsed.data.model ?? options.defaultModel;
      if (!options.models.includes(model)) {
        throw new DomainError('invalid_request', `model: ${model} is not offered`);
      }
      return { ...parsed.data, model };
    },
    describe: () => ({
      models: options.models,
      defaultModel: options.defaultModel,
      maxInputChars: MAX_INPUT_CHARS,
      maxInstructionsChars: MAX_INSTRUCTIONS_CHARS,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      required: ['input'],
      guide: AGENT_TURN_GUIDE,
      example: {
        input: 'Say hello in one sentence.',
        instructions: 'You are a concise assistant.',
      },
    }),
  };
}

/**
 * `agent.turn@1` as a gateway offers it when the executor runs elsewhere: the gateway needs only to know
 * whether an executor with a credential is configured.
 */
export function agentTurnOffer(
  options: IAgentTurnOptions,
  isAvailable: () => boolean,
): ICapabilityOffer {
  return {
    capability: createAgentTurnCapability(options) as ICapabilityOffer['capability'],
    isAvailable,
  };
}
