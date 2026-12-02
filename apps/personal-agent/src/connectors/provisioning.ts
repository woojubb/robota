import { createHash } from 'node:crypto';

import {
  checkConnectorInput,
  classifyTool,
  ConnectorRefusedError,
} from '@robota-sdk/agent-product/personal';

import type { IConnector } from '@robota-sdk/agent-product/personal';
import type { ILoopbackGuiApiResponse } from '@robota-sdk/agent-local-host';
import type { ICaseActionScope } from './case-action-scope.js';
import type { TConnectorsApi } from './connectors-api.js';
import type { IMcpConnectorProtocol } from './mcp-protocol.js';
import type { createProvisionedConnectorStore, IProvisionedRecord } from './provisioned-store.js';

const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u;
const TOOL = /^[A-Za-z0-9_.-]{1,128}$/u;
const MAX_READ_TOOLS = 32;
const TOKEN = /^[\x21-\x7e]{1,4096}$/u;
const REQUEST_FIELDS = new Set(['title', 'endpoint', 'auth', 'token', 'tokenHeader', 'readTools']);

interface IProvisioningOptions {
  readonly store: ReturnType<typeof createProvisionedConnectorStore>;
  readonly caseActions: Pick<ICaseActionScope, 'exclusive'>;
  readonly mcp: Pick<
    IMcpConnectorProtocol,
    'probe' | 'keepProvisionedToken' | 'dropProvisionedToken'
  >;
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function parse(body: unknown, id: string) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ConnectorRefusedError('Connector provisioning needs a JSON object');
  }
  if (Object.keys(body).some((name) => !REQUEST_FIELDS.has(name))) {
    throw new ConnectorRefusedError('Unexpected connector provisioning field');
  }
  const { title, endpoint, auth, token, tokenHeader, readTools } = body as Record<string, unknown>;
  if (typeof title !== 'string' || typeof endpoint !== 'string') {
    throw new ConnectorRefusedError('Connector provisioning needs a title and an endpoint');
  }
  if (auth !== 'none' && auth !== 'token') {
    throw new ConnectorRefusedError('Connector provisioning auth must be none or token');
  }
  if (
    token !== undefined &&
    (auth !== 'token' || typeof token !== 'string' || !TOKEN.test(token))
  ) {
    throw new ConnectorRefusedError(
      'A token must be one word of printable characters for token auth',
    );
  }
  if (tokenHeader !== undefined && (auth !== 'token' || typeof tokenHeader !== 'string')) {
    throw new ConnectorRefusedError('A token header belongs to token auth');
  }
  if (
    !Array.isArray(readTools) ||
    readTools.length === 0 ||
    readTools.length > MAX_READ_TOOLS ||
    !readTools.every((name): name is string => typeof name === 'string' && TOOL.test(name))
  ) {
    throw new ConnectorRefusedError(`Provide 1 to ${MAX_READ_TOOLS} valid MCP tool names`);
  }
  const checked = checkConnectorInput({
    title,
    endpoint,
    auth,
    kind: 'other',
    protocol: 'mcp',
    ...(tokenHeader !== undefined && { tokenHeader: tokenHeader.toLowerCase() }),
  });
  const intent = {
    title: checked.title,
    endpoint: checked.endpoint,
    auth,
    ...(checked.tokenHeader !== undefined && { tokenHeader: checked.tokenHeader }),
    readOnlyTools: [...new Set(readTools)].sort(),
  } satisfies Pick<IConnector, 'title' | 'endpoint' | 'auth' | 'tokenHeader' | 'readOnlyTools'>;
  const at = new Date().toISOString();
  const connector: IConnector = {
    ...intent,
    id,
    kind: 'other',
    protocol: 'mcp',
    decisions: {},
    createdAt: at,
    updatedAt: at,
  };
  return { connector, fingerprint: hash(JSON.stringify(intent)), token };
}

function view(connectorId: string, record: IProvisionedRecord): ILoopbackGuiApiResponse {
  return {
    status: 200,
    body: {
      operation: {
        connectorId,
        state: record.state,
        ...(record.state === 'failed' && { reason: record.reason }),
      },
    },
  };
}

const conflict = (): ILoopbackGuiApiResponse => ({
  status: 409,
  body: { error: 'The provisioning key is already reserved for different settings' },
});

/** An install receipt is historical. Later owner actions never restart an install. */
export function createConnectorProvisioning({
  store,
  caseActions,
  mcp,
}: IProvisioningOptions): TConnectorsApi {
  const inProgress = new Map<string, Promise<ILoopbackGuiApiResponse>>();

  async function finish(
    id: string,
    input: ReturnType<typeof parse>,
  ): Promise<ILoopbackGuiApiResponse> {
    const { connector, fingerprint, token } = input;
    const probe = await mcp.probe(connector, token);
    const hasReadTools =
      probe.ok &&
      connector.readOnlyTools?.every((name) => {
        const tool = probe.tools.find((candidate) => candidate.name === name);
        return tool !== undefined && classifyTool(connector, tool) === 'read';
      }) === true;

    return caseActions.exclusive(async () => {
      const prior = store.read(id);
      if (prior === undefined || prior.fingerprint !== fingerprint) return conflict();
      if (prior.state !== 'pending') return view(id, prior);
      const record: IProvisionedRecord = hasReadTools
        ? { fingerprint, state: 'installed', connector }
        : {
            fingerprint,
            state: 'failed',
            reason: probe.ok ? 'missing-read-tool' : probe.reason,
          };
      // An interrupted commit can leave a verified credential for a pending, invisible connector.
      // A retry probes again. Only a record published as installed makes the credential usable.
      if (record.state === 'installed' && token !== undefined) mcp.keepProvisionedToken(id, token);
      if (record.state === 'failed') mcp.dropProvisionedToken(id);
      store.write(id, record);
      return view(id, record);
    });
  }

  return async (request) => {
    const [area, action, key, ...extra] = request.segments;
    if (area !== 'connectors' || action !== 'provision' || extra.length > 0) return undefined;
    if (request.method !== 'PUT' && request.method !== 'GET') return undefined;
    if (key === undefined || !KEY.test(key)) {
      throw new ConnectorRefusedError('Invalid connector provisioning key');
    }
    const id = `connector-provisioned-${hash(key).slice(0, 40)}`;
    if (request.method === 'GET') {
      const record = store.read(id);
      return record === undefined
        ? { status: 404, body: { error: 'No connector provisioning request' } }
        : view(id, record);
    }

    const input = parse(request.body, id);
    const prior = await caseActions.exclusive(async () => {
      const record = store.read(id);
      if (record === undefined && (await store.connectors.get(id)) !== undefined) return undefined;
      if (
        record !== undefined &&
        (record.state !== 'pending' || record.fingerprint !== input.fingerprint)
      ) {
        return record;
      }
      if (input.connector.auth === 'token' && input.token === undefined) {
        throw new ConnectorRefusedError('A token is required before the connector is installed');
      }
      if (record !== undefined) {
        if (input.connector.auth === 'token') mcp.dropProvisionedToken(id);
        return record;
      }
      const pending = { fingerprint: input.fingerprint, state: 'pending' } as const;
      store.write(id, pending);
      return pending;
    });
    if (prior === undefined || prior.fingerprint !== input.fingerprint) return conflict();
    if (prior.state !== 'pending') return view(id, prior);
    const existing = inProgress.get(id);
    if (existing !== undefined) return existing;
    const work = finish(id, input);
    inProgress.set(id, work);
    try {
      return await work;
    } finally {
      inProgress.delete(id);
    }
  };
}
