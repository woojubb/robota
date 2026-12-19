import {
  AbstractAIProvider,
  PERMISSIVE_TOOL_SCHEMA_PROFILE,
  STRICT_TOOL_SCHEMA_PROFILE,
  TOOL_SCHEMA_PROJECTION_MAX_DEPTH,
  TOOL_SCHEMA_PROJECTION_MAX_NODES,
  validateAgainstJsonSchema,
  type IChatOptions,
  type IParameterSchema,
  type IToolSchema,
  type IToolSchemaProjectionProfile,
  type TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { IExecutionContext } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { createAgentRunCapability, type IAgentRunRunRequest } from '../agent-run.js';
import { RobotaAgentRun } from '../robota-agent-run.js';
import { offeredParameters } from '../tool-parameters.js';

type TNode = Record<string, unknown>;

const bare = { arraysDeclareItems: true, objectsDeclareProperties: true };
/** The ways the providers constrain a tool on their wire: every one must be sent every tool. */
const PROFILES: IToolSchemaProjectionProfile[] = [
  { ...PERMISSIVE_TOOL_SCHEMA_PROFILE, providerName: 'as written' },
  { ...PERMISSIVE_TOOL_SCHEMA_PROFILE, ...bare, providerName: 'containers declared' },
  {
    ...PERMISSIVE_TOOL_SCHEMA_PROFILE,
    unknownKeywords: 'strip',
    unsupportedMembers: ['additionalProperties'],
    arraysDeclareItems: true,
    providerName: 'subset only',
  },
  { ...STRICT_TOOL_SCHEMA_PROFILE, providerName: 'strict' },
];

/** A provider with the SDK's own projection, which keeps the tools it would put on the wire. */
class WireProvider extends AbstractAIProvider {
  override readonly name = 'wire';
  override readonly version = '1';
  sent: IToolSchema[] = [];

  constructor(private readonly profile: IToolSchemaProjectionProfile) {
    super();
  }

  protected override projectionProfile() {
    return this.profile;
  }

  override async chat(
    _messages: TUniversalMessage[],
    options?: IChatOptions,
  ): Promise<TUniversalMessage> {
    this.sent = this.projectTools(options?.tools, 'a') ?? [];
    return {
      id: 'm',
      role: 'assistant',
      content: 'ok',
      state: 'complete',
      timestamp: new Date(0),
    };
  }
}

const context: IExecutionContext = {
  run: { projectId: 'p_test', runId: 'run-tools' },
  connection: async () => undefined,
  saveConnectionSecrets: async () => false,
  claimConnectionRenewal: async () => true,
  flagConnection: async () => undefined,
  spending: async () => undefined,
  report: async () => true,
};

const capability = createAgentRunCapability({ models: ['a'], defaultModel: 'a' });
const toolOf = (parameters: TNode, name = 'find') => ({ name, description: 'Find.', parameters });
const submit = (...tools: ReturnType<typeof toolOf>[]) =>
  capability.normalize(
    { input: 'x', tools },
    { projectId: 'p_test', connections: [] },
  ) as IAgentRunRunRequest;
const withField = (field: unknown): TNode => ({ type: 'object', properties: { field } });

/** What each kind of provider sends for these tools, from a submission to the wire. */
async function onTheWire(...tools: ReturnType<typeof toolOf>[]): Promise<IToolSchema[][]> {
  const request = submit(...tools);
  const sent: IToolSchema[][] = [];
  for (const profile of PROFILES) {
    const provider = new WireProvider(profile);
    await new RobotaAgentRun({ createProvider: () => provider }).execute(
      request,
      new AbortController().signal,
      context,
    );
    sent.push(provider.sent);
  }
  return sent;
}

const ANY = {
  anyOf: ['string', 'number', 'boolean', 'object', 'array', 'null'].map((type) => ({ type })),
};

/** What is taken, how it is offered, and values that show the meaning stayed. */
const TAKEN: [string, unknown, unknown, { fits?: unknown[]; not?: unknown[] }][] = [
  [
    'an enum without a type',
    { enum: ['a', 'b'], description: 'One.' },
    { description: 'One.', type: 'string', enum: ['a', 'b'] },
    { fits: ['a'], not: ['c', 1] },
  ],
  [
    'an enum of whole numbers',
    { enum: [1, 2] },
    { type: 'integer', enum: [1, 2] },
    { fits: [1], not: [3] },
  ],
  ['an enum of numbers', { enum: [1, 2.5] }, { type: 'number', enum: [1, 2.5] }, { fits: [2.5] }],
  [
    'an enum of several types',
    { enum: ['a', 1, true, null] },
    {
      anyOf: [
        { type: 'string', enum: ['a'] },
        { type: 'integer', enum: [1] },
        { type: 'boolean', enum: [true] },
        { type: 'null' },
      ],
    },
    { fits: ['a', 1, true, null], not: ['b', 2, { a: 1 }] },
  ],
  ['a const', { const: 'a' }, { type: 'string', enum: ['a'] }, { fits: ['a'], not: ['b'] }],
  ['a const of null', { const: null }, { type: 'null' }, { fits: [null], not: ['a'] }],
  [
    'a const beside its type',
    { type: 'string', const: 'a' },
    { type: 'string', enum: ['a'] },
    { fits: ['a'], not: ['b'] },
  ],
  ['a list of one type', { type: ['string'], minLength: 1 }, { type: 'string', minLength: 1 }, {}],
  [
    'a list of types, each with what speaks of it',
    {
      type: ['object', 'null'],
      description: 'Where.',
      properties: { city: { enum: ['Seoul'] } },
      required: ['city'],
    },
    {
      description: 'Where.',
      anyOf: [
        {
          type: 'object',
          properties: { city: { type: 'string', enum: ['Seoul'] } },
          required: ['city'],
        },
        { type: 'null' },
      ],
    },
    { fits: [null, { city: 'Seoul' }], not: [{}, { city: 'Busan' }, 'Seoul'] },
  ],
  [
    'a list of types with an enum',
    { type: ['string', 'null'], enum: ['a', null] },
    { anyOf: [{ type: 'string', enum: ['a'] }, { type: 'null' }] },
    { fits: ['a', null], not: ['b'] },
  ],
  [
    'a type in the list that its enum leaves out',
    { type: ['string', 'null'], enum: ['a'] },
    { type: 'string', enum: ['a'] },
    { fits: ['a'], not: [null] },
  ],
  [
    'lists and strings in one',
    { type: ['array', 'string'], items: { type: ['integer', 'null'] }, pattern: '^a' },
    {
      anyOf: [
        { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'null' }] } },
        { type: 'string', pattern: '^a' },
      ],
    },
    { fits: ['ab', [1, null]], not: ['b', ['x']] },
  ],
  ['nothing said', {}, ANY, { fits: ['a', 1, null, [1], { a: 1 }] }],
  [
    'only words said',
    { title: 'Any', description: 'D' },
    { title: 'Any', description: 'D', ...ANY },
    {},
  ],
  ['any item', { type: 'array', items: {} }, { type: 'array', items: ANY }, { fits: [['a', 1]] }],
  ['true for a schema', { type: 'array', items: true }, { type: 'array', items: ANY }, {}],
  [
    'a map of anything',
    { type: 'object', additionalProperties: {} },
    { type: 'object', additionalProperties: ANY },
    { fits: [{ a: 1 }] },
  ],
];

/** What passes as it was written: the subset itself, and constraints that stand beside a type. */
const AS_WRITTEN: [string, unknown][] = [
  ['the subset', { type: 'string', enum: ['a'], minLength: 1, default: 'a' }],
  ['a union', { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'D' }],
  ['a closed object', { type: 'object', properties: {}, additionalProperties: false }],
  ['a bare container', { type: 'array' }],
  ['further constraints', { type: 'number', exclusiveMinimum: 0, multipleOf: 2, title: 'N' }],
  ['a reference', { $ref: '#/$defs/place', description: 'Where.' }],
  ['oneOf and allOf', { oneOf: [{ type: 'string' }, { allOf: [{ type: 'number' }] }] }],
];

const REFUSED: [string, unknown, string, RegExp][] = [
  [
    'a type beside anyOf',
    { type: 'string', anyOf: [{ type: 'string' }] },
    '',
    /"type" and "anyOf".*each branch of "anyOf" its own "type"/,
  ],
  ['properties without a type', { properties: {} }, '', /"properties".*"type": "object"/],
  ['items without a type', { items: { type: 'string' } }, '', /"items".*"type": "array"/],
  ['a bound without a type', { minimum: 1, description: 'D' }, '', /"minimum".*"type": "number"/],
  ['a pattern without a type', { pattern: 'a' }, '', /"pattern".*"type": "string"/],
  ['a type there is not', { type: 'date' }, '', /"type" is "date".*string, number/],
  ['an empty list of types', { type: [] }, '', /"type"/],
  ['a list with a type there is not', { type: ['string', 'any'] }, '', /"type" is "any"/],
  ['an empty enum', { enum: [] }, '', /"enum"/],
  ['an enum of objects', { enum: [{ a: 1 }] }, '', /"enum".*text, numbers, true, false and null/],
  ['an enum no type fits', { type: ['null'], enum: ['a'] }, '', /"enum"/],
  ['an empty union', { anyOf: [] }, '', /"anyOf"/],
  [
    'a list of item schemas',
    { type: 'array', items: [{ type: 'string' }] },
    '.items',
    /one schema/,
  ],
  ['false for a schema', { type: 'array', items: false }, '.items', /false/],
  ['text for a schema', { type: 'array', items: 'string' }, '.items', /"type": "string"/],
  ['text for properties', { type: 'object', properties: 'a' }, '.properties', /object/],
  [
    'a name that is no property’s',
    { type: 'object', properties: { constructor: { type: 'string' } } },
    '.properties.constructor',
    /another name/,
  ],
  [
    'a fault below',
    { type: ['object', 'null'], properties: { a: { anyOf: [{ type: 'string' }, { items: {} }] } } },
    '.properties.a.anyOf.1',
    /"items".*"type": "array"/,
  ],
  [
    'a fault in a map',
    { type: 'object', additionalProperties: { required: ['a'] } },
    '.additionalProperties',
    /"required".*"type": "object"/,
  ],
];

const refusalOf = (...tools: ReturnType<typeof toolOf>[]): string => {
  try {
    submit(...tools);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the submission was taken');
};

describe('the parameters of a function tool', () => {
  it.each(TAKEN)('are taken with %s, and say the same', async (_name, field, offered, values) => {
    const parameters = withField(field);
    const before = structuredClone(parameters);
    expect(offeredParameters(parameters)).toEqual({ parameters: withField(offered), refused: [] });
    expect(parameters).toEqual(before);
    for (const sent of await onTheWire(toolOf(parameters))) expect(sent).toHaveLength(1);
    const { fits = [], not = [] } = values;
    const issues = (value: unknown) =>
      validateAgainstJsonSchema(offered as IParameterSchema, value, '');
    for (const value of fits) expect(issues(value), JSON.stringify(value)).toEqual([]);
    for (const value of not) expect(issues(value), JSON.stringify(value)).not.toEqual([]);
  });

  it.each(AS_WRITTEN)('are offered as written with %s', async (_name, field) => {
    const parameters = withField(field);
    expect(offeredParameters(parameters)).toEqual({ parameters, refused: [] });
    const [asWritten, ...others] = await onTheWire(toolOf(parameters));
    expect(asWritten?.[0]?.parameters).toEqual(parameters);
    for (const sent of others) expect(sent).toHaveLength(1);
  });

  it.each(REFUSED)(
    'are refused with %s, naming the tool, the place and what to write',
    (_name, field, at, says) => {
      const refusal = refusalOf(
        toolOf({ type: 'object' }, 'other'),
        toolOf(withField(field), 'find_orders'),
      );
      expect(refusal).toContain(`tools.1.parameters.properties.field${at}: tool "find_orders": `);
      expect(refusal).toMatch(says);
    },
  );

  it('are refused when the parameters themselves are a choice', () => {
    const root = { type: 'object', properties: {}, anyOf: [{ required: ['a'] }] };
    expect(refusalOf(toolOf(root))).toMatch(
      /^tools\.0\.parameters: tool "find": "type" and "anyOf"/,
    );
  });

  it('are stored as the caller sent them, so the same body is the same run', () => {
    const tools = TAKEN.map(([, field], i) => toolOf(withField(field), `tool_${i}`));
    expect(submit(...tools).tools).toEqual(tools);
    expect(submit(...tools)).toEqual(submit(...structuredClone(tools)));
  });

  it('are offered for every tool of a run, whatever each holds', async () => {
    const tools = [...TAKEN, ...AS_WRITTEN].map(([, field], i) =>
      toolOf(withField(field), `tool_${i}`),
    );
    const names = tools.map((tool) => tool.name);
    for (const sent of await onTheWire(...tools))
      expect(sent.map((tool) => tool.name)).toEqual(names);
  });

  it('are refused when they are deeper or larger than a provider is sent', async () => {
    const nested = (levels: number): TNode =>
      levels === 0 ? {} : { type: 'object', properties: { a: nested(levels - 1) } };
    let deepest = 0;
    while (offeredParameters(nested(deepest + 1)).refused.length === 0) deepest += 1;
    // One level for what stands for any value, and the one where a refusal would stand for it.
    expect(deepest).toBe(TOOL_SCHEMA_PROJECTION_MAX_DEPTH - 2);
    for (const sent of await onTheWire(toolOf(nested(deepest)))) expect(sent).toHaveLength(1);
    expect(refusalOf(toolOf(nested(deepest + 1)))).toMatch(/levels/);

    const wide = (fields: number): TNode => ({
      type: 'object',
      properties: Object.fromEntries(Array.from({ length: fields }, (_, i) => [`f${i}`, {}])),
    });
    // Each field that may hold anything is a choice of six types, and the root is one part.
    const most = Math.floor((TOOL_SCHEMA_PROJECTION_MAX_NODES - 1) / 7);
    for (const sent of await onTheWire(toolOf(wide(most)))) expect(sent).toHaveLength(1);
    expect(refusalOf(toolOf(wide(most + 1)))).toMatch(/^tools\.0\.parameters: .*parts/);
  });

  it('never reach a provider that would leave the tool out, however they are put together', () => {
    const choices: [string, unknown[]][] = [
      ['type', ['string', 'object', ['object', 'null'], ['string', 'array'], [], 'any']],
      ['enum', [['a'], [1, 'a', null], [], [{}]]],
      ['const', ['a', null]],
      ['anyOf', [[{ type: 'string' }], [{ enum: ['a'] }, {}], [{ properties: {} }], []]],
      ['properties', [{ a: {} }, { a: { enum: ['b'] } }, { constructor: {} }, []]],
      ['items', [{}, true, { minimum: 1 }]],
      ['title', ['T']],
      ['$ref', ['#/$defs/a']],
    ];
    const nodes = choices.reduce<TNode[]>(
      (made, [key, values]) => [
        ...made,
        ...made.flatMap((node) => values.map((value) => ({ ...node, [key]: value }))),
      ],
      [{}],
    );
    const places: ((node: TNode) => TNode)[] = [
      (node) => withField(node),
      (node) => withField({ type: 'array', items: node }),
      (node) => withField({ anyOf: [{ type: 'null' }, node] }),
      (node) => ({ type: 'object', additionalProperties: node }),
    ];
    const providers = PROFILES.map((profile) => new WireProvider(profile));
    const lost: string[] = [];
    let taken = 0;
    nodes.forEach((node, at) => {
      const { parameters, refused } = offeredParameters(places[at % places.length]!(node));
      if (refused.length === 0) taken += 1;
      // What is refused is offered too, with less said, for a server's tools cannot be refused.
      for (const provider of providers) {
        void provider.chat([], { tools: [toolOf(parameters) as unknown as IToolSchema] });
        if (provider.sent.length !== 1) lost.push(JSON.stringify(node));
      }
    });
    expect(lost).toEqual([]);
    expect(taken).toBeGreaterThan(1_000);
    expect(taken).toBeLessThan(nodes.length);
  });
});
