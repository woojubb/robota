/**
 * The person's connectors: what they connected, kept in one owner-only `connectors.json`. A record
 * holds no credential — a service address that carries one is refused — so the file is as safe to
 * read and back up as the person's other state.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { RefusedError } from '../base/kernel/refused.js';
import { carriesSecretValue } from '../base/kernel/secret-values.js';
import { ATTENTION_MAX_CHARACTERS } from './attention.js';
import { CONNECTOR_AUTHS, CONNECTOR_KINDS } from './types.js';

import type { IConnector, TConnectorAuth, TConnectorKind, TToolDecision } from './types.js';

export interface IConnectorStore {
  list(): Promise<readonly IConnector[]>;
  get(id: string): Promise<IConnector | undefined>;
  put(connector: IConnector): Promise<void>;
  remove(id: string): Promise<void>;
}

export class ConnectorRefusedError extends RefusedError {
  constructor(reason: string) {
    super(reason);
    this.name = 'ConnectorRefusedError';
  }
}

const CONNECTOR_ID = /^connector-[a-z0-9-]{1,60}$/;
const PROTOCOL = /^[a-z][a-z0-9-]{0,30}$/;
/** The characters RFC 6749 allows in one scope token. */
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/;
/** An authorization parameter is a plain word: a name and a value an address carries unchanged. */
const PARAM_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const PARAM_VALUE = /^[A-Za-z0-9._~-]{1,64}$/;
const MAX_PARAMS = 4;
/** A header name as HTTP allows it, and the ones the transport or the connection itself owns. */
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const OWNED_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'content-length',
  'content-type',
  'accept',
  'connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'proxy-authenticate',
  'origin',
  'referer',
  'mcp-session-id',
  'mcp-protocol-version',
  'mcp-method',
  'mcp-name',
  'last-event-id',
  'traceparent',
  'tracestate',
]);
const MAX_TITLE = 80;
const MAX_DECISIONS = 200;
const MAX_TOOL_NAME = 128;

export function createMemoryConnectorStore(): IConnectorStore {
  const connectors = new Map<string, IConnector>();
  return {
    list: async () => [...connectors.values()],
    get: async (id) => connectors.get(id),
    put: async (connector) => {
      connectors.set(connector.id, connector);
    },
    remove: async (id) => {
      connectors.delete(id);
    },
  };
}

/** Connectors in one owner-only `connectors.json`, rewritten atomically. */
export function createFileConnectorStore(directory: string): IConnectorStore {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'connectors.json');
  const read = (): Record<string, IConnector> =>
    existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, IConnector>) : {};
  const write = (connectors: Record<string, IConnector>): void => {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(connectors, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  };
  return {
    list: async () => Object.values(read()),
    get: async (id) => {
      const connectors = read();
      return Object.hasOwn(connectors, id) ? connectors[id] : undefined;
    },
    put: async (connector) => {
      if (!CONNECTOR_ID.test(connector.id))
        throw new Error(`Invalid connector id: ${connector.id}`);
      write({ ...read(), [connector.id]: connector });
    },
    remove: async (id) => {
      const { [id]: _removed, ...rest } = read();
      write(rest);
    },
  };
}

function slug(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 30);
}

/** An endpoint the person typed, as the address a service is reached at; refused when it could carry a secret. */
function checkEndpoint(endpoint: string): string {
  if (!URL.canParse(endpoint)) throw new ConnectorRefusedError('The endpoint is not an address');
  const url = new URL(endpoint);
  if (url.protocol !== 'https:') throw new ConnectorRefusedError('The endpoint must be https');
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new ConnectorRefusedError(
      'The endpoint carries no credential, query or fragment: signing in is how a connector gets access',
    );
  }
  return url.href;
}

export interface ICreateConnectorInput {
  readonly title: string;
  readonly kind: TConnectorKind;
  readonly protocol: string;
  readonly endpoint: string;
  readonly auth?: TConnectorAuth;
  readonly tokenHeader?: string;
  readonly oauth?: {
    readonly clientId?: string;
    readonly scopes?: readonly string[];
    readonly authorizationParams?: Readonly<Record<string, string>>;
  };
}

/** What a connector's input comes to once every rule has held, ready to be kept. */
export interface ICheckedConnectorInput {
  readonly title: string;
  readonly endpoint: string;
  readonly auth: TConnectorAuth;
  readonly tokenHeader?: string;
  readonly oauth?: IConnector['oauth'];
}

/**
 * The one place the rules for a connector's input live: a record is created from them, and a catalog
 * entry is accepted only if the connector it stands for could be. Throws {@link ConnectorRefusedError}.
 */
export function checkConnectorInput(input: ICreateConnectorInput): ICheckedConnectorInput {
  const title = input.title.replace(/\s+/gu, ' ').trim();
  if (title === '' || title.length > MAX_TITLE) {
    throw new ConnectorRefusedError(`A connector needs a name of 1 to ${MAX_TITLE} characters`);
  }
  // A name is plain words, so it is judged by the value it carries: "token" may name a service.
  if (carriesSecretValue(title)) {
    throw new ConnectorRefusedError('This looks like a secret and is not kept as a name');
  }
  if (!CONNECTOR_KINDS.includes(input.kind)) {
    throw new ConnectorRefusedError(`kind must be one of ${CONNECTOR_KINDS.join(', ')}`);
  }
  if (!PROTOCOL.test(input.protocol)) throw new ConnectorRefusedError('Unknown protocol name');
  const endpoint = checkEndpoint(input.endpoint);
  const auth = input.auth ?? 'oauth';
  if (!CONNECTOR_AUTHS.includes(auth)) {
    throw new ConnectorRefusedError(`auth must be one of ${CONNECTOR_AUTHS.join(', ')}`);
  }
  const tokenHeader = checkTokenHeader(auth, input.tokenHeader);
  const oauth = checkOAuth(input.oauth);
  if (oauth !== undefined && auth !== 'oauth') {
    throw new ConnectorRefusedError(
      'A client id, scopes and sign-in options belong to an OAuth sign-in',
    );
  }
  return {
    title,
    endpoint,
    auth,
    ...(tokenHeader !== undefined && { tokenHeader }),
    ...(oauth !== undefined && { oauth }),
  };
}

/**
 * The attention words as they are kept: one line within the limit, and no secret value in them. Empty
 * text means no words of the person's own, so the default applies again. Like a connector's name and
 * the text of a case, they are checked by value rather than by vocabulary.
 */
export function checkAttention(text: string): string | undefined {
  const words = text.replace(/\s+/gu, ' ').trim();
  if (words === '') return undefined;
  if (words.length > ATTENTION_MAX_CHARACTERS) {
    throw new ConnectorRefusedError(
      `What to ask about is at most ${ATTENTION_MAX_CHARACTERS} characters`,
    );
  }
  if (carriesSecretValue(words)) {
    throw new ConnectorRefusedError(
      'This text looks like it contains a secret value, so it is not kept. Words such as password or token are fine: say what to ask about without writing the value out',
    );
  }
  return words;
}

function checkTokenHeader(auth: TConnectorAuth, header: string | undefined): string | undefined {
  if (header === undefined || header === '') return undefined;
  if (auth !== 'token') {
    throw new ConnectorRefusedError('A header name belongs to a service that takes a token');
  }
  if (!HEADER_NAME.test(header) || OWNED_HEADERS.has(header.toLowerCase())) {
    throw new ConnectorRefusedError(
      'The header must be a plain header name that the connection does not use itself',
    );
  }
  return header;
}

function checkOAuth(oauth: ICreateConnectorInput['oauth']): IConnector['oauth'] | undefined {
  if (oauth === undefined) return undefined;
  const { clientId, scopes, authorizationParams } = oauth;
  if (
    clientId !== undefined &&
    (clientId === '' || /\s/u.test(clientId) || clientId.length > 256)
  ) {
    throw new ConnectorRefusedError('The client id must be one word of at most 256 characters');
  }
  if (scopes !== undefined && !scopes.every((scope) => SCOPE_TOKEN.test(scope))) {
    throw new ConnectorRefusedError('Each scope must be a single scope word');
  }
  const params = authorizationParams === undefined ? [] : Object.entries(authorizationParams);
  if (
    params.length > MAX_PARAMS ||
    !params.every(([name, value]) => PARAM_NAME.test(name) && PARAM_VALUE.test(value))
  ) {
    throw new ConnectorRefusedError(
      `Sign-in options are up to ${MAX_PARAMS} plain words, each a name and a value`,
    );
  }
  if (
    clientId === undefined &&
    (scopes === undefined || scopes.length === 0) &&
    params.length === 0
  ) {
    return undefined;
  }
  return {
    ...(clientId !== undefined && { clientId }),
    ...(scopes !== undefined && scopes.length > 0 && { scopes: [...scopes] }),
    ...(params.length > 0 && { authorizationParams: Object.fromEntries(params) }),
  };
}

export class ConnectorBook {
  private readonly store: IConnectorStore;
  private readonly now: () => Date;

  constructor(options: { readonly store: IConnectorStore; readonly now?: () => Date }) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
  }

  async create(input: ICreateConnectorInput): Promise<IConnector> {
    const { title, endpoint, auth, tokenHeader, oauth } = checkConnectorInput(input);
    const at = this.now().toISOString();
    const unique = crypto.randomUUID().replaceAll('-', '');
    const base = slug(title).slice(0, 27);
    const connector: IConnector = {
      id: `connector-${base === '' ? '' : `${base}-`}${unique}`,
      title,
      kind: input.kind,
      protocol: input.protocol,
      endpoint,
      ...(auth !== 'oauth' && { auth }),
      ...(tokenHeader !== undefined && { tokenHeader }),
      ...(oauth !== undefined && { oauth }),
      decisions: {},
      createdAt: at,
      updatedAt: at,
    };
    await this.store.put(connector);
    return connector;
  }

  async list(): Promise<readonly IConnector[]> {
    return [...(await this.store.list())].sort((a, b) => a.title.localeCompare(b.title));
  }

  get(id: string): Promise<IConnector | undefined> {
    return this.store.get(id);
  }

  async existing(id: string): Promise<IConnector> {
    const connector = await this.store.get(id);
    if (connector === undefined) throw new ConnectorRefusedError(`No connector ${id}`);
    return connector;
  }

  /** Record the person's decision about one tool, or clear it with `undefined`. */
  async decide(id: string, tool: string, decision: TToolDecision | undefined): Promise<IConnector> {
    const connector = await this.existing(id);
    if (decision !== undefined && !['read', 'write', 'blocked'].includes(decision)) {
      throw new ConnectorRefusedError('A decision is read, write or blocked');
    }
    if (tool === '' || tool.length > MAX_TOOL_NAME) {
      throw new ConnectorRefusedError(`A tool name has 1 to ${MAX_TOOL_NAME} characters`);
    }
    const readOnlyTools = connector.readOnlyTools;
    if (
      readOnlyTools !== undefined &&
      (decision === 'write' ||
        (decision === 'read' && (!Array.isArray(readOnlyTools) || !readOnlyTools.includes(tool))))
    ) {
      throw new ConnectorRefusedError(
        'This decision would exceed the connector’s read-only access',
      );
    }
    const { [tool]: _previous, ...rest } = connector.decisions;
    if (decision !== undefined && Object.keys(rest).length >= MAX_DECISIONS) {
      throw new ConnectorRefusedError(`At most ${MAX_DECISIONS} tool decisions are kept`);
    }
    const next: IConnector = {
      ...connector,
      decisions: decision === undefined ? rest : { ...rest, [tool]: decision },
      updatedAt: this.now().toISOString(),
    };
    await this.store.put(next);
    return next;
  }

  /** Record what the person wants to be asked about, in their own words; empty text clears it. */
  async setAttention(id: string, text: string): Promise<IConnector> {
    const connector = await this.existing(id);
    const words = checkAttention(text);
    const { attention: _previous, ...rest } = connector;
    const next: IConnector = {
      ...rest,
      ...(words !== undefined && { attention: words }),
      updatedAt: this.now().toISOString(),
    };
    await this.store.put(next);
    return next;
  }

  async remove(id: string): Promise<void> {
    await this.existing(id);
    await this.store.remove(id);
  }
}
