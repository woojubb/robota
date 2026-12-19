/**
 * Structured output normalization and validation.
 *
 * `run(input, { output })` accepts either a Zod schema or an explicit JSON-schema
 * wrapper. Both normalize to one internal representation (`IStructuredOutputSpec`)
 * that carries the JSON schema for the provider's native structured-output surface
 * and a validate function for the core-side enforcement loop. The enforcement loop
 * is the universal contract: providers with a native surface enforce early, and for
 * providers without one the bounded validate-and-retry loop still guarantees the
 * returned object matches the schema.
 */

import { zodToJsonSchema } from './zod-to-json-schema';

import type { IZodSchema } from './zod-schema-types';
import type { IToolSchema, IParameterSchema } from '../interfaces/provider';

/** Explicit raw-JSON-schema form of `IRunOptions.output`. */
export interface IJsonSchemaOutput {
  /** JSON Schema (object root, universal subset) the response must match. */
  jsonSchema: IToolSchema['parameters'];
  /** Optional schema name forwarded to provider native surfaces. */
  name?: string;
}

/** Accepted `IRunOptions.output` values: a Zod schema or an explicit JSON-schema wrapper. */
export type TStructuredOutputSchema = IZodSchema | IJsonSchemaOutput;

export type TStructuredOutputValidation =
  { success: true; value: unknown } | { success: false; issues: string[] };

/** Internal SSOT representation every `output` value normalizes to. */
export interface IStructuredOutputSpec {
  name: string;
  jsonSchema: IToolSchema['parameters'];
  validate(value: unknown): TStructuredOutputValidation;
}

function isZodSchema(output: TStructuredOutputSchema): output is IZodSchema {
  return (
    typeof (output as IZodSchema).safeParse === 'function' &&
    typeof (output as IZodSchema).parse === 'function'
  );
}

function formatZodError(error: unknown): string[] {
  if (error && typeof error === 'object' && 'issues' in error) {
    const issues = (error as { issues: unknown }).issues;
    if (Array.isArray(issues)) {
      return issues.map((issue) => {
        if (issue && typeof issue === 'object' && 'message' in issue) {
          const path = Array.isArray((issue as { path?: unknown[] }).path)
            ? (issue as { path: unknown[] }).path.join('.')
            : '';
          const message = String((issue as { message: unknown }).message);
          return path ? `${path}: ${message}` : message;
        }
        return String(issue);
      });
    }
  }
  return [String(error)];
}

/** Normalize an accepted `output` value into the internal spec. */
export function normalizeStructuredOutput(output: TStructuredOutputSchema): IStructuredOutputSpec {
  if (isZodSchema(output)) {
    return {
      name: 'structured_output',
      jsonSchema: zodToJsonSchema(output),
      validate: (value) => {
        const result = output.safeParse(value);
        if (result.success) {
          return { success: true, value: result.data };
        }
        return { success: false, issues: formatZodError(result.error) };
      },
    };
  }
  const { jsonSchema, name } = output;
  return {
    name: name ?? 'structured_output',
    jsonSchema,
    validate: (value) => {
      const issues = validateAgainstJsonSchema(jsonSchema, value, '$');
      return issues.length === 0 ? { success: true, value } : { success: false, issues };
    },
  };
}

/**
 * Validate a value against the universal JSON-schema subset (`IParameterSchema`). Covers type,
 * required, enum, items, nested properties, unions, numeric and size bounds — the full expressible
 * surface of the subset, at every level.
 *
 * This is the ONE complete walk. `parameter-validator` delegates its depth here rather
 * than keeping a second, shallower copy, and the two must therefore agree by construction.
 */
export function validateAgainstJsonSchema(
  schema: IParameterSchema,
  value: unknown,
  path: string,
): string[] {
  const issues = sizeBoundIssues(schema, value, path);
  const kind = schema.type;

  // A union node carries `anyOf` instead of `type`, so it is answered before the type switch.
  if (schema.anyOf) {
    return [...issues, ...validateAnyOf(schema.anyOf, value, path)];
  }

  switch (kind) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [`${path}: expected object, got ${describeType(value)}`];
      }
      const record = value as Record<string, unknown>;
      const required = schema.required ?? [];
      for (const key of required) {
        if (!Object.hasOwn(record, key)) {
          issues.push(`${path}.${key}: required property missing`);
        }
      }
      const properties = schema.properties ?? {};
      for (const [key, propertySchema] of Object.entries(properties)) {
        if (Object.hasOwn(record, key)) {
          issues.push(...validateAgainstJsonSchema(propertySchema, record[key], `${path}.${key}`));
        }
      }
      const additional = schema.additionalProperties;
      if (isClosed(schema)) {
        for (const key of Object.keys(record)) {
          if (!Object.hasOwn(properties, key)) {
            issues.push(`${path}.${key}: unexpected additional property`);
          }
        }
      } else if (typeof additional === 'object') {
        for (const [key, entry] of Object.entries(record)) {
          if (!Object.hasOwn(properties, key)) {
            issues.push(...validateAgainstJsonSchema(additional, entry, `${path}.${key}`));
          }
        }
      }
      return issues;
    }

    case 'array': {
      if (!Array.isArray(value)) {
        return [`${path}: expected array, got ${describeType(value)}`];
      }
      const items = schema.items;
      if (items) {
        value.forEach((entry, index) => {
          issues.push(...validateAgainstJsonSchema(items, entry, `${path}[${index}]`));
        });
      }
      return issues;
    }

    case 'string': {
      if (typeof value !== 'string') {
        return [`${path}: expected string, got ${describeType(value)}`];
      }
      issues.push(...choiceIssues(schema, value, path));
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
        issues.push(`${path}: value does not match pattern ${schema.pattern}`);
      }
      return issues;
    }

    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || Number.isNaN(value)) {
        return [`${path}: expected number, got ${describeType(value)}`];
      }
      if (kind === 'integer' && !Number.isInteger(value)) {
        issues.push(`${path}: expected integer, got non-integer number`);
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        issues.push(`${path}: value ${value} is below minimum ${schema.minimum}`);
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        issues.push(`${path}: value ${value} is above maximum ${schema.maximum}`);
      }
      return [...issues, ...choiceIssues(schema, value, path)];
    }

    case 'boolean': {
      if (typeof value !== 'boolean') {
        return [`${path}: expected boolean, got ${describeType(value)}`];
      }
      return [...issues, ...choiceIssues(schema, value, path)];
    }

    case 'null': {
      if (value !== null) {
        return [`${path}: expected null, got ${describeType(value)}`];
      }
      return issues;
    }

    default:
      return kind === undefined
        ? [`${path}: schema node declares neither a type nor anyOf`]
        : [`${path}: unsupported schema type ${String(kind)}`];
  }
}

/** How many choices an issue names, and how much of a value it repeats: enough to put the value right. */
const MAX_CHOICES_NAMED = 20;
const MAX_VALUE_CHARS = 100;

/** A value outside the node's `enum`, with the choices named so that whoever sent it can pick one. */
function choiceIssues(
  schema: IParameterSchema,
  value: string | number | boolean,
  path: string,
): string[] {
  const choices: readonly unknown[] | undefined = schema.enum;
  if (!choices || choices.includes(value)) return [];
  const named = choices.slice(0, MAX_CHOICES_NAMED).map(shown).join(', ');
  const more =
    choices.length > MAX_CHOICES_NAMED ? ` and ${choices.length - MAX_CHOICES_NAMED} more` : '';
  return [`${path}: value ${shown(value)} is not one of the allowed enum values: ${named}${more}`];
}

function shown(value: unknown): string {
  const written = JSON.stringify(value) ?? String(value);
  return written.length > MAX_VALUE_CHARS ? `${written.slice(0, MAX_VALUE_CHARS)}\u2026` : written;
}

/**
 * The bounds a value's size answers to. JSON Schema applies each pair to values of one kind and
 * ignores it for any other, so this reads the value rather than the node's `type` — which is what
 * makes a bound on a union node hold as well as one on a typed node.
 */
export function sizeBoundIssues(schema: IParameterSchema, value: unknown, path: string): string[] {
  if (typeof value === 'string') {
    if (schema.minLength === undefined && schema.maxLength === undefined) return [];
    return outOfBounds(
      [...value].length,
      ['minLength', schema.minLength],
      ['maxLength', schema.maxLength],
      path,
    );
  }
  if (Array.isArray(value)) {
    return outOfBounds(
      value.length,
      ['minItems', schema.minItems],
      ['maxItems', schema.maxItems],
      path,
    );
  }
  if (typeof value === 'object' && value !== null) {
    return outOfBounds(
      Object.keys(value).length,
      ['minProperties', schema.minProperties],
      ['maxProperties', schema.maxProperties],
      path,
    );
  }
  return [];
}

function outOfBounds(
  size: number,
  [minKeyword, min]: [string, number | undefined],
  [maxKeyword, max]: [string, number | undefined],
  path: string,
): string[] {
  const issues: string[] = [];
  if (min !== undefined && size < min) {
    issues.push(`${path}: size ${size} is below ${minKeyword} ${min}`);
  }
  if (max !== undefined && size > max) {
    issues.push(`${path}: size ${size} is above ${maxKeyword} ${max}`);
  }
  return issues;
}

/**
 * Whether an object node is closed to properties it does not declare.
 *
 * `additionalProperties` declares closure **relative to a declared `properties` set**. A node that
 * declares no `properties` declares no closure and permits any properties, exactly as JSON Schema
 * says — and exactly as every provider reads the document we forward them. A node that DOES declare
 * `properties`, including an empty `properties: {}`, is closed unless `additionalProperties` says
 * otherwise.
 *
 * This is the convention's definition at a position it was never written for, not an exception to
 * it. The rule was authored for a tool's `parameters` root, where `properties` is structurally
 * always present, so "omitted rejects extras" could only ever mean "nothing beyond the declared
 * set". A nested node can omit `properties` entirely; carrying the root's phrasing there unchanged
 * would give omitted `additionalProperties` a second meaning — "the empty object only" — that no
 * producer intends, that contradicts the schema we ship to the provider, and that is the same
 * root-versus-nested divergence this item exists to remove.
 *
 * An explicit `additionalProperties: false` closes the node either way; that is a producer saying so.
 */
function isClosed(schema: IParameterSchema): boolean {
  const additional = schema.additionalProperties;
  if (additional === false) {
    return true;
  }
  return additional === undefined && schema.properties !== undefined;
}

/**
 * A union node is satisfied by ANY member. Reporting every member's complaint would bury the real
 * one, so a failure reports the branch count and each branch's issues under its own index. A nullable
 * node is no choice to whoever sent a value of its one other kind, so that kind's issues stand alone.
 */
function validateAnyOf(members: IParameterSchema[], value: unknown, path: string): string[] {
  if (members.length === 0) {
    return [`${path}: anyOf declares no members`];
  }
  const perMember = members.map((member, index) =>
    validateAgainstJsonSchema(member, value, `${path}|anyOf[${index}]`),
  );
  if (perMember.some((memberIssues) => memberIssues.length === 0)) {
    return [];
  }
  const [only, ...others] = members.filter((member) => member.type !== 'null');
  if (only && others.length === 0 && members.length > 1 && isOfKind(only, value))
    return validateAgainstJsonSchema(only, value, path);
  return [
    `${path}: value matches none of the ${members.length} allowed shapes`,
    ...perMember.flat(),
  ];
}

function isOfKind({ type }: IParameterSchema, value: unknown): boolean {
  return (type === 'integer' ? 'number' : type) === describeType(value);
}

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Parse the model's final text into a JSON value. Tolerates a fenced
 * ```json code block wrapper (providers without native enforcement commonly
 * emit one); the parsed value is still strictly schema-validated afterwards.
 */
export function parseStructuredResponseText(
  text: string,
): { success: true; value: unknown } | { success: false; issue: string } {
  const trimmed = text.trim();
  // `[^\S\n]*\n` — not `\s*\n`: `\s` also matches `\n`, so the two overlap and an unterminated
  // fence costs O(n^2) to reject. Restricting the run to horizontal whitespace makes the newline
  // split point unique. `text` here is raw model output, so it is not trusted to be well-formed.
  const fenced = /^```(?:json)?[^\S\n]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  const candidate = fenced ? fenced[1] : trimmed;
  try {
    return { success: true, value: JSON.parse(candidate) };
  } catch (error) {
    // allow-fallback: converts JSON.parse failure into a typed failure result feeding the bounded retry loop
    return {
      success: false,
      issue: `response is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
