import type { IToolSchema } from '@robota-sdk/agent-core';

import { refusal } from './refusal.js';

/** The in-process server the native runtime reaches host tools through. */
export const HOST_TOOL_SERVER_NAME = 'host';

const NATIVE_PREFIX = `mcp__${HOST_TOOL_SERVER_NAME}__`;
/** The longest tool name the model API accepts. */
const MAX_NATIVE_NAME_LENGTH = 64;
const NATIVE_NAME_CHARACTER = /[A-Za-z0-9_-]/u;

export interface IToolNameEntry {
  /** The host tool name the journal and permissions use. */
  readonly host: string;
  /** The name the in-process server advertises. */
  readonly server: string;
  /** The name the native runtime and the model see. */
  readonly native: string;
  readonly schema: IToolSchema;
}

export interface IToolNameMapping {
  readonly entries: readonly IToolNameEntry[];
  /** Every name the native runtime may report in its effective tool inventory. */
  readonly nativeNames: ReadonlySet<string>;
  byNative(name: string): IToolNameEntry | undefined;
  byServer(name: string): IToolNameEntry | undefined;
}

function serverNameOf(host: string): string {
  let name = '';
  for (const character of host) name += NATIVE_NAME_CHARACTER.test(character) ? character : '_';
  return name;
}

/**
 * A bijection between host tool names and native names. A host name the native side cannot carry
 * unchanged is rewritten, so two host names could land on one native name; that, an empty name and
 * a name too long for the model API are refused before the native runtime starts, never resolved by
 * picking one of the tools.
 */
export function createToolNameMapping(
  provider: string,
  tools: readonly IToolSchema[],
): IToolNameMapping {
  const entries: IToolNameEntry[] = [];
  const byHost = new Set<string>();
  const byNative = new Map<string, IToolNameEntry>();
  const byServer = new Map<string, IToolNameEntry>();
  const folded = new Map<string, string>();
  for (const schema of tools) {
    const host = schema.name;
    if (typeof host !== 'string' || host.length === 0)
      throw refusal(provider, 'a host tool has no name');
    if (byHost.has(host)) throw refusal(provider, `host tool ${host} is offered twice`);
    byHost.add(host);
    const server = serverNameOf(host);
    const native = `${NATIVE_PREFIX}${server}`;
    if (native.length > MAX_NATIVE_NAME_LENGTH)
      throw refusal(provider, `host tool ${host} has no native name within the model's limit`);
    // The model API and some file systems compare names without case, so neither may collide.
    const key = native.toLowerCase();
    const earlier = folded.get(key);
    if (earlier !== undefined)
      throw refusal(provider, `host tools ${earlier} and ${host} map to one native name`);
    folded.set(key, host);
    const entry: IToolNameEntry = { host, server, native, schema };
    entries.push(entry);
    byNative.set(native, entry);
    byServer.set(server, entry);
  }
  return {
    entries,
    nativeNames: new Set(byNative.keys()),
    byNative: (name) => byNative.get(name),
    byServer: (name) => byServer.get(name),
  };
}
