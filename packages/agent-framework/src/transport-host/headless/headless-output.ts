import {
  AgentRuntimeError,
  ConfigurationError,
  ExecutionCapabilityError,
  isExecutionControlError,
  isManagedRunProvider,
  NetworkError,
  resolveModelEffort,
  ToolResultAdmissionError,
} from '@robota-sdk/agent-core';
import {
  ExecutionJournalStoreError,
  ManagedContinuationEndedError,
} from '@robota-sdk/agent-session';

import { ProviderConfigError } from '../../command-api/provider/provider-factory.js';
import { SettingsParseError } from '../../config/settings-parse-error.js';
import { EFFORT_LEVEL_LABELS } from '../../effort/effort-resolution.js';

import type { IHeadlessSession } from './headless-session.js';
import type { IModelEffortResolution } from '@robota-sdk/agent-core';
import type { IExecutionResult } from '@robota-sdk/agent-interface/session';

/** Somewhere text can be written; a Node `process.stdout` is one. */
export interface IHeadlessTextSink {
  write(text: string): unknown;
}

/**
 * Where a headless run writes: results on `stdout`, diagnostics on `stderr`. The framework owns no
 * streams of its own, so a Node composition root passes `{ stdout: process.stdout, stderr:
 * process.stderr }` and any other host passes whatever carries its output.
 */
export interface IHeadlessOutput {
  readonly stdout: IHeadlessTextSink;
  readonly stderr: IHeadlessTextSink;
}

/** Reads the session's effort when a result is written, so a change made mid-run is what is reported. */
export type TEffortReader = () => IModelEffortResolution | undefined;

/**
 * The session's effort selection resolved against what its serving provider declares for the active
 * model, or undefined when the session cannot say.
 */
export function readSessionEffort(session: IHeadlessSession): IModelEffortResolution | undefined {
  let source: ReturnType<IHeadlessSession['getSession']>;
  try {
    source = session.getSession();
  } catch {
    // allow-fallback: a session that ended before it was initialized has no effort to report
    return undefined;
  }
  if (
    source.getModelId === undefined ||
    source.getModelEffort === undefined ||
    source.getExecutionProvider === undefined
  ) {
    return undefined;
  }
  const model = source.getModelId();
  if (model === undefined) return undefined;
  const provider = source.getExecutionProvider();
  const table = isManagedRunProvider(provider) ? undefined : provider.effortTable?.();
  return resolveModelEffort(table, model, source.getModelEffort());
}

/**
 * A level carries the same plain label `/effort` uses (`EFFORT_LEVEL_LABELS`). `not-applied` means
 * the model has no matching native control at all, which gets its own plain sentence instead of a
 * label, exactly as `/effort`'s own outcome text does.
 */
export function formatEffortResolution(resolution: IModelEffortResolution): string {
  if (resolution.disposition === 'not-applied') {
    return "This model doesn't support effort levels, so it will use its default.";
  }
  return `Effort: ${EFFORT_LEVEL_LABELS[resolution.selection]}`;
}

export function effortData(
  resolution: IModelEffortResolution | undefined,
): { effort: IModelEffortResolution } | undefined {
  return resolution === undefined ? undefined : { effort: resolution };
}

export interface IJsonFormatHandlers {
  readonly onComplete: (result: IExecutionResult) => void;
  readonly onInterrupted: (result: IExecutionResult) => void;
  readonly onError: (error: Error) => void;
}

export function createJsonFormatHandlers(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  readEffort: TEffortReader | undefined,
  cleanup: () => void,
  finalize: (code: number, terminalAction: () => void) => void,
): IJsonFormatHandlers {
  const writeSuccess = (result: IExecutionResult): void => {
    cleanup();
    writeJsonResult(
      output,
      session,
      result.response,
      'success',
      undefined,
      effortData(readEffort?.()),
    );
  };
  return {
    onComplete: (result: IExecutionResult): void => finalize(0, () => writeSuccess(result)),
    onInterrupted: (result: IExecutionResult): void => finalize(0, () => writeSuccess(result)),
    onError: (error: Error): void =>
      finalize(1, () => {
        cleanup();
        writeJsonResult(output, session, '', 'error', error);
      }),
  };
}

const MAX_WRAP_DEPTH = 8;

/** The code an error's own type states, or undefined when it does not say what failed. */
function codeOfType(error: Error): 'config_error' | 'tool_error' | undefined {
  if (
    error instanceof ConfigurationError ||
    error instanceof ExecutionCapabilityError ||
    error instanceof ProviderConfigError ||
    error instanceof SettingsParseError
  ) {
    return 'config_error';
  }
  if (error instanceof ManagedContinuationEndedError) return 'tool_error';
  if (error instanceof AgentRuntimeError) {
    // `user` says who can act on a failure, not what failed; a lost network is the call's.
    return error.category === 'system' && !(error instanceof NetworkError)
      ? 'tool_error'
      : undefined;
  }
  if (
    isExecutionControlError(error) ||
    error instanceof ExecutionJournalStoreError ||
    error instanceof ToolResultAdmissionError
  ) {
    return 'tool_error';
  }
  return undefined;
}

type TSessionLookup = Pick<IHeadlessSession, 'getSession'>;

/** Whether `error` is why there is no session. A session says so itself when it is asked for. */
function keptSessionFromStarting(error: Error, session: TSessionLookup): boolean {
  try {
    session.getSession();
    return false;
  } catch (reason) {
    return reason === error;
  }
}

/**
 * What failed the run: `config_error` for a setup no call can be made with, `tool_error` for the
 * host's own execution, and `api_error` for the provider call. Told by the type of the error, or of
 * the nearest one it wraps that states one. Any other error is the setup's when it kept the session
 * from starting, because no call was made, and the call's when it did not, because a provider may
 * throw anything.
 */
export function resolveErrorCode(error: Error, session: TSessionLookup): string {
  let layer: unknown = error;
  for (let depth = 0; depth < MAX_WRAP_DEPTH && layer instanceof Error; depth++) {
    const code = codeOfType(layer);
    if (code !== undefined) return code;
    layer = layer.cause ?? (layer as { originalError?: unknown }).originalError;
  }
  return keptSessionFromStarting(error, session) ? 'config_error' : 'api_error';
}

export function writeJsonResult(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  result: string,
  subtype: 'success' | 'error',
  error?: Error,
  data?: Record<string, unknown>,
): void {
  const payload: Record<string, unknown> = {
    type: 'result',
    result,
    session_id: getSessionId(session),
    subtype,
  };
  if (subtype === 'error' && error !== undefined) {
    payload['error_code'] = resolveErrorCode(error, session);
  }
  if (data !== undefined) payload['data'] = data;
  const line = JSON.stringify(payload);
  output.stdout.write(line + '\n');
}

export function getSessionId(session: IHeadlessSession): string {
  try {
    return session.getSession().getSessionId();
  } catch {
    // allow-fallback: session may not be initialized yet
    return '';
  }
}
