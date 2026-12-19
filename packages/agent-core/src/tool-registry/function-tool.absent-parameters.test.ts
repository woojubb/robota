import { describe, expect, it } from 'vitest';

import { FunctionTool } from './function-tool';
import { projectToolSchema, STRICT_TOOL_SCHEMA_PROFILE } from '../schema/project-tool-schema';
import { validateAgainstJsonSchema } from '../schema/structured-output';

import type { IToolSchema } from '../interfaces/provider';
import type { IToolExecutionContext, TToolParameters } from '../interfaces/tool';

const schema: IToolSchema = {
  name: 'add_entry',
  description: 'Adds.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      note: { type: 'string' },
      ends: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      place: {
        type: 'object',
        properties: { city: { type: 'string' }, street: { type: 'string' } },
        required: ['city'],
      },
    },
    required: ['title'],
  },
};
/** What a strict provider makes a model write: every property, with null for the ones left out. */
const strict: TToolParameters = {
  title: 'x',
  note: null,
  ends: null,
  place: { city: 'Seoul', street: null },
};
const meant = { title: 'x', ends: null, place: { city: 'Seoul' } };

describe('a call in which a model writes null for what it leaves out', () => {
  it('is what a strict provider has it write', () => {
    const { tool } = projectToolSchema(schema, {
      ...STRICT_TOOL_SCHEMA_PROFILE,
      providerName: 'strict',
    });
    expect(validateAgainstJsonSchema(tool.parameters, strict, '$')).toEqual([]);
    expect(validateAgainstJsonSchema(tool.parameters, meant, '$')).not.toEqual([]);
  });

  it('reaches the tool without those parameters, also in its context', async () => {
    const seen: unknown[] = [];
    const context = { toolName: 'add_entry', parameters: strict } as IToolExecutionContext;
    const tool = new FunctionTool(schema, async (given, within) => {
      seen.push(given, within?.parameters);
      return 'ok';
    });
    expect(tool.validate(strict)).toBe(true);
    expect(tool.validateParameters(strict)).toEqual({ isValid: true, errors: [] });
    await expect(tool.execute(strict, context)).resolves.toMatchObject({ success: true });
    expect(seen).toEqual([meant, meant]);
    expect(context.parameters).toBe(strict);
  });

  it('is refused for a null that stands for a parameter the tool needs', async () => {
    const tool = new FunctionTool(schema, async () => 'ok');
    await expect(tool.execute({ title: null })).rejects.toThrow(
      'Parameter "title" must be a string, got null',
    );
  });

  it('hands over the very parameters it was given when nothing is left out', async () => {
    const given = { title: 'x' };
    const tool = new FunctionTool(schema, async (parameters) => parameters === given);
    expect((await tool.execute(given)).data).toBe(true);
  });
});
