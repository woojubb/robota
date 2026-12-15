import type { Readable, Writable } from 'node:stream';

/**
 * Every shape of the pinned native SDK and executable this provider relies on, declared in this one
 * module so the workspace never depends on the SDK at compile time and a pin change touches one
 * file. The SDK itself is loaded at run time from the owner-local install root (see
 * `native-root.ts`); everything it hands back is read defensively. Observed properties of the
 * pinned executable (message shapes, markers, metadata keys) are not a documented contract.
 */

/** A plain object read defensively from an untyped native or tool-server value. */
export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export const NATIVE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && NATIVE_UUID.test(value);
}

/**
 * The metadata key under which the pinned executable sends the model's tool-use id with each
 * in-process tool call. Its absence fails the turn rather than falling back to matching by name.
 */
export const NATIVE_CALL_ID_META_KEY = 'claudecode/toolUseId';

/** The text the native runtime puts into the conversation where a turn was interrupted. */
export const NATIVE_INTERRUPTION_MARKER_PREFIX = '[Request interrupted by user';
export const NATIVE_INTERRUPTION_MARKER = `${NATIVE_INTERRUPTION_MARKER_PREFIX}]`;

/** How the pinned executable ends a turn it stopped on request. */
export const NATIVE_STOPPED_REASONS: ReadonlySet<string> = new Set([
  'aborted_streaming',
  'aborted_tools',
]);

/** The HTTP statuses of a model-service rejection the provider can prove and continue after. */
export type TNativeApiRejectionStatus = 400 | 403 | 422;

/** Token counts one native model message reports; start and delta counts are cumulative. */
export interface INativeMessageUsage {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cacheReadTokens: number | undefined;
  cacheWriteTokens: number | undefined;
}

/** The lifecycle message the executable sends for a command the provider stamped with a UUID. */
export interface INativeCommand {
  readonly sessionId: string;
  readonly promptId: string;
}

export interface ITerminalNativeCommand extends INativeCommand {
  readonly state: 'completed' | 'cancelled';
}

/** Whether `message` carries exactly these fields, no more and no fewer. */
export function hasFields(message: Record<string, unknown>, fields: readonly string[]): boolean {
  return (
    Object.keys(message).length === fields.length &&
    fields.every((key) => Object.hasOwn(message, key))
  );
}

export function matchesNativeCommand(
  value: unknown,
  expected: INativeCommand,
  states: readonly string[],
): boolean {
  const message = record(value);
  return (
    message !== undefined &&
    hasFields(message, ['type', 'state', 'session_id', 'command_uuid', 'uuid']) &&
    message['type'] === 'command_lifecycle' &&
    typeof message['state'] === 'string' &&
    states.includes(message['state']) &&
    message['session_id'] === expected.sessionId &&
    message['command_uuid'] === expected.promptId &&
    isUuid(message['uuid'])
  );
}

export function matchesTerminalNativeCommand(
  value: unknown,
  expected: ITerminalNativeCommand,
): boolean {
  return matchesNativeCommand(value, expected, [expected.state]);
}

/** The one user message a turn sends. */
export interface INativeUserMessage {
  readonly type: 'user';
  readonly message: { readonly role: 'user'; readonly content: string };
  readonly parent_tool_use_id: null;
  readonly uuid?: string;
}

/** The native permission callback's options, reduced to what the provider checks. */
export interface INativePermissionRequest {
  readonly signal: AbortSignal;
  readonly toolUseID?: unknown;
  readonly agentID?: unknown;
  readonly mcpServer?: { readonly name?: unknown; readonly source?: unknown };
}

export type TNativePermissionResult =
  | {
      readonly behavior: 'allow';
      readonly updatedInput: Record<string, unknown>;
      readonly toolUseID: string;
    }
  | { readonly behavior: 'deny'; readonly message: string; readonly interrupt: true };

export type TNativeCanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: INativePermissionRequest,
) => Promise<TNativePermissionResult>;

export type TNativeHookCallback = (
  input: unknown,
  toolUseID: string | undefined,
  options: { readonly signal: AbortSignal },
) => Promise<Record<string, unknown>>;

/** What the SDK asks its process launcher to start. */
export interface INativeSpawnOptions {
  readonly command: string;
  readonly args: string[];
  readonly cwd?: string;
  readonly env: Record<string, string | undefined>;
  readonly signal: AbortSignal;
}

/** The process handle the SDK expects back from its launcher. */
export interface INativeSpawnedProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode?: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: 'error', listener: (error: Error) => void): void;
  off(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  off(event: 'error', listener: (error: Error) => void): void;
}

/** The query options the provider sets; the SDK accepts more, and none of the rest is used. */
interface INativeRunOptions {
  readonly abortController: AbortController;
  readonly cwd: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly tools: readonly string[];
  readonly agents: Record<string, never>;
  readonly skills: readonly string[];
  readonly plugins: readonly never[];
  readonly settingSources: readonly never[];
  readonly settings: { readonly enabledPlugins: Record<string, boolean> };
  readonly strictMcpConfig: true;
  readonly mcpServers: Record<
    string,
    {
      readonly type: 'sdk';
      readonly name: string;
      readonly instance: unknown;
      readonly tools: readonly {
        readonly name: string;
        readonly permission_policy: 'always_ask';
      }[];
    }
  >;
  readonly mcpServersDelivery: 'initialize';
  readonly permissionMode: 'default';
  readonly canUseTool: TNativeCanUseTool;
  readonly hooks: {
    readonly PreToolUse: readonly {
      readonly hooks: readonly TNativeHookCallback[];
      readonly onFailure: 'block';
    }[];
  };
  readonly enableFileCheckpointing: false;
  readonly includePartialMessages: true;
  readonly pathToClaudeCodeExecutable: string;
  readonly spawnClaudeCodeProcess: (options: INativeSpawnOptions) => INativeSpawnedProcess;
  readonly env: Record<string, string>;
}

export type TNativeTranscriptOptions =
  | { readonly persistSession: false }
  | { readonly persistSession: true; readonly sessionId: string }
  | { readonly persistSession: true; readonly resume: string }
  | {
      readonly persistSession: true;
      readonly resume: string;
      readonly forkSession: true;
      readonly resumeSessionAt: string;
      readonly resumeDropsTurn: string;
    };

export type INativeQueryOptions = INativeRunOptions & TNativeTranscriptOptions;

/** The query handle: native messages arrive untyped and are checked by the turn. */
export interface INativeQuery extends AsyncIterable<unknown> {
  /** Stop the turn the process is running and keep the process for the next user message. */
  interrupt(): Promise<unknown>;
  close(): void;
}

export type TNativeQuery = (params: {
  readonly prompt: AsyncIterable<INativeUserMessage>;
  readonly options: INativeQueryOptions;
}) => INativeQuery;

/** The in-process tool server the native runtime connects to, from the root's own MCP library. */
export interface IToolServerInstance {
  readonly server: {
    setRequestHandler(
      schema: unknown,
      handler: (request: unknown, extra: unknown) => unknown,
    ): void;
  };
  connect(transport: unknown): Promise<void>;
}

export interface IToolServerModule {
  readonly McpServer: new (
    info: { readonly name: string; readonly version: string },
    options: { readonly capabilities: { readonly tools: Record<string, never> } },
  ) => IToolServerInstance;
  readonly ListToolsRequestSchema: unknown;
  readonly CallToolRequestSchema: unknown;
}

/** One block of a tool result as the in-process server returns it: text, or a base64 image. */
export type TToolServerContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string };

/** A tool result as the in-process server returns it. */
export interface IToolServerResult {
  readonly isError: boolean;
  readonly content: readonly TToolServerContent[];
}
