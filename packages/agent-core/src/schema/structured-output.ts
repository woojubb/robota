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

/** A value as the author of its schema meant it, and what is still wrong with it. */
export interface ISettledValue {
  /** The value without what it only seems to have: the very same, never a copy, where that is nothing. */
  value: unknown;
  /** Each with its place; empty where the value fits. */
  issues: string[];
}

/** What is kept while one value is walked. */
interface IWalk {
  issues: string[];
  /** Whether a null that stands for nothing is left out, or is an issue like any other wrong value. */
  omitsNull: boolean;
  /** One for each node that a value is held against and for each issue. Below zero the walk is given up. */
  stepsLeft: number;
}

/** What is only counted or compared weighs this much less than a step. */
const LIGHT = 50;

/**
 * Validate a value against the universal JSON-schema subset (`IParameterSchema`). Covers type,
 * required, enum, items, nested properties, unions, numeric and size bounds — the full expressible
 * surface of the subset, at every level.
 */
export function validateAgainstJsonSchema(
  schema: IParameterSchema,
  value: unknown,
  path: string,
): string[] {
  const walk: IWalk = { issues: [], omitsNull: false, stepsLeft: Infinity };
  settle(schema, value, path, walk);
  return walk.issues;
}

/**
 * The same judgement of what a model wrote, with the value as it was meant. A model writes `null` for what
 * it leaves out, and a provider whose wire has no optional property makes it do so (`closeObjectSchemas`,
 * `optionalAsNullable`). Read against the schema its author wrote, such a property is absent: refusing it
 * would refuse every call the strict wire produces, and handing the null on would give a tool a value its
 * schema never allowed. So a declared property that is null, not required and not null by its schema is
 * left out, at every depth.
 */
export function settleAgainstJsonSchema(
  schema: IParameterSchema,
  value: unknown,
  path: string,
): ISettledValue {
  const walk: IWalk = { issues: [], omitsNull: true, stepsLeft: Infinity };
  return { value: settle(schema, value, path, walk), issues: walk.issues };
}

/** As `settleAgainstJsonSchema`, for one who judges what strangers wrote, schemas included: past `maxSteps` there is no answer. */
export function settleWithinSteps(
  schema: IParameterSchema,
  value: unknown,
  path: string,
  maxSteps: number,
): ISettledValue | undefined {
  const walk: IWalk = { issues: [], omitsNull: true, stepsLeft: maxSteps };
  const settled = settle(schema, value, path, walk);
  return walk.stepsLeft < 0 ? undefined : { value: settled, issues: walk.issues };
}

/**
 * This is the ONE complete walk. `parameter-validator` delegates its depth here rather than keeping a
 * second, shallower copy, and the two must therefore agree by construction. It holds a value against each
 * node once: whoever needs both the value and its issues takes them from the same pass, because a second
 * one at every level would double the work with each.
 */
function settle(schema: IParameterSchema, value: unknown, path: string, walk: IWalk): unknown {
  // Asked before the weight too, which is work of its own once for every entry that is left.
  if (walk.stepsLeft < 0) return value;
  walk.stepsLeft -= 1 + weightOf(schema, value) / LIGHT;
  if (walk.stepsLeft < 0) return value;
  // A union node carries `anyOf` instead of `type`, so it is answered before the type is.
  const problem = schema.anyOf ? undefined : kindProblem(schema.type, value);
  if (problem) {
    note(walk, `${path}: ${problem}`);
    return value;
  }
  let settled = value;
  if (schema.anyOf) settled = settleByMember(schema.anyOf, value, path, walk);
  else if (Array.isArray(value)) settled = settleArray(schema, value, path, walk);
  else if (isRecord(value)) settled = settleObject(schema, value, path, walk);
  for (const issue of sizeBoundIssues(schema, settled, path)) note(walk, issue);
  if (!schema.anyOf) noteScalarIssues(schema, value, path, walk);
  return settled;
}

function note(walk: IWalk, issue: string): void {
  walk.issues.push(issue);
  walk.stepsLeft -= 1;
}

/** How much there is to count and to compare at a node, beside what is walked. */
function weightOf(schema: IParameterSchema, value: unknown): number {
  if (typeof value === 'string') return value.length + (schema.enum?.length ?? 0);
  if (!isRecord(value) || schema.anyOf) return schema.enum?.length ?? 0;
  const { required = [], properties = {} } = schema;
  return required.length + Object.keys(properties).length + Object.keys(value).length;
}

const KINDS = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function kindProblem(type: IParameterSchema['type'], value: unknown): string | undefined {
  if (type === undefined) return 'schema node declares neither a type nor anyOf';
  if (!KINDS.has(type)) return `unsupported schema type ${String(type)}`;
  if (isOfKind({ type }, value) && !Number.isNaN(value)) return undefined;
  return `expected ${type === 'integer' ? 'number' : type}, got ${describeType(value)}`;
}

function settleArray(
  { items }: IParameterSchema,
  value: unknown[],
  path: string,
  walk: IWalk,
): unknown[] {
  if (!items) return value;
  const settled = value.map((entry, index) => settle(items, entry, `${path}[${index}]`, walk));
  return settled.every((entry, index) => Object.is(entry, value[index])) ? value : settled;
}

function settleObject(
  schema: IParameterSchema,
  value: Record<string, unknown>,
  path: string,
  walk: IWalk,
): Record<string, unknown> {
  const { properties = {}, additionalProperties } = schema;
  const required = new Set(schema.required);
  for (const name of required)
    if (!Object.hasOwn(value, name)) note(walk, `${within(path, name)}: required property missing`);

  const settled = new Map(Object.entries(value));
  let isSame = true;
  for (const [name, part] of Object.entries(properties)) {
    if (!settled.has(name)) continue;
    const given = settled.get(name);
    const before = walk.issues.length;
    const kept = settle(part, given, within(path, name), walk);
    const isAbsent = walk.omitsNull && given === null && !required.has(name);
    if (isAbsent && walk.issues.length > before) {
      walk.issues.length = before;
      settled.delete(name);
    } else settled.set(name, kept);
    isSame &&= settled.has(name) && Object.is(kept, given);
  }
  for (const [name, given] of Object.entries(value)) {
    if (Object.hasOwn(properties, name)) continue;
    if (isClosed(schema)) note(walk, `${within(path, name)}: unexpected additional property`);
    if (typeof additionalProperties !== 'object') continue;
    const kept = settle(additionalProperties, given, within(path, name), walk);
    settled.set(name, kept);
    isSame &&= Object.is(kept, given);
  }
  // `Object.fromEntries` keeps every name an own property, `__proto__` too.
  return isSame ? value : Object.fromEntries(settled);
}

/**
 * A union node is satisfied by ANY member. One that takes the value as it is comes before one that takes it
 * only without a null, which the other means. Reporting every member's complaint would bury the real one,
 * so a failure reports the branch count and each branch's issues under its own index. A nullable node is no
 * choice to whoever sent a value of its one other kind, so that kind's issues stand alone.
 */
function settleByMember(
  members: IParameterSchema[],
  value: unknown,
  path: string,
  walk: IWalk,
): unknown {
  if (members.length === 0) {
    note(walk, `${path}: anyOf declares no members`);
    return value;
  }
  const only = besideNull(members);
  if (only && isOfKind(only, value)) return settle(only, value, path, walk);
  const start = walk.issues.length;
  note(walk, `${path}: value matches none of the ${members.length} allowed shapes`);
  let fitting: { value: unknown } | undefined;
  for (const [index, member] of members.entries()) {
    const before = walk.issues.length;
    const kept = settle(member, value, `${path}|anyOf[${index}]`, walk);
    if (walk.issues.length > before) continue;
    if (kept === value) {
      fitting = { value };
      break;
    }
    fitting ??= { value: kept };
  }
  if (fitting) walk.issues.length = start;
  return fitting ? fitting.value : value;
}

/** The one other member of a node that is a kind of value or null. */
function besideNull(members: IParameterSchema[]): IParameterSchema | undefined {
  const [one, other, ...more] = members;
  if (!one || !other || more.length > 0) return undefined;
  if (one.type === 'null') return other;
  return other.type === 'null' ? one : undefined;
}

/** What is wrong with a text, a number or a flag of the right kind. */
function noteScalarIssues(
  schema: IParameterSchema,
  value: unknown,
  path: string,
  walk: IWalk,
): void {
  if (typeof value === 'number') {
    const { type, minimum, maximum } = schema;
    if (type === 'integer' && !Number.isInteger(value))
      note(walk, `${path}: expected integer, got non-integer number`);
    if (minimum !== undefined && value < minimum)
      note(walk, `${path}: value ${value} is below minimum ${minimum}`);
    if (maximum !== undefined && value > maximum)
      note(walk, `${path}: value ${value} is above maximum ${maximum}`);
  }
  noteChoice(schema, value, path, walk);
  if (typeof value === 'string' && schema.pattern && !new RegExp(schema.pattern).test(value))
    note(walk, `${path}: value does not match pattern ${schema.pattern}`);
}

/** How many choices an issue names, and how much of a name or value it repeats: enough to put it right. */
const MAX_CHOICES_NAMED = 20;
const MAX_NAME_CHARS = 60;
const MAX_VALUE_CHARS = 100;

const shortened = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most)}\u2026` : text;

const within = (path: string, name: string): string => `${path}.${shortened(name, MAX_NAME_CHARS)}`;

/** A value outside the node's `enum`, with the choices named so that whoever sent it can pick one. */
function noteChoice(schema: IParameterSchema, value: unknown, path: string, walk: IWalk): void {
  if (value === null || typeof value === 'object') return;
  const choices: readonly unknown[] | undefined = schema.enum;
  if (!choices || choices.includes(value)) return;
  const named = choices.slice(0, MAX_CHOICES_NAMED).map(shown);
  const more = choices.length > named.length ? ` and ${choices.length - named.length} more` : '';
  walk.stepsLeft -= named.length;
  note(
    walk,
    `${path}: value ${shown(value)} is not one of the allowed enum values: ${named.join(', ')}${more}`,
  );
}

function shown(value: unknown): string {
  const part = typeof value === 'string' ? value.slice(0, MAX_VALUE_CHARS + 1) : value;
  return shortened(JSON.stringify(part) ?? String(part), MAX_VALUE_CHARS);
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
