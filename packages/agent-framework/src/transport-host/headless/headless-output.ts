import { isManagedRunProvider, resolveModelEffort } from '@robota-sdk/agent-core';

import { EFFORT_LEVEL_LABELS } from '../../effort/effort-resolution.js';

import type { TOutputFormat } from './headless-output-format.js';
import type { IHeadlessSession } from './headless-session.js';
import type { IModelEffortResolution } from '@robota-sdk/agent-core';
import type { IExecutionResult, IGoalEvent } from '@robota-sdk/agent-interface/session';

/** Exit code for a goal that stopped cleanly without being satisfied. */
export const GOAL_NOT_SATISFIED_EXIT_CODE = 2;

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
  const source = session.getSession();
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
 * The same plain wording `/effort` itself reports (`EFFORT_LEVEL_LABELS`). `not-applied` means the
 * model has no matching native control at all, which gets its own plain sentence instead of a label,
 * exactly as `/effort`'s own outcome text does.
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

export function writeGoalStoppedResult(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  event: IGoalEvent,
  outputFormat: TOutputFormat,
  readEffort: TEffortReader | undefined,
  cleanup: () => void,
  resolve: (code: number) => void,
): void {
  if (event.type !== 'goal_stopped') return;
  cleanup();
  const goal = event.goal;
  const satisfied = goal.stopReason === 'satisfied';
  const summary = satisfied
    ? `Goal satisfied after ${goal.iterations} iteration(s).`
    : `Goal stopped: ${goal.stopReason} (after ${goal.iterations} iteration(s)).`;
  if (outputFormat === 'text') {
    (satisfied ? output.stdout : output.stderr).write(summary + '\n');
    const effort = satisfied ? readEffort?.() : undefined;
    if (effort !== undefined) output.stdout.write(formatEffortResolution(effort) + '\n');
  } else {
    writeJsonResult(
      output,
      getSessionId(session),
      summary,
      satisfied ? 'success' : 'error',
      undefined,
      effortData(readEffort?.()),
    );
  }
  resolve(satisfied ? 0 : GOAL_NOT_SATISFIED_EXIT_CODE);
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
      getSessionId(session),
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
        writeJsonResult(output, getSessionId(session), '', 'error', error);
      }),
  };
}

export function resolveErrorCode(error: Error): string {
  const msg = error.message.toLowerCase();
  if (msg.includes('api key') || msg.includes('no provider') || msg.includes('provider')) {
    return 'config_error';
  }
  if (msg.includes('tool') || msg.includes('execution')) {
    return 'tool_error';
  }
  return 'api_error';
}

export function writeJsonResult(
  output: IHeadlessOutput,
  sessionId: string,
  result: string,
  subtype: 'success' | 'error',
  error?: Error,
  data?: Record<string, unknown>,
): void {
  const payload: Record<string, unknown> = {
    type: 'result',
    result,
    session_id: sessionId,
    subtype,
  };
  if (subtype === 'error' && error !== undefined) {
    payload['error_code'] = resolveErrorCode(error);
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
