import {
  omitAbsentProperties,
  validateAgainstJsonSchema,
  type IParameterSchema,
} from '@robota-sdk/agent-core';
import { narrowToUniversalSubset } from '@robota-sdk/agent-mcp';

import { offeredParameters, speaksOfMore } from './tool-parameters.js';

type TFields = Record<string, unknown>;

/** What a call comes to: the arguments its project gets, or what the agent is told instead. */
export type TJudged = { args: TFields } | { refusal: string };

const MAX_ISSUES = 10;
/** Past this much to compare, a call goes to its project unjudged rather than hold the executor. */
const MAX_WORK = 1_000_000;

/**
 * Judges what a model sends to a function tool by the schema its project gave, with the SDK's own
 * validator, so that no project is asked with arguments its tool cannot take. `null` for a field that is
 * not required and may not be null counts as left out, and a field the schema neither declares nor speaks
 * of is dropped: models write both. A part nobody here can judge refuses nothing.
 */
export function argumentsJudge(parameters: TFields): (given: TFields) => TJudged {
  let schema: IParameterSchema | undefined;
  return (given) => {
    schema ??= judgeable(parameters);
    if (sizeOf(schema) * sizeOf(given) > MAX_WORK) return { args: given };
    const args = omitAbsentProperties(schema, given, { undeclared: true }) as TFields;
    const issues = validateAgainstJsonSchema(schema, args, 'arguments');
    if (issues.length === 0) return { args };
    const more = issues.length > MAX_ISSUES ? `; and ${issues.length - MAX_ISSUES} more` : '';
    return {
      refusal: `Nothing was done: ${issues.slice(0, MAX_ISSUES).join('; ')}${more}. Put it right and call the tool again.`,
    };
  };
}

/** The part of a project's schema that the validator can judge; the rest accepts anything. */
const judgeable = (parameters: TFields): IParameterSchema =>
  narrowToUniversalSubset(opened(offeredParameters(parameters).parameters) as IParameterSchema)
    .schema;

/**
 * A copy without patterns, since an expression of the project's could keep the executor busy for ever,
 * and open to further fields where a keyword the validator does not know may declare some.
 */
function opened(schema: unknown): unknown {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const { pattern: _pattern, ...copy } = schema as TFields;
  const { properties, items, anyOf, additionalProperties } = copy;
  if (properties !== null && typeof properties === 'object')
    copy.properties = Object.fromEntries(
      Object.entries(properties).map(([name, part]) => [name, opened(part)]),
    );
  if (items !== undefined) copy.items = opened(items);
  if (Array.isArray(anyOf)) copy.anyOf = anyOf.map(opened);
  if (additionalProperties !== undefined) copy.additionalProperties = opened(additionalProperties);
  if (
    'patternProperties' in copy ||
    (additionalProperties === undefined && Object.keys(copy).some(speaksOfMore))
  )
    copy.additionalProperties = true;
  return copy;
}

/** How many values a JSON value is made of, itself included. */
function sizeOf(value: unknown): number {
  if (value === null || typeof value !== 'object') return 1;
  return Object.values(value).reduce<number>((sum, entry) => sum + sizeOf(entry), 1);
}
