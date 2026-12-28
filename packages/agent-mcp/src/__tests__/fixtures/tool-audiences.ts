import { expect } from 'vitest';

import { buildCatalog, isMCPToolVisibleToModel } from '../../catalog/build.js';
import type { IMCPDiscovery } from '../../catalog/types.js';
import type { IMockTool } from '../mock-mcp-server.js';

export const AUDIENCE_TOOLS: IMockTool[] = [
  {
    name: 'app_only',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'broken_view',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'], resourceUri: 7 } },
  },
  {
    name: 'model_only',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['model'], resourceUri: 'ui://dash/private' } },
  },
  {
    name: 'bad_visibility',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: [] } },
  },
];

export function expectAudiencesWithoutViews(discovery: IMCPDiscovery): void {
  const catalog = buildCatalog([
    { serverId: 'fixture', origin: 'fixture', transport: 'streamable-http', discovery },
  ]);
  const tools = [...catalog.adopted, ...catalog.adapted].filter((entry) => entry.kind === 'tool');
  expect(tools.map((entry) => entry.sourceName)).toEqual([
    'dashboard',
    'model_only',
    'bad_visibility',
  ]);
  expect(discovery.tools.items.filter(isMCPToolVisibleToModel).map((tool) => tool.name)).toEqual(
    tools.map((entry) => entry.sourceName),
  );
  const rejected = catalog.rejected.filter((entry) => entry.kind === 'tool');
  expect(rejected.map((entry) => entry.name)).toEqual([
    'fixture__app_only',
    'fixture__broken_view',
  ]);
  expect(discovery.tools.items.map((tool) => tool.ui)).toEqual([
    undefined,
    { visibility: ['app'] },
    { visibility: ['app'] },
    { visibility: ['model'] },
    undefined,
  ]);
  for (const tool of discovery.tools.items) {
    expect(tool).not.toHaveProperty('uiProblem');
    expect(tool).not.toHaveProperty('_meta');
  }
}
