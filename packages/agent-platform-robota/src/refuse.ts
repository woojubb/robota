import { DomainError } from '@robota-sdk/agent-platform';
import type { z } from 'zod';

/** Refuses a request, or the part of one at `root`, by the field at fault. */
export function refuse(issue: z.core.$ZodIssue | undefined, root?: string): never {
  // The validator places an unknown field at the object it is in; what helps is the field itself.
  const unknown = issue?.code === 'unrecognized_keys' ? issue.keys[0] : undefined;
  const path = [root, ...(issue?.path ?? []), unknown].filter((part) => part !== undefined);
  throw new DomainError(
    'invalid_request',
    `${path.join('.') || 'request'}: ${unknown !== undefined ? 'unknown field' : (issue?.message ?? 'invalid')}`,
  );
}
