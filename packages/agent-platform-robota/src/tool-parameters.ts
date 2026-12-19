/**
 * The arguments of a tool as a model is told of them. A provider leaves out a tool whose schema holds a
 * part with no single type, though JSON Schema allows one, and the agent then says it cannot do what the
 * tool does. So such a part is written the way every provider takes it where its meaning is certain, and
 * named where it is not. No SDK here: a gateway refuses a submission by the same rule.
 */

type TSchema = Record<string, unknown>;

/** A part that cannot be offered as it was written. */
export interface IParameterRefusal {
  /** Where it stands in the parameters, with long names shortened; empty for the whole. */
  path: string;
  /** What is wrong, and what to write instead. */
  reason: string;
  /** What the offered parameters leave out for it; absent where nothing is lost. */
  leftOut?: string;
}

/** What no provider is sent more of; a part that may hold anything is a choice one level below itself. */
const MAX_LEVELS = 30;
const MAX_PARTS = 2_000;
/** How deep what is handed on unread may be, such as definitions. */
const MAX_DEPTH = 100;
const MAX_NAME_CHARS = 40;
const MAX_PATH_CHARS = 200;

const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];
/** An integer is a number too, so it is not named beside it. */
const ANY_TYPE = TYPES.filter((type) => type !== 'integer');

/** The keywords that speak of one type only, and say nothing of a value of another. */
const KEYWORDS: [string[], string[]][] = [
  [['string'], ['minLength', 'maxLength', 'pattern', 'format']],
  [
    ['number', 'integer'],
    ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'],
  ],
  [['object'], ['properties', 'required', 'additionalProperties', 'minProperties']],
  [['object'], ['maxProperties', 'patternProperties', 'propertyNames']],
  [['array'], ['items', 'minItems', 'maxItems', 'uniqueItems', 'prefixItems', 'contains']],
];
const SPEAKS_OF = new Map(
  KEYWORDS.flatMap(([types, keywords]) => keywords.map((keyword) => [keyword, types] as const)),
);
/** Keywords for a reader, which say nothing of the value. */
const FOR_READERS = new Set([
  ...['title', 'description', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly'],
  ...['$schema', '$id', '$anchor', '$comment', '$defs', 'definitions'],
]);
const OF_A_NODE = new Set(['type', 'enum', 'const', 'anyOf']);
/** Whether a keyword may say more of a value than is read here, as a reference or `allOf` does. */
export const speaksOfMore = (keyword: string): boolean =>
  !SPEAKS_OF.has(keyword) && !FOR_READERS.has(keyword) && !OF_A_NODE.has(keyword);
/** Keywords that hold values, where nothing is a schema or refers to one. */
const DATA = new Set(['default', 'examples', 'enum', 'const']);
/** Keywords that hold a schema for each of some names, which may read like any keyword. */
const BY_NAME = new Set([
  ...['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'],
]);
/** Names that mean something to every object in JavaScript, which no provider is sent. */
const NOT_A_NAME = new Set(['__proto__', 'constructor', 'prototype']);

/** What is kept while one schema is walked. */
interface IWalk {
  root: TSchema;
  refused: IParameterRefusal[];
  /** The parts made so far. It is counted before one is made, so the bound holds the walk itself. */
  parts: number;
  isFull: boolean;
}

interface IPlace {
  path: string[];
  level: number;
  walk: IWalk;
}

/**
 * The parameters as they are offered, and every part that could not be. Only what is at fault is left
 * out, so that a tool which cannot be refused is still offered with the rest.
 */
export function offeredParameters(schema: TSchema): {
  parameters: TSchema;
  refused: IParameterRefusal[];
} {
  const walk: IWalk = { root: schema, refused: [], parts: 0, isFull: false };
  const place: IPlace = { path: [], level: 0, walk };
  const parameters = partOf(referring(schema, place), place);
  return { parameters: parameters ?? { type: 'object', properties: {} }, refused: walk.refused };
}

/** Notes a fault at a place, and what is left out for it: what is at fault, or null for nothing. */
function fault(
  { path, walk }: IPlace,
  reason: string,
  at: string[] = [],
  leftOut: string[] | null = at,
): void {
  walk.refused.push({
    path: shown([...path, ...at]),
    reason,
    ...(leftOut ? { leftOut: shown([...path, ...leftOut]) } : {}),
  });
}

/** Whether there is room for some parts more. The first time there is none is noted. */
function hasRoom({ walk }: IPlace, parts: number): boolean {
  if (!walk.isFull && walk.parts + parts <= MAX_PARTS) {
    walk.parts += parts;
    return true;
  }
  if (!walk.isFull)
    walk.refused.push({
      path: '',
      reason: `they have more than ${MAX_PARTS} parts; describe fewer`,
      leftOut: `what follows the first ${MAX_PARTS} parts`,
    });
  walk.isFull = true;
  return false;
}

const within = ({ path, level, walk }: IPlace, ...at: string[]): IPlace => ({
  path: [...path, ...at],
  level: level + 1,
  walk,
});

/** A copy without references to what the schema does not hold, wherever a schema stands. */
function referring(value: unknown, place: IPlace, isByName = false): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (place.path.length > MAX_DEPTH) {
    fault(place, 'it is nested too deep; nest it less');
    return {};
  }
  if (Array.isArray(value))
    return value.map((entry, at) => referring(entry, within(place, String(at))));
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => {
      if (isByName) return [[key, referring(entry, within(place, key))]];
      if (DATA.has(key)) return [[key, entry]];
      if (key !== '$ref' || typeof entry !== 'string' || isDefined(place.walk.root, entry))
        return [[key, referring(entry, within(place, key), BY_NAME.has(key))]];
      fault(
        place,
        '"$ref" names nothing that stands in these parameters; put the definition under "$defs" and name it as "#/$defs/name"',
        [],
        ['$ref'],
      );
      return [];
    }),
  );
}

/** Whether a reference such as `#/$defs/place` names something in the schema. */
function isDefined(root: TSchema, reference: string): boolean {
  const [start, ...names] = reference.split('/');
  if (start !== '#') return false;
  let found: unknown = root;
  for (const name of names) {
    const key = unescaped(name);
    if (found === null || typeof found !== 'object' || !Object.hasOwn(found, key)) return false;
    found = (found as TSchema)[key];
  }
  return true;
}

function unescaped(name: string): string {
  try {
    return decodeURIComponent(name).replaceAll('~1', '/').replaceAll('~0', '~');
  } catch {
    return name;
  }
}

/** One part as it is offered; none where nothing of it can be, or there is no room left. */
function partOf(value: unknown, place: IPlace): TSchema | undefined {
  if (value === true) return anything({}, place);
  if (value === false) {
    fault(place, 'false lets nothing in; leave the part out');
    return undefined;
  }
  if (!isSchema(value)) {
    fault(place, 'write a schema here, such as { "type": "string" }');
    return anything({}, place);
  }
  if (place.level > MAX_LEVELS) {
    fault(place, `it is more than ${MAX_LEVELS} levels deep; nest it less`);
    return anything(
      only(value, (key) => FOR_READERS.has(key)),
      place,
    );
  }
  const { schema, types, values } = mended(value, place);
  if (schema.anyOf !== undefined) return withParts(schema, place);
  if (types && !('const' in schema) && typeof schema.type === 'string')
    return withParts(schema, place);
  const keywords = Object.keys(schema).filter((key) => !FOR_READERS.has(key));
  if (!types && !values) {
    if (keywords.length === 0) return anything(schema, place);
    // A reference or a choice of another kind says what the value is in words of its own.
    if (keywords.some((key) => !SPEAKS_OF.has(key))) return withParts(schema, place);
    const spoken = keywords.map((key) => SPEAKS_OF.get(key)?.[0] ?? '');
    fault(
      place,
      `"${keywords[0]}" stands without a type; write "type": "${spoken[0]}" beside it`,
      [],
      null,
    );
    return byType(schema, [...new Set(spoken)], undefined, place);
  }
  return byType(schema, types ?? typesOf(values ?? []), values, place);
}

/** A schema of several types, or with its values, as one branch for each type. */
function byType(
  { type: _type, enum: _enum, const: _const, ...rest }: TSchema,
  types: string[],
  values: unknown[] | undefined,
  place: IPlace,
): TSchema | undefined {
  const outside = only(rest, (key) => !SPEAKS_OF.has(key));
  const branches = types.flatMap((type) => {
    const own = values?.filter((entry) => isOf(entry, type));
    if (own?.length === 0) return [];
    const spoken = only(rest, (key) => SPEAKS_OF.get(key)?.includes(type) === true);
    return [{ type, ...(own && type !== 'null' ? { enum: own } : {}), ...spoken }];
  });
  const [single] = branches;
  if (branches.length === 1) return withParts({ ...outside, ...single }, place);
  if (!hasRoom(place, 1)) return undefined;
  const below = { ...place, level: place.level + 1 };
  const anyOf = branches.flatMap((branch) => partOf(branch, below) ?? []);
  return anyOf.length > 0 ? { ...outside, anyOf } : undefined;
}

/**
 * The schema without the keywords that say nothing true of any value or that no provider takes, the types
 * it names, each once, and the values it lists.
 */
function mended(
  given: TSchema,
  place: IPlace,
): { schema: TSchema; types?: string[] | undefined; values?: unknown[] | undefined } {
  const schema = { ...given };
  const drop = (keyword: string, reason: string, at: string[] = []): void => {
    fault(place, reason, at, [keyword]);
    delete schema[keyword];
  };
  const { required, properties, items, enum: list, const: single } = given;
  if (required !== undefined && !isListOf(required, 'string'))
    drop('required', '"required" needs a list of names');
  if (properties !== undefined && !isSchema(properties))
    drop('properties', 'it needs an object with a schema for each name', ['properties']);
  if (Array.isArray(items)) drop('items', 'write one schema that every item fits', ['items']);
  if (list !== undefined && (!Array.isArray(list) || list.length === 0))
    drop('enum', '"enum" needs a list of at least one value');

  const types = mendedTypes(schema, drop);
  if (schema.anyOf !== undefined) {
    if (types)
      drop(
        'anyOf',
        '"type" and "anyOf" stand side by side; give each branch of "anyOf" its own "type" and leave out the one beside it',
      );
    else if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0)
      drop('anyOf', '"anyOf" needs a list of at least one schema');
  }

  const keyword = single === undefined ? 'enum' : 'const';
  const values = keyword === 'const' ? [single] : (schema.enum as unknown[] | undefined);
  // Beside one type an enum is sent as it stands, whatever it lists.
  if (!values || (keyword === 'enum' && typeof schema.type === 'string')) return { schema, types };
  if (values.some((entry) => entry !== null && typeof entry === 'object'))
    drop(keyword, 'an "enum" or "const" can hold text, numbers, true, false and null only');
  else if (types && !values.some((entry) => types.some((type) => isOf(entry, type))))
    drop(keyword, 'no value of its "enum" or "const" has its "type"');
  else return { schema, types, values };
  return { schema, types };
}

/** The types a schema names, each once; none where it names none there is. */
function mendedTypes(
  schema: TSchema,
  drop: (keyword: string, reason: string) => void,
): string[] | undefined {
  const { type } = schema;
  if (type === undefined) return undefined;
  const named = [...new Set(Array.isArray(type) ? type : [type])] as string[];
  const known = named.filter((name) => TYPES.includes(name));
  if (known.length < named.length || known.length === 0) {
    const unknown = named.find((name) => !TYPES.includes(name)) ?? type;
    drop(
      'type',
      `"type" is ${shortened(JSON.stringify(unknown))}; it can be ${TYPES.slice(0, -1).join(', ')} or null`,
    );
    if (known.length === 0) return undefined;
  }
  // Every integer is a number, so beside it the integer says nothing.
  const types = known.includes('number') ? known.filter((name) => name !== 'integer') : known;
  if (Array.isArray(type)) schema.type = types;
  return types;
}

/** The schema with each schema inside it as it is offered. */
function withParts(schema: TSchema, place: IPlace): TSchema | undefined {
  if (!hasRoom(place, 1)) return undefined;
  const offered = { ...schema };
  const put = (keyword: string, part: unknown): void => {
    if (part === undefined) delete offered[keyword];
    else offered[keyword] = part;
  };
  const { properties, items, anyOf, additionalProperties } = schema;
  if (isSchema(properties)) {
    const named = propertiesOf(properties, place);
    put('properties', named);
    if (Array.isArray(schema.required))
      put(
        'required',
        schema.required.filter(
          (name) => !Object.hasOwn(properties, name) || Object.hasOwn(named, name),
        ),
      );
  }
  if (items !== undefined) put('items', partOf(items, within(place, 'items')));
  if (Array.isArray(anyOf)) {
    const branches = anyOf.flatMap(
      (branch, at) => partOf(branch, within(place, 'anyOf', String(at))) ?? [],
    );
    if (branches.length === 0) return undefined;
    put('anyOf', branches);
  }
  if (additionalProperties !== undefined && typeof additionalProperties !== 'boolean')
    put(
      'additionalProperties',
      partOf(additionalProperties, within(place, 'additionalProperties')),
    );
  return offered;
}

function propertiesOf(properties: TSchema, place: IPlace): TSchema {
  const named: [string, TSchema][] = [];
  for (const name of Object.keys(properties)) {
    if (place.walk.isFull) break;
    if (NOT_A_NAME.has(name)) {
      fault(place, 'no property can have this name; give it another name', ['properties', name]);
      continue;
    }
    const part = partOf(properties[name], within(place, 'properties', name));
    if (part) named.push([name, part]);
  }
  return Object.fromEntries(named);
}

/** A part that may hold anything, with what is said of it. */
const anything = (words: TSchema, place: IPlace): TSchema | undefined =>
  hasRoom(place, 1 + ANY_TYPE.length)
    ? { ...words, anyOf: ANY_TYPE.map((type) => ({ type })) }
    : undefined;

const isSchema = (value: unknown): value is TSchema =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isListOf = (value: unknown, type: string): boolean =>
  Array.isArray(value) && value.every((entry) => typeof entry === type);

/** The keywords of a schema that fit. */
const only = (schema: TSchema, fits: (keyword: string) => boolean): TSchema =>
  Object.fromEntries(Object.entries(schema).filter(([keyword]) => fits(keyword)));

const isOf = (value: unknown, type: string): boolean => {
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

const shortened = (text: string): string =>
  text.length > MAX_NAME_CHARS ? `${text.slice(0, MAX_NAME_CHARS)}\u2026` : text;

/** A place in words short enough for a refusal: both of its ends, where it is long. */
function shown(path: string[]): string {
  const whole = path.map(shortened).join('.');
  const half = MAX_PATH_CHARS / 2;
  return whole.length > MAX_PATH_CHARS
    ? `${whole.slice(0, half)}\u2026${whole.slice(-half)}`
    : whole;
}
