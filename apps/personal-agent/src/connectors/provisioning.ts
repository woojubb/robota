import { checkConnectorInput, ConnectorRefusedError } from './book.js';
import { classifyTool } from './registry.js';
import { RefusedError } from '../base/kernel/refused.js';

import type { TDigest } from '../base/host/host.js';
import type { IConnector } from './types.js';
import type { ICaseActionScope } from './tool-scope.js';
import type { IProvisionAnswer, IProvisionRequest } from './contract.js';
import type { TProvisionRoutes } from './routes.js';
import type { IMcpConnectorProtocol } from './node/mcp-protocol.js';
import type { createProvisionedConnectorStore, IProvisionedRecord } from './provisioned-store.js';

const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u;
const TOOL = /^[A-Za-z0-9_.-]{1,128}$/u;
const MAX_READ_TOOLS = 32;
const TOKEN = /^[\x21-\x7e]{1,4096}$/u;
const REQUEST_FIELDS = new Set(['title', 'endpoint', 'auth', 'token', 'tokenHeader', 'readTools']);

interface IProvisioningOptions {
  readonly digest: TDigest;
  readonly store: ReturnType<typeof createProvisionedConnectorStore>;
  readonly caseActions: Pick<ICaseActionScope, 'exclusive'>;
  readonly mcp: Pick<
    IMcpConnectorProtocol,
    'probe' | 'keepProvisionedToken' | 'dropProvisionedToken'
  >;
}

/** What the request asks for, checked and in the words it will be kept in. */
function check(body: unknown): IProvisionRequest {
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
  return {
    title: checked.title,
    endpoint: checked.endpoint,
    auth,
    ...(token !== undefined && { token }),
    ...(checked.tokenHeader !== undefined && { tokenHeader: checked.tokenHeader }),
    readTools: [...new Set(readTools)].sort(),
  };
}

/** The connector a request would install, and the fingerprint that tells a retry from a different request. */
function plan(request: IProvisionRequest, id: string, digest: TDigest) {
  // The order of these fields is part of the fingerprint a stored receipt was made with.
  const intent = {
    title: request.title,
    endpoint: request.endpoint,
    auth: request.auth,
    ...(request.tokenHeader !== undefined && { tokenHeader: request.tokenHeader }),
    readOnlyTools: request.readTools,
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
  return { connector, fingerprint: digest(JSON.stringify(intent)), token: request.token };
}

function view(connectorId: string, record: IProvisionedRecord): IProvisionAnswer {
  return {
    operation: {
      connectorId,
      state: record.state,
      ...(record.state === 'failed' && { reason: record.reason }),
    },
  };
}

const conflict = (): RefusedError =>
  new RefusedError('The provisioning key is already reserved for different settings', 409);

const invalidKey = (): ConnectorRefusedError =>
  new ConnectorRefusedError('Invalid connector provisioning key');

/** The id a provisioning key names; a key is one word of letters, digits and a few marks. */
function keyed(key: string, digest: TDigest): string {
  if (!KEY.test(key)) throw invalidKey();
  return `connector-provisioned-${digest(key).slice(0, 40)}`;
}

/** An install receipt is historical. Later owner actions never restart an install. */
export function createConnectorProvisioning({
  digest,
  store,
  caseActions,
  mcp,
}: IProvisioningOptions): TProvisionRoutes {
  const inProgress = new Map<string, Promise<IProvisionAnswer>>();

  async function finish(id: string, input: ReturnType<typeof plan>): Promise<IProvisionAnswer> {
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
      if (prior === undefined || prior.fingerprint !== fingerprint) throw conflict();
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

  /** A path that stops before its key is refused like a key that cannot be one. */
  const withoutKey = async (): Promise<never> => {
    throw invalidKey();
  };

  return {
    provisionedWithoutKey: { run: withoutKey },
    provisionWithoutKey: { run: withoutKey },
    provisioned: {
      async run({ params }) {
        const id = keyed(params.key, digest);
        const record = store.read(id);
        if (record === undefined) throw new RefusedError('No connector provisioning request', 404);
        return view(id, record);
      },
    },
    provision: {
      // The key is read before the body is, so a key that cannot be one is refused first.
      input(raw, params) {
        keyed(params.key, digest);
        return check(raw);
      },
      async run({ params, input: request }) {
        const id = keyed(params.key, digest);
        const input = plan(request, id, digest);
        const prior = await caseActions.exclusive(async () => {
          const record = store.read(id);
          if (record === undefined && (await store.connectors.get(id)) !== undefined)
            return undefined;
          if (
            record !== undefined &&
            (record.state !== 'pending' || record.fingerprint !== input.fingerprint)
          ) {
            return record;
          }
          if (input.connector.auth === 'token' && input.token === undefined) {
            throw new ConnectorRefusedError(
              'A token is required before the connector is installed',
            );
          }
          if (record !== undefined) {
            if (input.connector.auth === 'token') mcp.dropProvisionedToken(id);
            return record;
          }
          const pending = { fingerprint: input.fingerprint, state: 'pending' } as const;
          store.write(id, pending);
          return pending;
        });
        if (prior === undefined || prior.fingerprint !== input.fingerprint) throw conflict();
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
      },
    },
  };
}
