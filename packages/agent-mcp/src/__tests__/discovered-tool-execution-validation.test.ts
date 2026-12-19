/**
 * A strict provider's wire schema makes optional properties nullable. The discovered tool interprets
 * such a null against the original schema before validation and dispatch, just as a function tool does.
 */
import {
  STRICT_TOOL_SCHEMA_PROFILE,
  projectToolSchema,
  validateAgainstJsonSchema,
} from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';

import { buildCatalog } from '../catalog/build.js';
import { createDiscoveredTool } from '../catalog/discovered-tool.js';

import type { IMCPCatalogToolEntry, IMCPDiscovery } from '../catalog/types.js';
import type { IMCPToolCallResult } from '../client/session.js';
import type { IParameterSchema } from '@robota-sdk/agent-core';

function okResult(): IMCPToolCallResult {
  return { content: [{ type: 'text', text: 'ran' }], isError: false };
}

function invokerReturning(): { callTool(): Promise<IMCPToolCallResult> } {
  return { callTool: async () => okResult() };
}

/** Builds one catalog tool entry the way `buildCatalog` produces it in production. */
function buildEntryFor(toolName: string, inputSchema: IParameterSchema): IMCPCatalogToolEntry {
  const discovery: IMCPDiscovery = {
    identity: {
      serverId: 'srv',
      serverName: 'srv',
      serverVersion: '1.0.0',
      protocolVersion: '2025-06-18',
    },
    tools: {
      state: { kind: 'supported', count: 1, listChanged: false },
      items: [{ name: toolName, inputSchema }],
      pages: 1,
    },
    prompts: { state: { kind: 'unsupported' }, items: [], pages: 0 },
    resources: { state: { kind: 'unsupported' }, items: [], pages: 0 },
  };

  const catalog = buildCatalog([
    { serverId: 'srv', origin: 'test-fixture', transport: 'streamable-http', discovery },
  ]);
  const entry = [...catalog.adopted, ...catalog.adapted].find((e) => e.kind === 'tool');
  if (!entry || entry.kind !== 'tool') {
    throw new Error('fixture setup failed: expected exactly one tool entry');
  }
  return entry;
}

/** An optional, non-nullable `string` property — declared merely optional, not `anyOf`-nullable. */
const SCHEMA_WITH_OPTIONAL_STRING: IParameterSchema = {
  type: 'object',
  properties: {
    prop: { type: 'string' },
  },
  required: [],
};

describe('discovered tool arguments from a strict provider', () => {
  const entry = buildEntryFor('optional_string', SCHEMA_WITH_OPTIONAL_STRING);
  const tool = createDiscoveredTool(entry, invokerReturning());

  it('treats { prop: null } as absent against the narrowed original schema', () => {
    const result = tool.validateParameters({ prop: null } as never);
    expect(result).toEqual({ isValid: true, errors: [] });
  });

  it('accepts the same shape without the property, and with a real string', () => {
    expect(tool.validateParameters({} as never)).toEqual({ isValid: true, errors: [] });
    expect(tool.validateParameters({ prop: 'ok' } as never)).toEqual({
      isValid: true,
      errors: [],
    });
  });

  it('takes the projected null but omits it before calling the server', async () => {
    const projection = projectToolSchema(tool.schema, {
      ...STRICT_TOOL_SCHEMA_PROFILE,
      providerName: 'test-strict-provider',
    });

    expect(projection.outcome).toBe('adapted');
    const wireIssues = validateAgainstJsonSchema(projection.tool.parameters, { prop: null }, '');
    expect(wireIssues).toEqual([]);

    const called: unknown[] = [];
    const invoked = createDiscoveredTool(entry, {
      callTool: async (_name, parameters) => {
        called.push(parameters);
        return okResult();
      },
    });
    expect(invoked.validateParameters({ prop: null } as never)).toEqual({
      isValid: true,
      errors: [],
    });
    const parameters = { prop: null };
    expect(
      (await invoked.execute(parameters as never, { toolName: invoked.getName(), parameters }))
        .success,
    ).toBe(true);
    expect(called).toEqual([{}]);
  });
});
