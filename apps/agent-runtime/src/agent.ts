import { FunctionTool, type TUniversalMessage } from '@robota-sdk/agent-core';
import {
  createStreamableHttpAdapter,
  isMCPToolVisibleToModel,
  openMcpSession,
  type IMCPDiscoveredTool,
  type IMCPSession,
} from '@robota-sdk/agent-mcp';
import { createNodeHttpEgress } from '@robota-sdk/agent-mcp/node';
import { assembleProduct } from '@robota-sdk/agent-product';
import type { ICapabilityPack } from '@robota-sdk/agent-product/capability-pack';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';
import type { configuration, Connector, Recipe } from './config.js';

type Config = ReturnType<typeof configuration>;
import type { Grant } from './store.js';
export type ReadGrant = (connector: Connector) => Grant;

async function openConnector(
  connector: Connector,
  token: string | undefined,
  current: () => boolean,
): Promise<IMCPSession> {
  const adapter = createStreamableHttpAdapter({ egress: createNodeHttpEgress() });
  const admission = await adapter.admit({
    url: connector.url,
    authentication: {
      serverId: connector.id,
      securityIdentity: connector.url,
      authenticator: {
        authorize: async (request): Promise<Record<string, string>> => {
          if (!current() || request.url.href !== new URL(connector.url).href)
            throw new Error('Connector grant no longer current');
          return token ? { Authorization: 'Bearer ' + token } : {};
        },
        onRejected: async () => 'fail',
      },
    },
  });
  if (!admission.ok) throw new Error('Connector endpoint unavailable');
  return openMcpSession({
    serverId: connector.id,
    transport: adapter.construct(admission.admitted),
    timeouts: { startupMs: 10000, perCallMs: 15000 },
  });
}

function isModelRead(tool: IMCPDiscoveredTool): boolean {
  return (
    isMCPToolVisibleToModel(tool) &&
    tool.annotations?.readOnlyHint === true &&
    tool.annotations.destructiveHint !== true
  );
}

const discovery = { maxPages: 4, perRequestTimeoutMs: 10000 };
type OpenConnector = typeof openConnector;
export async function connectorPack(
  connector: Connector,
  grants: ReadGrant,
  open: OpenConnector,
): Promise<ICapabilityPack> {
  const pack: ICapabilityPack = { id: 'mcp-' + connector.id };
  const initialGrant = grants(connector);
  if (!initialGrant.tools.length) return pack;
  const token = initialGrant.bearerToken;
  const allowed = (name: string) => {
    const current = grants(connector);
    return current.revision === initialGrant.revision && current.tools.includes(name);
  };
  const nameSafe = (value: unknown) => !token || !JSON.stringify(value).includes(token);

  const initial = await open(
    connector,
    token,
    () => grants(connector).revision === initialGrant.revision,
  );
  try {
    const list = await initial.discover(discovery);
    const tools = list.tools.items.filter(
      (item) =>
        isModelRead(item) &&
        nameSafe(item) &&
        connector.tools.includes(item.name) &&
        allowed(item.name) &&
        item.inputSchema.type === 'object',
    );
    return {
      ...pack,
      tools: tools.map(
        (item) =>
          new FunctionTool(
            {
              name: connector.id + '_' + item.name,
              description: item.description || 'Read from ' + connector.id,
              parameters: {
                ...(item.inputSchema.properties === undefined && { additionalProperties: true }),
                ...item.inputSchema,
                type: 'object',
                properties: item.inputSchema.properties || {},
              },
            },
            async (args) => {
              if (!allowed(item.name)) throw new Error('Connector permission withdrawn');
              const active = await open(
                connector,
                token,
                () => grants(connector).revision === initialGrant.revision,
              ).catch(() => {
                throw new Error('Connector unavailable');
              });
              try {
                const current = (await active.discover(discovery)).tools.items.find(
                  (tool) => tool.name === item.name,
                );
                if (
                  !current ||
                  !isModelRead(current) ||
                  JSON.stringify(current.inputSchema) !== JSON.stringify(item.inputSchema)
                )
                  throw new Error('Connector tool changed');
                const result = await active.callTool(item.name, args, {
                  timeoutMs: 15000,
                  admitDispatch: async (dispatch, request) => {
                    if (request.tool !== item.name || !allowed(request.tool))
                      throw new Error('Connector permission withdrawn');
                    return { response: dispatch() };
                  },
                });
                if (result.isError) throw new Error('Connector call failed');
                const text = result.content
                  .filter((part) => part.type === 'text' && typeof part.text === 'string')
                  .map((part) => String(part.text))
                  .join('\n');
                return (token ? text.replaceAll(token, '[redacted]') : text).slice(0, 65536);
              } catch {
                throw new Error('Connector read unavailable');
              } finally {
                await active.close().catch(() => undefined);
              }
            },
          ),
      ),
    };
  } finally {
    await initial.close();
  }
}

function knowledgePack(knowledge: NonNullable<Recipe['knowledge']>): ICapabilityPack {
  return {
    id: 'knowledge',
    tools: [
      new FunctionTool(
        {
          name: 'SearchKnowledge',
          description:
            'Search the knowledge supplied by this service. Use it for questions about its documentation.',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Search terms' } },
            required: ['query'],
          },
        },
        async ({ query }) => {
          if (typeof query !== 'string') throw new Error('Invalid search query');
          const terms = [...new Set(query.toLowerCase().trim().split(/\s+/).filter(Boolean))];
          return knowledge
            .map((entry) => ({
              entry,
              score: terms.filter((term) =>
                (entry.title + ' ' + entry.text).toLowerCase().includes(term),
              ).length,
            }))
            .filter(({ score }) => score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map(({ entry }) => ({ title: entry.title, text: entry.text.slice(0, 4096) }));
        },
      ),
    ],
  };
}

export async function executeTurn(
  cfg: Config,
  grants: ReadGrant,
  history: TUniversalMessage[],
  message: string,
  delta: (value: string) => void,
  managedProvider?: OpenAIProvider,
) {
  const packs: ICapabilityPack[] = [];
  if (cfg.recipe.knowledge?.length) packs.push(knowledgePack(cfg.recipe.knowledge));
  const connectors = await Promise.allSettled(
    (cfg.recipe.connectors || []).map((connector) =>
      connectorPack(connector, grants, openConnector),
    ),
  );
  for (const result of connectors) if (result.status === 'fulfilled') packs.push(result.value);
  const provider =
    managedProvider ??
    new OpenAIProvider({
      apiKey: cfg.apiKey,
      defaultModel: cfg.model,
      baseURL: cfg.baseURL,
      apiSurface: 'chat-completions',
      timeout: 60000,
    });
  const product = assembleProduct({
    id: 'managed-agent',
    providerDefinitions: [],
    provider,
    packs,
  });
  if (product.rejectedCapabilities.length || product.rejectedPacks.length)
    throw new Error('Conflicting runtime capabilities');
  const session = product.buildRuntime({
    session: {
      host: {},
      cwd: '/agent',
      provider,
      model: cfg.model,
      bare: true,
      defaultTools: [],
      maxTurns: 8,
      maxOutputTokens: 4096,
      systemPrompt: cfg.recipe.instructions || 'You are a helpful assistant.',
      deniedTools: ['report_goal_status', 'report_loop_decision', 'peer_send_file'],
      allowedTools: packs.flatMap((pack) => pack.tools?.map((tool) => tool.getName()) || []),
    },
  });
  session.on('permission_request', ({ id }) => session.resolvePermission(id, false));
  session.on('text_delta', delta);
  let failed = false;
  session.on('error', () => {
    failed = true;
  });
  try {
    await session.whenInitialized();
    const runtime = session.getSession();
    for (const entry of history) if (entry.role !== 'system') runtime.injectRawMessage(entry);
    runtime.syncContextFromHistory();
    const handle = await session.submit(message);
    const result = await handle.completed;
    if (failed || result.interrupted) throw new Error('Agent run failed');
    return {
      response: result.response,
      history: runtime.getHistory().filter((entry) => entry.role !== 'system'),
    };
  } finally {
    await session.shutdown();
  }
}
