import type { IRunOptions, TAgentExecutionConfig } from '../interfaces/agent';
import { requireCapability } from '../interfaces/execution-capabilities';
import type { TExecutionCapability } from '../interfaces/execution-capabilities';
import type { TExecutionProvider } from '../interfaces/managed-provider';

/** What a managed provider does with one option: the host honours it, or it needs a capability. */
export type TManagedOptionRule =
  | 'honoured'
  | {
      readonly needs: TExecutionCapability;
      /** The one value at which the option asks for nothing. */
      readonly neutral?: (value: unknown) => boolean;
    };

const needs = (
  capability: TExecutionCapability,
  neutral?: (value: unknown) => boolean,
): TManagedOptionRule =>
  neutral === undefined ? { needs: capability } : { needs: capability, neutral };

/** Every run option, so a key added to the run options without a rule is a type error. */
export const MANAGED_RUN_OPTIONS = {
  signal: 'honoured',
  sessionId: 'honoured',
  userId: 'honoured',
  driverId: 'honoured',
  turnSource: 'honoured',
  metadata: 'honoured',
  onThinkingDelta: 'honoured',
  onExecutionEvent: 'honoured',
  executionJournal: 'honoured',
  // The Session's turn admission is the authority a managed run is built on.
  managedTurn: 'honoured',
  maxSameToolInputs: 'honoured',
  onTextDelta: needs('replyStreaming'),
  toolChoice: needs('requestOptions', (value) => value === 'auto'),
  maxExecutionRounds: needs('requestOptions', (value) => value === 0),
  withholdHostedTools: needs('requestOptions', (value) => value === false),
  allowToolOnlyCompletion: needs('requestOptions', (value) => value === false),
  temperature: needs('requestOptions'),
  maxTokens: needs('requestOptions'),
  ephemeralSystemContext: needs('requestOptions'),
  traceContext: needs('requestOptions'),
  awaitProviderSettlement: needs('requestOptions'),
  output: needs('requestOptions'),
  outputRetries: needs('requestOptions'),
} satisfies Record<keyof IRunOptions, TManagedOptionRule>;

/** Every agent configuration key, so a key added to the configuration without a rule is a type error. */
export const MANAGED_AGENT_CONFIG = {
  id: 'not-a-request-option',
  name: 'not-a-request-option',
  aiProviders: 'not-a-request-option',
  providerOwnership: 'not-a-request-option',
  defaultModel: 'not-a-request-option',
  tools: 'not-a-request-option',
  toolExecutionPolicy: 'not-a-request-option',
  toolSearch: 'not-a-request-option',
  isToolVisible: 'not-a-request-option',
  plugins: 'not-a-request-option',
  modules: 'not-a-request-option',
  systemMessage: 'not-a-request-option',
  systemPrompt: 'not-a-request-option',
  contextCapacityHint: 'not-a-request-option',
  contextMaxTokens: 'not-a-request-option',
  conversationId: 'not-a-request-option',
  sessionId: 'not-a-request-option',
  userId: 'not-a-request-option',
  retainHistory: 'not-a-request-option',
  metadata: 'not-a-request-option',
  context: 'not-a-request-option',
  logging: 'not-a-request-option',
  providerConfig: 'not-a-request-option',
  safetySettings: 'not-a-request-option',
  rateLimiting: 'not-a-request-option',
  eventService: 'not-a-request-option',
  executionContext: 'not-a-request-option',
  cache: 'not-a-request-option',
  ask: 'not-a-request-option',
  maxSameToolInputs: 'honoured',
  // The managed host enforces no provider timeout; a deadline would be silently ignored.
  timeout: needs('requestOptions'),
  retryAttempts: needs('requestOptions'),
  maxExecutionRounds: needs('requestOptions', (value) => value === 0),
  responseFormat: needs(
    'requestOptions',
    (value) => (value as { type?: unknown } | undefined)?.type === 'text',
  ),
} satisfies Record<keyof TAgentExecutionConfig, 'not-a-request-option' | TManagedOptionRule>;

/** The default model's keys: the provider and model select the native run, the rest shape requests. */
export const MANAGED_MODEL_CONFIG = {
  provider: 'honoured',
  model: 'honoured',
  temperature: needs('requestOptions'),
  maxTokens: needs('requestOptions'),
  topP: needs('requestOptions'),
  effort: needs('requestOptions'),
  toolChoice: needs('requestOptions', (value) => value === 'auto'),
} satisfies Record<keyof TAgentExecutionConfig['defaultModel'], TManagedOptionRule>;

export type TManagedOptionTable = Readonly<
  Record<string, TManagedOptionRule | 'not-a-request-option'>
>;

/**
 * Refuse each own key of `value` that is set, whose rule needs a capability the provider lacks, and
 * that is not at its neutral value. The refusal names the key. A key the table does not list is
 * not an option of the type the table covers, so it is left alone. A provider that offers every
 * capability is never refused, so a host holds one table for its own option type and applies it to
 * whatever provider the session runs on.
 */
export function assertManagedOptions(
  provider: TExecutionProvider,
  table: TManagedOptionTable,
  value: object,
): void {
  for (const [key, setting] of Object.entries(value)) {
    if (setting === undefined || !Object.hasOwn(table, key)) continue;
    const rule = table[key]!;
    if (typeof rule === 'string') continue;
    if (rule.neutral?.(setting) === true) continue;
    requireCapability(provider, rule.needs, key);
  }
}
