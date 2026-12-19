/**
 * A value without the properties it only seems to have.
 *
 * A model writes `null` for what it leaves out, and a provider whose wire has no optional property makes
 * it do so (`closeObjectSchemas`, `optionalAsNullable`). Read against the schema its author wrote, such a
 * property is absent: refusing it would refuse every call the strict wire produces, and handing the null
 * on would give a tool a value its schema never allowed.
 */

import { validateAgainstJsonSchema } from './structured-output';

import type { IParameterSchema } from '../interfaces/tool-schema';

export interface IOmitAbsentOptions {
  /**
   * Also leave out what an object node does not declare, where it declares properties and says nothing of
   * others. By the subset's convention such a node is closed, so without this they stay, to be refused.
   */
  undeclared?: boolean;
}

/**
 * The value with every property left out that is `null`, not required, and may not be null by its schema,
 * at every depth. A value that leaves nothing out is returned itself, never a copy.
 */
export function omitAbsentProperties(
  schema: IParameterSchema,
  value: unknown,
  options: IOmitAbsentOptions = {},
): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (schema.anyOf) return omitByMember(schema.anyOf, value, options);
  if (Array.isArray(value)) {
    const { items } = schema;
    if (schema.type !== 'array' || !items) return value;
    const kept = value.map((entry) => omitAbsentProperties(items, entry, options));
    return kept.some((entry, index) => entry !== value[index]) ? kept : value;
  }
  if (schema.type !== 'object') return value;

  const { properties = {}, required = [], additionalProperties } = schema;
  const given = Object.entries(value);
  const kept = given.flatMap(([name, entry]): [string, unknown][] => {
    const declared = Object.hasOwn(properties, name) ? properties[name] : undefined;
    if (declared) {
      if (entry === null && !required.includes(name) && !isValid(declared, null)) return [];
      return [[name, omitAbsentProperties(declared, entry, options)]];
    }
    if (typeof additionalProperties === 'object')
      return [[name, omitAbsentProperties(additionalProperties, entry, options)]];
    const isUnspoken = schema.properties !== undefined && additionalProperties === undefined;
    return options.undeclared && isUnspoken ? [] : [[name, entry]];
  });
  const isSame =
    kept.length === given.length && kept.every(([, entry], index) => entry === given[index]?.[1]);
  // `Object.fromEntries` keeps every name an own property, `__proto__` too.
  return isSame ? value : Object.fromEntries(kept);
}

/**
 * Read by the member the value is of. One that takes it without leaving anything undeclared out comes
 * before one that takes it only so, since the latter would lose what another member declares.
 */
function omitByMember(
  members: readonly IParameterSchema[],
  value: object,
  options: IOmitAbsentOptions,
): unknown {
  for (const how of options.undeclared ? [{}, options] : [options])
    for (const member of members) {
      const kept = omitAbsentProperties(member, value, how);
      if (isValid(member, kept)) return kept;
    }
  const kind = Array.isArray(value) ? 'array' : 'object';
  const [only, ...others] = members.filter((member) => member.type === kind);
  return only && others.length === 0 ? omitAbsentProperties(only, value, options) : value;
}

const isValid = (schema: IParameterSchema, value: unknown): boolean =>
  validateAgainstJsonSchema(schema, value, '').length === 0;
