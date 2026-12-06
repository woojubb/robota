/** Validation of request bodies. Kept apart from the types so a browser caller does not bundle the validator. */
import { z } from 'zod';

import type { ILimits } from './index.js';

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

export const submitRunBodySchema = z
  .object({ capability: z.string().min(1).max(80), request: z.unknown() })
  .strict();
