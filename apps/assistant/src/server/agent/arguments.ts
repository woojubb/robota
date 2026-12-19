/** Checks what a model gave a tool against the tool's schema, and says what is wrong so that it can be put right. */

type TSchema = Readonly<Record<string, unknown>>;
export type TChecked = { args: Record<string, unknown> } | { faults: string[] };

const NAMES: Readonly<Record<string, string>> = {
  string: 'a text',
  integer: 'a whole number',
  number: 'a number',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
  null: 'null',
};

const asSchema = (value: unknown): TSchema => (value ?? {}) as TSchema;
const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

function isOf(type: unknown, value: unknown): boolean {
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object')
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return Number.isFinite(value);
  return typeof value === type;
}

/** What is wrong with the value itself, not with what it holds. */
function fault(schema: TSchema, value: unknown): string | undefined {
  const types = listOf(schema['type']);
  if (types.length > 0 && !types.some((type) => isOf(type, value)))
    return `must be ${types.map((type) => NAMES[String(type)] ?? String(type)).join(' or ')}`;
  const choices = schema['enum'];
  if (Array.isArray(choices) && !choices.includes(value))
    return `must be one of ${choices.map((choice) => JSON.stringify(choice)).join(', ')}`;
  if (typeof value !== 'number') return undefined;
  const { minimum, maximum } = schema;
  if (typeof minimum === 'number' && value < minimum) return `must be at least ${minimum}`;
  if (typeof maximum === 'number' && value > maximum) return `must be at most ${maximum}`;
  return undefined;
}

function clean(schema: TSchema, value: unknown, path: string, faults: string[]): unknown {
  const wrong = fault(schema, value);
  if (wrong) {
    faults.push(`"${path}" ${wrong}`);
    return undefined;
  }
  if (Array.isArray(value))
    return value.map((item, at) =>
      clean(asSchema(schema['items']), item, `${path}[${at}]`, faults),
    );
  if (isOf('object', value) && schema['properties'])
    return fields(schema, value as Record<string, unknown>, `${path}.`, faults);
  return value;
}

/** The fields the schema knows. A model writes `null` for what it leaves out, so that counts as left out. */
function fields(
  schema: TSchema,
  given: Record<string, unknown>,
  path: string,
  faults: string[],
): Record<string, unknown> {
  const required = listOf(schema['required']);
  const kept: [string, unknown][] = [];
  for (const [name, part] of Object.entries(asSchema(schema['properties']))) {
    const value = Object.hasOwn(given, name) ? given[name] : undefined;
    const takesNull = listOf(asSchema(part)['type']).includes('null');
    if (value === undefined || (value === null && !takesNull)) {
      if (required.includes(name)) faults.push(`"${path}${name}" is missing`);
    } else kept.push([name, clean(asSchema(part), value, `${path}${name}`, faults)]);
  }
  return Object.fromEntries(kept);
}

export function checkArguments(schema: TSchema, given: Record<string, unknown>): TChecked {
  const faults: string[] = [];
  const args = fields(schema, given, '', faults);
  return faults.length > 0 ? { faults } : { args };
}
