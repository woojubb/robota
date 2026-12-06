import {
  AGENT_TURN,
  MAX_INPUT_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_OUTPUT_TOKENS,
  type IAgentTurnRequest,
} from '../../contracts/index.js';
import { agentTurnRequestSchema } from '../../contracts/schemas.js';
import type { ICapability } from '../../domain/capability.js';
import { DomainError } from '../../kernel/errors.js';

/** One agent turn over text, on a model the operator offers. A unit is one token. */
export function createAgentTurnCapability(options: {
  models: string[];
  defaultModel: string;
}): ICapability {
  return {
    id: AGENT_TURN,
    normalize(raw: unknown): IAgentTurnRequest & { model: string } {
      const parsed = agentTurnRequestSchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new DomainError(
          'invalid_request',
          `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'}`,
        );
      }
      const model = parsed.data.model ?? options.defaultModel;
      if (!options.models.includes(model)) {
        throw new DomainError('model_not_allowed', `Model ${model} is not offered`);
      }
      return { ...parsed.data, model };
    },
    describe: () => ({
      models: options.models,
      defaultModel: options.defaultModel,
      maxInputChars: MAX_INPUT_CHARS,
      maxInstructionsChars: MAX_INSTRUCTIONS_CHARS,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    }),
  };
}
