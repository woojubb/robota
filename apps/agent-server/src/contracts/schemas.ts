/** Validation of request bodies. Kept apart from the types so a browser caller does not bundle the validator. */
import { z } from 'zod';

import {
  MAX_INPUT_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_OUTPUT_TOKENS,
  type IAgentTurnRequest,
  type ILimits,
} from './index.js';

const limitShape = {
  maxConcurrentRuns: z.number().int().min(1).max(64),
  dailyUnitLimit: z.number().int().min(1).max(1_000_000_000),
};
export const limitsSchema: z.ZodType<ILimits> = z.object(limitShape).strict();
export const updateLimitsBodySchema = z.object(limitShape).partial().strict();
export const createProjectBodySchema = z
  .object({ name: z.string().trim().min(1).max(80), limits: updateLimitsBodySchema.optional() })
  .strict();
export const issueKeyBodySchema = z.object({ label: z.string().trim().min(1).max(80) }).strict();

export const agentTurnRequestSchema: z.ZodType<IAgentTurnRequest> = z
  .object({
    input: z.string().min(1).max(MAX_INPUT_CHARS),
    instructions: z.string().min(1).max(MAX_INSTRUCTIONS_CHARS).optional(),
    model: z.string().min(1).max(120).optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_OUTPUT_TOKENS).optional(),
  })
  .strict();
