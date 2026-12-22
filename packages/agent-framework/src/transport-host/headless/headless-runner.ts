import {
  createJsonFormatHandlers,
  effortData,
  formatEffortResolution,
  getSessionId,
  readSessionEffort,
  writeJsonResult,
} from './headless-output.js';
import { continueHeadlessGoal, runHeadlessGoal } from './headless-goal.js';
import { executeSlashCommandIfPresent, subscribeStreamJsonEvents } from './headless-stream-json.js';
import { humanizeApiError } from '../../utils/error-humanizer.js';
export { getSessionId, resolveErrorCode, writeJsonResult } from './headless-output.js';
export { GOAL_NOT_SATISFIED_EXIT_CODE } from './headless-goal.js';
export type {
  IHeadlessGoalAddition,
  IHeadlessGoalOptions,
  IHeadlessGoalRun,
} from './headless-goal.js';

import type { IHeadlessGoalContext, IHeadlessGoalOptions } from './headless-goal.js';
import type { IHeadlessOutput, TEffortReader } from './headless-output.js';
import type { IHeadlessSession } from './headless-session.js';
import type { IProviderErrorGuidance } from '../../utils/error-humanizer.js';
import type { IExecutionResult } from '@robota-sdk/agent-interface/session';
import type { TOutputFormat } from './headless-output-format.js';

export { OUTPUT_FORMATS } from './headless-output-format.js';
export type { TOutputFormat } from './headless-output-format.js';
export type { IHeadlessOutput, IHeadlessTextSink } from './headless-output.js';

/** Normalize a caught unknown into an Error for the error/exit-code handlers. */
function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export interface IHeadlessRunnerOptions {
  session: IHeadlessSession;
  /** Where results and diagnostics are written; the framework has no streams of its own. */
  output: IHeadlessOutput;
  outputFormat: TOutputFormat;
  /** Report the session's effort with the result. */
  reportEffort?: boolean;
  providerErrorGuidance?: IProviderErrorGuidance;
}

export function createHeadlessRunner(options: IHeadlessRunnerOptions): {
  run: (prompt: string) => Promise<number>;
  runGoal: (objective: string, goalOptions?: IHeadlessGoalOptions) => Promise<number>;
  continueGoal: (goalOptions?: Pick<IHeadlessGoalOptions, 'signal' | 'onEnded'>) => Promise<number>;
} {
  const { session, output, outputFormat, reportEffort, providerErrorGuidance } = options;
  const readEffort: TEffortReader | undefined =
    reportEffort === true ? () => readSessionEffort(session) : undefined;
  const goalContext: IHeadlessGoalContext = {
    session,
    output,
    outputFormat,
    readEffort,
    providerErrorGuidance,
  };
  return {
    run: (prompt: string): Promise<number> => {
      if (outputFormat === 'text')
        return runTextFormat(output, session, prompt, readEffort, providerErrorGuidance);
      if (outputFormat === 'json') return runJsonFormat(output, session, prompt, readEffort);
      return runStreamJsonFormat(output, session, prompt, readEffort);
    },
    runGoal: (objective, goalOptions = {}) => runHeadlessGoal(goalContext, objective, goalOptions),
    continueGoal: (goalOptions = {}) => continueHeadlessGoal(goalContext, goalOptions),
  };
}

/**
 * Run the terminal action exactly once and settle the exit code.
 *
 * Two coupled hazards this closes:
 *  1. Ordering — the terminal `complete`/`interrupted`/`error` events fire from INSIDE the turn, BEFORE
 *     `session.submit()`'s awaited `finally` runs `persistSession()` / the checkpoint finalize. If `run()`
 *     resolved directly off those events, `start()` would return while the session was still writing
 *     session files in caller-configured storage — a race cleanup can lose (ENOTEMPTY). So each format
 *     records the code via `finalize()` and then AWAITS the underlying operation, guaranteeing all trailing
 *     turn work has drained before `run()` resolves.
 *  2. Duplication — since submit is now awaited in a try/catch, a terminal event AND a later submit
 *     rejection could both drive an error path. `finalize` runs its terminal action (cleanup + the single
 *     output write) only for the FIRST caller, so the JSON/stream output is always exactly one record.
 */
function createExitCodeLatch(): {
  finalize: (code: number, terminalAction: () => void) => void;
  value: () => number;
} {
  let code: number | undefined;
  return {
    finalize: (c: number, terminalAction: () => void): void => {
      if (code !== undefined) return;
      code = c;
      terminalAction();
    },
    // Fail closed — an operation that drained without emitting a terminal event is a non-zero
    // exit, never a hang and never a spurious 0.
    value: (): number => code ?? 1,
  };
}

async function runTextFormat(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  prompt: string,
  readEffort?: TEffortReader,
  providerErrorGuidance?: IProviderErrorGuidance,
): Promise<number> {
  const latch = createExitCodeLatch();
  const cleanup = (): void => {
    session.off('complete', onComplete);
    session.off('interrupted', onInterrupted);
    session.off('error', onError);
  };
  const onComplete = (result: IExecutionResult): void =>
    latch.finalize(0, () => {
      cleanup();
      output.stdout.write(result.response + '\n');
      const effort = readEffort?.();
      if (effort !== undefined) output.stdout.write(formatEffortResolution(effort) + '\n');
    });
  const onInterrupted = (result: IExecutionResult): void =>
    latch.finalize(0, () => {
      cleanup();
      if (result.response) output.stdout.write(result.response + '\n');
      const effort = readEffort?.();
      if (effort !== undefined) output.stdout.write(formatEffortResolution(effort) + '\n');
    });
  const onError = (error: Error): void =>
    latch.finalize(1, () => {
      cleanup();
      output.stderr.write(humanizeApiError(error, providerErrorGuidance) + '\n');
    });

  session.on('complete', onComplete);
  session.on('interrupted', onInterrupted);
  session.on('error', onError);

  try {
    const cmd = await executeSlashCommandIfPresent(session, prompt);
    if (cmd.kind === 'command-result') {
      latch.finalize(cmd.result.success ? 0 : 1, () => {
        cleanup();
        output.stdout.write(cmd.result.message + '\n');
      });
    } else if (cmd.kind !== 'session-execution') {
      // AWAIT submit so the turn's trailing work (persistSession / checkpoint finalize) drains
      // before run() resolves. A thrown submit surfaces a non-zero exit via onError.
      await session.submit(prompt);
    }
  } catch (error) {
    onError(toError(error));
  }
  return latch.value();
}

async function runJsonFormat(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  prompt: string,
  readEffort?: TEffortReader,
): Promise<number> {
  const latch = createExitCodeLatch();
  const cleanup = (): void => {
    session.off('complete', onComplete);
    session.off('interrupted', onInterrupted);
    session.off('error', onError);
  };
  const handlers = createJsonFormatHandlers(output, session, readEffort, cleanup, latch.finalize);
  const { onComplete, onInterrupted, onError } = handlers;

  session.on('complete', onComplete);
  session.on('interrupted', onInterrupted);
  session.on('error', onError);

  try {
    const cmd = await executeSlashCommandIfPresent(session, prompt);
    if (cmd.kind === 'command-result') {
      latch.finalize(cmd.result.success ? 0 : 1, () => {
        cleanup();
        writeJsonResult(
          output,
          getSessionId(session),
          cmd.result.message,
          cmd.result.success ? 'success' : 'error',
          undefined,
          cmd.result.data,
        );
      });
    } else if (cmd.kind !== 'session-execution') {
      // AWAIT submit so trailing turn work drains before run() resolves (see createExitCodeLatch).
      await session.submit(prompt);
    }
  } catch (error) {
    onError(toError(error));
  }
  return latch.value();
}

async function runStreamJsonFormat(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  prompt: string,
  readEffort?: TEffortReader,
): Promise<number> {
  const latch = createExitCodeLatch();
  // subscribeStreamJsonEvents' terminal handlers each cleanup + write a single result then invoke this
  // callback; guard so a terminal event and the catch below cannot both write (see createExitCodeLatch).
  const settleFromEvent = (code: number): void => latch.finalize(code, () => undefined);
  const cleanup = subscribeStreamJsonEvents(
    output,
    session,
    getSessionId,
    (sessionId, result, subtype, error) =>
      writeJsonResult(output, sessionId, result, subtype, error, effortData(readEffort?.())),
    settleFromEvent,
  );

  try {
    const cmd = await executeSlashCommandIfPresent(session, prompt);
    if (cmd.kind === 'command-result') {
      latch.finalize(cmd.result.success ? 0 : 1, () => {
        cleanup();
        writeJsonResult(
          output,
          getSessionId(session),
          cmd.result.message,
          cmd.result.success ? 'success' : 'error',
          undefined,
          cmd.result.data,
        );
      });
    } else if (cmd.kind !== 'session-execution') {
      // AWAIT submit so trailing turn work drains before run() resolves (see createExitCodeLatch).
      await session.submit(prompt);
    }
  } catch (error) {
    // Route a thrown slash-command / failed submit to a non-zero exit instead of hanging.
    latch.finalize(1, () => {
      cleanup();
      writeJsonResult(output, getSessionId(session), '', 'error', toError(error));
    });
  }
  return latch.value();
}
