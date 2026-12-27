import { refuse } from '../person/feature';

const MAX_SCHEMA_BYTES = 6_000;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** A schema can describe arguments, but cannot import remote references or exhaust a model request. */
export function checkedSchema(value: unknown): Record<string, unknown> {
  if (!object(value) || value['type'] !== 'object' || bytes(value) > MAX_SCHEMA_BYTES) refuse('invalid');
  const inspect = (part: unknown, depth: number): void => {
    if (depth > 8) refuse('invalid');
    if (Array.isArray(part)) {
      if (part.length > 32) refuse('invalid');
      part.forEach((item) => inspect(item, depth + 1));
    } else if (object(part)) {
      if (Object.keys(part).length > 40 || '$ref' in part || '$defs' in part ||
          'pattern' in part || 'patternProperties' in part) refuse('invalid');
      Object.entries(part).forEach(([key, item]) => {
        if (key.length > 100) refuse('invalid');
        inspect(item, depth + 1);
      });
    } else if (typeof part === 'string') {
      if (part.length > 500) refuse('invalid');
    } else if (part !== null && typeof part !== 'number' && typeof part !== 'boolean') {
      refuse('invalid');
    }
  };
  inspect(value, 0);
  return value;
}
