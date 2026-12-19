import { settleAgainstJsonSchema, type IParameterSchema } from '@robota-sdk/agent-core';
import { narrowToUniversalSubset } from '@robota-sdk/agent-mcp';

import { offeredParameters } from './tool-parameters.js';

type TFields = Record<string, unknown>;

/** What a call comes to: the arguments its project gets, or what the agent is told instead. */
export type TJudged = { args: TFields } | { refusal: string };

const MAX_ISSUES = 10;
/** Past this much to compare, a call goes to its project unjudged rather than hold the executor. */
const MAX_STEPS = 100_000;

/**
 * Judges what a model sends to a function tool by the schema its project gave, with the SDK's own
 * validator, so that no project is asked with arguments its tool cannot take. `null` for a field that is
 * not required and may not be null counts as left out, since models write it for that. A part nobody here
 * can judge refuses nothing.
 */
export function argumentsJudge(parameters: TFields): (given: TFields) => TJudged {
  let schema: IParameterSchema | undefined;
  return (given) => {
    let settled: ReturnType<typeof settleAgainstJsonSchema> | undefined;
    try {
      schema ??= judgeable(parameters);
      settled = settleAgainstJsonSchema(schema, given, 'arguments', MAX_STEPS);
    } catch {
      // allow-fallback: judging spares a project a wrong call, and must never be what ends its run.
    }
    if (!settled) return { args: given };
    const { value, issues } = settled;
    if (issues.length === 0) return { args: value as TFields };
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
 * A copy that says what JSON Schema means where the validator takes it for something else: what speaks of no
 * further fields lets them in, and so does what speaks of them by a pattern of their names. Patterns are
 * left out, since an expression of the project's could keep the executor busy for ever.
 */
function opened(schema: TFields): TFields {
  const { pattern: _pattern, ...copy } = schema;
  const { properties, items, anyOf, additionalProperties } = copy;
  if (isFields(properties))
    copy.properties = Object.fromEntries(
      Object.entries(properties).map(([name, part]) => [name, openedPart(part)]),
    );
  if (items !== undefined) copy.items = openedPart(items);
  if (Array.isArray(anyOf)) copy.anyOf = anyOf.map(openedPart);
  const saysNothing = additionalProperties === undefined || 'patternProperties' in copy;
  copy.additionalProperties = saysNothing || openedPart(additionalProperties);
  return copy;
}

/** A part of it, which may also be null where it is `nullable` or lists null beside its type. */
function openedPart(schema: unknown): unknown {
  if (!isFields(schema)) return schema;
  const { nullable, ...part } = opened(schema);
  const listsNull = Array.isArray(part.enum) && part.enum.includes(null);
  if (nullable !== true && !(listsNull && part.type !== undefined)) return part;
  const kinds: unknown[] = Array.isArray(part.anyOf) ? part.anyOf : [part];
  if (kinds.some((kind) => isFields(kind) && kind.type === 'null')) return part;
  return { anyOf: [...kinds, { type: 'null' }] };
}

const isFields = (value: unknown): value is TFields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
