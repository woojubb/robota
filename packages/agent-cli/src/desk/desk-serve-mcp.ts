/** MCP stdio discovery and calls under the local owner's exact executable authority. */
import {
  MCPActivationAdmissionService, MCPDefinitionRegistry, buildCatalog, openMcpSession,
  type IMCPDiscovery,
} from '@robota-sdk/agent-mcp';
import { createStdioAdapter } from '@robota-sdk/agent-mcp/node';
import type { TToolParameters } from '@robota-sdk/agent-core';

import { readDeskManifest, type IDeskLocalService } from './desk-serve-manifest.js';

const MAX_SCHEMA_BYTES = 6000;
const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_ENCODED_OUTPUT_BYTES = 15 * 1024;

/**
 * How long the person's own MCP server may take: to start, for one discovery request, for one call, to end.
 * The session timer limits startup. The stdio authority requires 4.1 to 120 seconds for cleanup.
 */
export interface IDeskMcpLimits {
  readonly startupMs: number;
  readonly requestMs: number;
  readonly callMs: number;
  readonly cleanupMs: number;
}

const DEFAULT_LIMITS: IDeskMcpLimits = {
  startupMs: 10_000, requestMs: 10_000, callMs: 15_000, cleanupMs: 6_000,
};

export interface IDeskReadTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: true;
}

function safeSchema(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || (typeof value === 'string' && value.length <= 500) || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return true;
  if (Array.isArray(value))
    return value.length <= 32 && value.every((part) => safeSchema(part, depth + 1));
  if (!value || typeof value !== 'object') return false;
  const entries = Object.entries(value);
  return entries.length <= 40 && entries.every(([key, part]) =>
    key.length <= 100 &&
    !['$ref', '$defs', 'pattern', 'patternProperties'].includes(key) &&
    safeSchema(part, depth + 1));
}

function stillDeclared(userRoot: string, service: IDeskLocalService): boolean {
  try {
    return readDeskManifest(userRoot).services.some((current) =>
      current.alias === service.alias && current.manifestDigest === service.manifestDigest);
  } catch { return false; }
}

function selectedEnvironment(service: IDeskLocalService): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of service.environment) {
    const value = process.env[key];
    if (value === undefined) throw new Error('A local MCP environment variable is missing.');
    environment[key] = value;
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    if (systemRoot === undefined) throw new Error('The Windows system root is unavailable.');
    environment.SystemRoot = systemRoot;
  }
  return environment;
}

async function withSession<T>(
  service: IDeskLocalService, userRoot: string, limits: IDeskMcpLimits,
  use: (session: Awaited<ReturnType<typeof openMcpSession>>) => Promise<T>,
): Promise<T> {
  if (!stillDeclared(userRoot, service)) throw new Error('The local MCP manifest changed.');
  const env = selectedEnvironment(service);
  const definition = {
    name: service.alias,
    source: 'user' as const,
    origin: `desk-local:${service.alias}:${service.manifestDigest}`,
    transport: 'stdio' as const,
    command: service.command,
    args: service.args,
    cwd: service.cwd,
    env,
    unsetVariables: [],
  };
  const activation = new MCPDefinitionRegistry([{
    name: definition.name,
    source: definition.source,
    origin: definition.origin,
    status: 'resolved',
    definition,
    shadowed: [],
  }]).list()[0];
  if (activation === undefined) throw new Error('The local MCP definition is unavailable.');
  const policy = new MCPActivationAdmissionService();
  policy.approve(activation);
  const admission = {
    inspect: (request: typeof activation) => policy.inspect(request),
    admit: (request: typeof activation) => {
      const allowed = policy.admit(request);
      return stillDeclared(userRoot, service)
        ? allowed
        : { ...allowed, allowed: false, status: 'stale' as const, reason: 'manifest-changed' };
    },
  };
  const adapter = createStdioAdapter({
    admission,
    authority: {
      allowedRoot: service.root,
      generation: service.manifestDigest,
      executables: [{ command: service.command, args: [service.args] }],
      environment: env,
      allowedEnvironmentKeys: process.platform === 'win32'
        ? [...service.environment, 'SystemRoot'] : service.environment,
      cleanupMs: limits.cleanupMs,
    },
  });
  const admitted = await adapter.admit({ definition, activation });
  if (!admitted.ok) throw new Error('The local MCP executable was refused.');
  const session = await openMcpSession({
    serverId: service.alias,
    transport: adapter.construct(admitted.admitted),
    timeouts: { startupMs: limits.startupMs, perCallMs: limits.callMs },
  });
  try { return await use(session); }
  finally { await session.close(); }
}

export function selectDeskReadTools(service: IDeskLocalService, discovery: IMCPDiscovery): IDeskReadTool[] {
  if (discovery.tools.state.kind !== 'supported')
    throw new Error('The local MCP server has no tools capability.');
  const tools: IDeskReadTool[] = [];
  for (const selected of service.readOnlyTools) {
    const found = discovery.tools.items.filter((tool) => tool.name === selected);
    if (found.length !== 1) throw new Error('A declared local MCP tool is unavailable.');
    const tool = found[0]!;
    if (tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true)
      throw new Error('A declared local MCP tool is not read-only.');
    const inputSchema = tool.inputSchema as Record<string, unknown>;
    if (inputSchema['type'] !== 'object' || !safeSchema(inputSchema) ||
        Buffer.byteLength(JSON.stringify(inputSchema), 'utf8') > MAX_SCHEMA_BYTES)
      throw new Error('A local MCP tool schema is unsupported.');
    if (tool.ui !== undefined) {
      // Only this validated manifest entry may contribute to the model catalog.
      const catalog = buildCatalog([{
        serverId: service.alias, origin: 'local', transport: 'stdio',
        discovery: {
          identity: discovery.identity,
          tools: { ...discovery.tools, items: [tool], state: { ...discovery.tools.state, count: 1 } },
          prompts: { state: { kind: 'unsupported' }, items: [], pages: 0 },
          resources: { state: { kind: 'unsupported' }, items: [], pages: 0 },
        },
      }]);
      if (catalog.adopted.length + catalog.adapted.length !== 1) throw new Error('A declared local MCP tool is unavailable.');
    }
    tools.push({
      name: selected,
      description: typeof tool.description === 'string'
        ? tool.description.slice(0, 300) : '',
      inputSchema,
      readOnly: true,
    });
  }
  return tools;
}

export async function discoverDeskLocalTools(
  service: IDeskLocalService, userRoot: string, limits: IDeskMcpLimits = DEFAULT_LIMITS,
): Promise<readonly IDeskReadTool[]> {
  return withSession(service, userRoot, limits, async (session) => selectDeskReadTools(service,
    await session.discover({ maxPages: 2, perRequestTimeoutMs: limits.requestMs })));
}

/** The fixed output is safe to retry to Desk after a lost completion reply. */
export async function callDeskLocalRead(
  service: IDeskLocalService, userRoot: string, tool: string, args: Record<string, unknown>,
  limits: IDeskMcpLimits = DEFAULT_LIMITS,
): Promise<{ readonly output: string; readonly isError: boolean }> {
  try {
    if (!service.readOnlyTools.includes(tool)) throw new Error('Tool not declared');
    const output = await withSession(service, userRoot, limits, async (session) => {
      const found = selectDeskReadTools(service,
        await session.discover({ maxPages: 2, perRequestTimeoutMs: limits.requestMs }));
      if (!found.some((candidate) => candidate.name === tool))
        throw new Error('Tool unavailable');
      if (!stillDeclared(userRoot, service)) throw new Error('The local MCP manifest changed.');
      const result = await session.callTool(tool, args as TToolParameters, {
        timeoutMs: limits.callMs,
      });
      if (result.isError) throw new Error('Local MCP tool returned an error');
      const output = result.content.flatMap((part) =>
        part['type'] === 'text' && typeof part['text'] === 'string' ? [part['text']] : [],
      ).join('\n');
      const rendered = output || JSON.stringify(result.structuredContent ?? result.content);
      if (Buffer.byteLength(rendered, 'utf8') > MAX_OUTPUT_BYTES ||
          Buffer.byteLength(JSON.stringify(rendered), 'utf8') > MAX_ENCODED_OUTPUT_BYTES)
        throw new Error('Local MCP result was too large');
      return rendered;
    });
    return { output, isError: false };
  } catch {
    // Neither a child exception nor a raw server error can carry local credentials to Desk.
    return { output: 'The local MCP read failed or its result is uncertain.', isError: true };
  }
}
