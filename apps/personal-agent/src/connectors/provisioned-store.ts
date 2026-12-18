import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { checkConnectorInput, ConnectorRefusedError } from './book.js';
import { CONNECTOR_KINDS } from './types.js';

import { syncDirectory, writeDurableJson } from '../base/host/node/durable-json.js';

import type { IConnector } from './types.js';
import type { IConnectorStore } from './book.js';

type TFailure = 'rejected' | 'unreachable' | 'missing-read-tool';

export type IProvisionedRecord = { readonly fingerprint: string } & (
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly reason: TFailure }
  | { readonly state: 'removed' }
  | { readonly state: 'installed'; readonly connector: IConnector }
);

const PROVISIONED_ID = /^connector-provisioned-[0-9a-f]{40}$/u;
const FINGERPRINT = /^[0-9a-f]{64}$/u;
const MCP_TOOL = /^[A-Za-z0-9_.-]{1,128}$/u;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isToolName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 128;
}

function isInstalledConnector(value: unknown, id: string): value is IConnector {
  if (
    !isRecord(value) ||
    !hasOnly(value, [
      'id',
      'title',
      'kind',
      'protocol',
      'endpoint',
      'auth',
      'tokenHeader',
      'decisions',
      'readOnlyTools',
      'attention',
      'createdAt',
      'updatedAt',
    ])
  ) {
    return false;
  }
  const { title, protocol, endpoint, auth, tokenHeader, readOnlyTools, decisions, attention } =
    value;
  const kind = CONNECTOR_KINDS.find((allowed) => allowed === value.kind);
  if (
    value.id !== id ||
    typeof title !== 'string' ||
    kind === undefined ||
    protocol !== 'mcp' ||
    typeof endpoint !== 'string' ||
    (auth !== 'token' && auth !== 'none') ||
    (tokenHeader !== undefined && typeof tokenHeader !== 'string') ||
    !Array.isArray(readOnlyTools) ||
    readOnlyTools.length === 0 ||
    readOnlyTools.length > 32 ||
    !readOnlyTools.every((tool) => typeof tool === 'string' && MCP_TOOL.test(tool)) ||
    new Set(readOnlyTools).size !== readOnlyTools.length ||
    !isRecord(decisions) ||
    !Object.entries(decisions).every(
      ([name, decision]) =>
        isToolName(name) &&
        (decision === 'blocked' || (decision === 'read' && readOnlyTools.includes(name))),
    ) ||
    (attention !== undefined && typeof attention !== 'string') ||
    typeof value.createdAt !== 'string' ||
    !TIMESTAMP.test(value.createdAt) ||
    typeof value.updatedAt !== 'string' ||
    !TIMESTAMP.test(value.updatedAt)
  ) {
    return false;
  }
  const checked = checkConnectorInput({ title, kind, protocol, endpoint, auth, tokenHeader });
  return (
    checked.title === title && checked.endpoint === endpoint && checked.tokenHeader === tokenHeader
  );
}

function isProvisionedRecord(value: unknown, id: string): value is IProvisionedRecord {
  if (
    !isRecord(value) ||
    typeof value.fingerprint !== 'string' ||
    !FINGERPRINT.test(value.fingerprint)
  ) {
    return false;
  }
  switch (value.state) {
    case 'pending':
    case 'removed':
      return hasOnly(value, ['fingerprint', 'state']);
    case 'failed':
      return (
        hasOnly(value, ['fingerprint', 'state', 'reason']) &&
        (value.reason === 'rejected' ||
          value.reason === 'unreachable' ||
          value.reason === 'missing-read-tool')
      );
    case 'installed':
      return (
        hasOnly(value, ['fingerprint', 'state', 'connector']) &&
        isInstalledConnector(value.connector, id)
      );
    default:
      return false;
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isPrivate(metadata: { readonly uid: number; readonly mode: number }): boolean {
  return (
    process.platform === 'win32' ||
    ((metadata.mode & 0o077) === 0 &&
      (process.getuid === undefined || metadata.uid === process.getuid()))
  );
}

function immutableSettings(connector: IConnector) {
  const {
    attention: _attention,
    updatedAt: _updatedAt,
    decisions: _decisions,
    ...settings
  } = connector;
  return settings;
}

/** The caller holds the connector settings lock while writing or mutating the composite store. */
export function createProvisionedConnectorStore(directory: string, legacy: IConnectorStore) {
  const root = resolve(directory);
  const pathOf = (id: string): string => {
    if (!PROVISIONED_ID.test(id)) throw new Error('Invalid provisioned connector id');
    return join(root, `${id}.json`);
  };
  const checkDirectory = (): void => {
    const metadata = lstatSync(root);
    if (!metadata.isDirectory() || !isPrivate(metadata)) {
      throw new Error('Provisioned connector state must be an owner-only directory');
    }
  };
  const read = (id: string): IProvisionedRecord | undefined => {
    const path = pathOf(id);
    try {
      checkDirectory();
      const metadata = lstatSync(path);
      if (!metadata.isFile() || !isPrivate(metadata)) throw new Error();
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!isProvisionedRecord(value, id)) throw new Error();
      return value;
    } catch (error) {
      if (missing(error)) return undefined;
      throw new Error('Provisioned connector state cannot be read');
    }
  };
  const persist = (id: string, record: IProvisionedRecord): void => {
    if (!isProvisionedRecord(record, id)) throw new Error('Invalid provisioned connector record');
    const created = mkdirSync(root, { mode: 0o700, recursive: true });
    checkDirectory();
    if (created !== undefined) syncDirectory(dirname(root));
    writeDurableJson(pathOf(id), record);
  };
  const write = (id: string, record: IProvisionedRecord): void => {
    const previous = read(id);
    const canWrite =
      previous === undefined
        ? record.state === 'pending'
        : previous.state === 'pending' &&
          previous.fingerprint === record.fingerprint &&
          (record.state === 'failed' || record.state === 'installed');
    if (!canWrite) throw new Error('Invalid provisioned connector state change');
    persist(id, record);
  };
  const connectors: IConnectorStore = {
    async list() {
      let filenames: string[];
      try {
        checkDirectory();
        filenames = readdirSync(root);
      } catch (error) {
        if (!missing(error)) throw error;
        filenames = [];
      }
      const installed = filenames.flatMap((filename) => {
        if (!filename.endsWith('.json')) return [];
        const id = filename.slice(0, -5);
        if (!PROVISIONED_ID.test(id)) return [];
        const record = read(id);
        return record?.state === 'installed' ? [record.connector] : [];
      });
      return [...(await legacy.list()), ...installed];
    },
    async get(id) {
      if (!PROVISIONED_ID.test(id)) return legacy.get(id);
      const record = read(id);
      if (record === undefined) return legacy.get(id);
      return record.state === 'installed' ? record.connector : undefined;
    },
    async put(connector) {
      if (!PROVISIONED_ID.test(connector.id)) return legacy.put(connector);
      const current = read(connector.id);
      if (current === undefined) return legacy.put(connector);
      if (current.state !== 'installed') {
        throw new ConnectorRefusedError('This provisioned connector is unavailable');
      }
      if (!isDeepStrictEqual(immutableSettings(current.connector), immutableSettings(connector))) {
        throw new ConnectorRefusedError(
          'The provisioned connector configuration cannot be changed',
        );
      }
      persist(connector.id, { ...current, connector });
    },
    async remove(id) {
      if (!PROVISIONED_ID.test(id)) return legacy.remove(id);
      const current = read(id);
      if (current === undefined) return legacy.remove(id);
      if (current.state !== 'installed') {
        throw new ConnectorRefusedError('This provisioned connector is unavailable');
      }
      persist(id, { state: 'removed', fingerprint: current.fingerprint });
    },
  };
  return { connectors, read, write };
}
