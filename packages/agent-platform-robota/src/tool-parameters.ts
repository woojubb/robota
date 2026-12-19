/**
 * The arguments of a tool as a model is told of them. A provider leaves out a tool whose schema holds a
 * part with no single type, though JSON Schema allows one, and the agent then says it cannot do what the
 * tool does. So such a part is written the way every provider takes it where its meaning is certain, and
 * named where it is not. No SDK here: a gateway refuses a submission by the same rule.
 */

type TSchema = Record<string, unknown>;

/** A part that cannot be offered as it was written, and what to write instead. */
export interface IParameterRefusal {
  /** Where it stands in the parameters. */
  path: string[];
  reason: string;
}

/** What no provider is sent more of; a part that may hold anything is a choice one level below itself. */
const MAX_LEVELS = 30;
const MAX_PARTS = 2_000;

const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];
/** An integer is a number too, so it is not named beside it. */
const ANY_TYPE = TYPES.filter((type) => type !== 'integer');

const NUMBERS = ['number', 'integer'];
const KEYWORDS: [readonly string[], string[]][] = [
  [['string'], ['minLength', 'maxLength', 'pattern', 'format']],
  [NUMBERS, ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']],
  [['object'], ['properties', 'required', 'additionalProperties', 'minProperties']],
  [['object'], ['maxProperties', 'patternProperties', 'propertyNames']],
  [['array'], ['items', 'minItems', 'maxItems', 'uniqueItems', 'prefixItems', 'contains']],
];
/** The types a keyword speaks of; it says nothing of a value of another type. */
const SPEAKS_OF = new Map(
  KEYWORDS.flatMap(([types, keywords]) => keywords.map((keyword) => [keyword, types] as const)),
);
/** Keywords for a reader, which say nothing of the value. */
const FOR_READERS = new Set([
  ...['title', 'description', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly'],
  ...['$schema', '$id', '$anchor', '$comment', '$defs', 'definitions'],
]);
/** Names that mean something to every object in JavaScript, which no provider is sent. */
const NOT_A_NAME = ['__proto__', 'constructor', 'prototype'];

/**
 * The parameters as they are offered, and every part that could not be. Such a part stands there as one
 * that may hold anything, so that a tool which cannot be refused is still offered.
 */
export function offeredParameters(schema: TSchema): {
  parameters: TSchema;
  refused: IParameterRefusal[];
} {
  const refused: IParameterRefusal[] = [];
  const offered = partOf(schema, [], 0, refused);
  const tooMany = countParts(offered) > MAX_PARTS;
  if (tooMany)
    refused.push({ path: [], reason: `they have more than ${MAX_PARTS} parts; describe fewer` });
  return {
    parameters:
      !tooMany && offered.type === 'object' ? offered : { type: 'object', properties: {} },
    refused,
  };
}

function partOf(
  value: unknown,
  path: string[],
  level: number,
  refused: IParameterRefusal[],
): TSchema {
  const refuse = (reason: string, at: string[] = []): TSchema => {
    refused.push({ path: [...path, ...at], reason });
    return anything();
  };
  if (value === true) return anything();
  if (value === false) return refuse('false lets nothing in; leave the part out');
  if (!isSchema(value)) return refuse('write a schema here, such as { "type": "string" }');
  if (level > MAX_LEVELS) return refuse(`it is more than ${MAX_LEVELS} levels deep; nest it less`);

  const { type, enum: list, const: only, anyOf, ...rest } = value;
  if (anyOf !== undefined) {
    if (type !== undefined)
      return refuse(
        '"type" and "anyOf" stand side by side; give each branch of "anyOf" its own "type" and leave out the one beside it',
      );
    if (!Array.isArray(anyOf) || anyOf.length === 0)
      return refuse('"anyOf" needs a list of at least one schema');
    return withParts(value, path, level, refused, refuse);
  }
  const types = type === undefined ? undefined : [type].flat();
  const unknown = types?.find((name) => !TYPES.includes(name as string));
  if (types?.length === 0 || unknown !== undefined)
    return refuse(
      `"type" is ${JSON.stringify(unknown ?? type).slice(0, 40)}; it can be ${TYPES.slice(0, -1).join(', ')} or null`,
    );
  if (typeof type === 'string' && only === undefined)
    return withParts(value, path, level, refused, refuse);

  if (types === undefined && list === undefined && only === undefined) {
    const says = Object.keys(rest).filter((key) => !FOR_READERS.has(key));
    if (says.length === 0) return { ...rest, ...anything() };
    // A reference or a choice of another kind says what the value is in words of its own.
    if (says.some((key) => !SPEAKS_OF.has(key)))
      return withParts(value, path, level, refused, refuse);
    const [first = ''] = says;
    return refuse(
      `"${first}" stands without a type; write "type": "${SPEAKS_OF.get(first)?.[0]}" beside it`,
    );
  }

  const values = only === undefined ? list : [only];
  if (values !== undefined && (!Array.isArray(values) || values.length === 0))
    return refuse('"enum" needs a list of at least one value');
  if (values?.some((entry) => entry !== null && typeof entry === 'object'))
    return refuse('an "enum" or "const" can hold text, numbers, true, false and null only');
  const branches = (types ?? typesOf(values ?? [])).flatMap((name) => {
    const own = values?.filter((entry) => isOf(entry, name));
    if (own?.length === 0) return [];
    return [
      { type: name, ...(own && name !== 'null' ? { enum: own } : {}), ...wordsOn(rest, name) },
    ];
  });
  const [single] = branches;
  if (!single) return refuse('no value of its "enum" or "const" has its "type"');
  const outside = Object.fromEntries(Object.entries(rest).filter(([key]) => !SPEAKS_OF.has(key)));
  if (branches.length === 1)
    return withParts({ ...outside, ...single }, path, level, refused, refuse);
  return {
    ...outside,
    anyOf: branches.map((branch) => partOf(branch, path, level + 1, refused)),
  };
}

/** The schema with each schema inside it as it is offered. */
function withParts(
  schema: TSchema,
  path: string[],
  level: number,
  refused: IParameterRefusal[],
  refuse: (reason: string, at: string[]) => TSchema,
): TSchema {
  const part = (value: unknown, ...at: string[]): TSchema =>
    partOf(value, [...path, ...at], level + 1, refused);
  const { properties, items, anyOf, additionalProperties } = schema;
  const offered = { ...schema };
  if (properties !== undefined) {
    if (!isSchema(properties))
      return refuse('it needs an object with a schema for each name', ['properties']);
    const reserved = NOT_A_NAME.find((name) => Object.hasOwn(properties, name));
    if (reserved)
      return refuse('no property can have this name; give it another name', [
        'properties',
        reserved,
      ]);
    offered.properties = Object.fromEntries(
      Object.entries(properties).map(([name, value]) => [name, part(value, 'properties', name)]),
    );
  }
  if (Array.isArray(items)) return refuse('write one schema that every item fits', ['items']);
  if (items !== undefined) offered.items = part(items, 'items');
  if (Array.isArray(anyOf))
    offered.anyOf = anyOf.map((branch, at) => part(branch, 'anyOf', String(at)));
  if (additionalProperties !== undefined && typeof additionalProperties !== 'boolean')
    offered.additionalProperties = part(additionalProperties, 'additionalProperties');
  return offered;
}

const anything = (): TSchema => ({ anyOf: ANY_TYPE.map((type) => ({ type })) });

const isSchema = (value: unknown): value is TSchema =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** What a schema says of values of one type. */
const wordsOn = (schema: TSchema, type: unknown): TSchema =>
  Object.fromEntries(
    Object.entries(schema).filter(([key]) => SPEAKS_OF.get(key)?.includes(type as string)),
  );

const isOf = (value: unknown, type: unknown): boolean => {
  if (type === 'null') return value === null;
  if (type === 'integer') return Number.isInteger(value);
  return typeof value === type;
};

/** The types of some values, each once and in their order. */
function typesOf(values: unknown[]): string[] {
  const numbers = values.filter((value) => typeof value === 'number');
  const number = numbers.every(Number.isInteger) ? 'integer' : 'number';
  return [
    ...new Set(
      values.map((value) => {
        if (value === null) return 'null';
        return typeof value === 'number' ? number : typeof value;
      }),
    ),
  ];
}

/** How many schemas a schema is made of, itself included. */
function countParts(schema: unknown): number {
  if (!isSchema(schema)) return 0;
  const { properties, items, anyOf, additionalProperties } = schema;
  const inside = [
    ...(isSchema(properties) ? Object.values(properties) : []),
    ...(Array.isArray(anyOf) ? anyOf : []),
    items,
    additionalProperties,
  ];
  return inside.reduce<number>((sum, part) => sum + countParts(part), 1);
}
