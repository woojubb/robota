/**
 * The headless drive of an autonomous goal: one result, written once, that can only say `success`
 * when the goal ended satisfied and whatever the product does with it afterwards also succeeded.
 */

import {
  effortData,
  formatEffortResolution,
  getSessionId,
  writeJsonResult,
} from './headless-output.js';
import { streamSessionEvents, writeStreamJsonEvent } from './headless-stream-json.js';
import { formatGoalVerification } from '../../goal/index.js';
import { humanizeApiError } from '../../utils/error-humanizer.js';

import type { IHeadlessOutput, TEffortReader } from './headless-output.js';
import type { TOutputFormat } from './headless-output-format.js';
import type { IHeadlessSession } from './headless-session.js';
import type { IProviderErrorGuidance } from '../../utils/error-humanizer.js';
import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type {
  IExecutionResult,
  IGoalEvent,
  IGoalRequirements,
  IGoalState,
} from '@robota-sdk/agent-interface/session';

/** Exit code for a goal that ended, or was interrupted, without being satisfied. */
export const GOAL_NOT_SATISFIED_EXIT_CODE = 2;

/** A goal run once no more turns of it will run. */
export interface IHeadlessGoalRun {
  readonly sessionId: string;
  /** `active` when the run ended before the goal did: an interruption or a failed turn. */
  readonly goal: IGoalState;
  /** The agent's last reply: its own account of the work, not evidence of it. */
  readonly reply: string;
  readonly history: readonly IHistoryEntry[];
}

/** What the product adds to the result: its own record of the run, or what it did with the work. */
export interface IHeadlessGoalAddition {
  readonly data?: Readonly<Record<string, unknown>>;
  readonly text?: string;
  /** The product's own step failed, so the run does not succeed even with the goal satisfied. */
  readonly failed?: boolean;
}

export interface IHeadlessGoalOptions {
  maxIterations?: number;
  requirements?: IGoalRequirements;
  /** Interrupts the run: the goal is left unfinished, and the result says so. */
  signal?: AbortSignal;
  /** Called once with the ended run, before its one result is written. */
  onEnded?: (run: IHeadlessGoalRun) => Promise<IHeadlessGoalAddition>;
}

export interface IHeadlessGoalContext {
  readonly session: IHeadlessSession;
  readonly output: IHeadlessOutput;
  readonly outputFormat: TOutputFormat;
  readonly readEffort: TEffortReader | undefined;
  readonly providerErrorGuidance: IProviderErrorGuidance | undefined;
}

interface IGoalEnd {
  readonly goal: IGoalState | null;
  readonly reply: string;
  readonly error?: Error;
}

/** Pursue a new goal in the session. */
export async function runHeadlessGoal(
  context: IHeadlessGoalContext,
  objective: string,
  options: IHeadlessGoalOptions,
): Promise<number> {
  const { maxIterations, requirements } = options;
  const end = await untilGoalEnds(context, options.signal, () =>
    context.session.setGoal(objective, {
      ...(maxIterations ? { maxIterations } : {}),
      ...(requirements !== undefined ? { requirements } : {}),
    }),
  );
  return writeGoalEnd(context, end, options);
}

/**
 * Go on with the resumed session's unfinished goal, whose next turn the session has already
 * scheduled. A satisfied goal is reported again as it ended, so a product step that failed after it
 * can be repeated without repeating the work.
 */
export async function continueHeadlessGoal(
  context: IHeadlessGoalContext,
  options: Pick<IHeadlessGoalOptions, 'signal' | 'onEnded'>,
): Promise<number> {
  const goal = context.session.getGoalState();
  if (goal === null) {
    return writeGoalEnd(
      context,
      { goal, reply: '', error: new Error('This session has no goal to continue.') },
      options,
    );
  }
  const end =
    goal.status === 'active'
      ? await untilGoalEnds(context, options.signal, () => Promise.resolve())
      : { goal, reply: '' };
  return writeGoalEnd(context, end, options);
}

function untilGoalEnds(
  { session, output, outputFormat }: IHeadlessGoalContext,
  signal: AbortSignal | undefined,
  begin: () => Promise<unknown>,
): Promise<IGoalEnd> {
  return new Promise<IGoalEnd>((resolve) => {
    let reply = '';
    const stopStream =
      outputFormat === 'stream-json'
        ? streamSessionEvents(output, session, getSessionId)
        : undefined;

    const end = (error?: Error, goal = session.getGoalState()): void => {
      stopStream?.();
      session.off('complete', takeReply);
      session.off('interrupted', onInterrupted);
      session.off('error', onError);
      session.off('goal_event', onGoal);
      signal?.removeEventListener('abort', onAbort);
      resolve({
        goal,
        reply,
        ...(error !== undefined ? { error } : {}),
      });
    };
    const takeReply = (result: IExecutionResult): void => {
      if (!result.response) return;
      reply = result.response;
      if (outputFormat === 'text') output.stdout.write(reply + '\n');
    };
    const onInterrupted = (result: IExecutionResult): void => {
      takeReply(result);
      end();
    };
    const onGoal = (event: IGoalEvent): void => {
      if (outputFormat === 'stream-json')
        writeStreamJsonEvent(output, session, getSessionId, {
          type: 'goal_event',
          goal_event: event,
        });
      if (event.type === 'goal_stopped') end(undefined, event.goal);
    };
    const onError = (error: Error): void => end(error);
    const onAbort = (): void => {
      session.abort();
      // A running turn announces its own interruption; between turns there is nothing to wait for.
      if (!session.isExecuting()) end();
    };

    session.on('complete', takeReply);
    session.on('interrupted', onInterrupted);
    session.on('error', onError);
    session.on('goal_event', onGoal);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return onAbort();
    begin().catch((error: unknown) =>
      end(error instanceof Error ? error : new Error(String(error))),
    );
  });
}

function describeGoalEnd(goal: IGoalState): string {
  const after = `after ${goal.iterations} iteration(s)`;
  if (goal.status === 'satisfied') return `Goal satisfied ${after}.`;
  if (goal.status === 'stopped') return `Goal stopped: ${goal.stopReason} (${after}).`;
  return `Goal unfinished ${after}.`;
}

/** The agent's last word on what is left, and the host's on what failed. */
function describeRemaining(goal: IGoalState): string[] {
  const reported = goal.progress.at(-1);
  return [
    ...(goal.status !== 'satisfied' && reported?.reason
      ? [`The agent last reported "${reported.signal}": ${reported.reason}`]
      : []),
    ...(goal.verification !== undefined ? [formatGoalVerification(goal.verification)] : []),
  ];
}

async function writeGoalEnd(
  context: IHeadlessGoalContext,
  { goal, reply, error }: IGoalEnd,
  { onEnded }: Pick<IHeadlessGoalOptions, 'onEnded'>,
): Promise<number> {
  const { session, output, outputFormat, readEffort, providerErrorGuidance } = context;
  const sessionId = getSessionId(session);
  const addition = goal === null ? undefined : await endedRun(goal);
  const satisfied =
    error === undefined && goal?.status === 'satisfied' && addition?.failed !== true;
  const summary = goal === null ? '' : describeGoalEnd(goal);

  if (outputFormat === 'text') {
    const report = satisfied ? output.stdout : output.stderr;
    if (error !== undefined) report.write(humanizeApiError(error, providerErrorGuidance) + '\n');
    const lines = goal === null ? [] : [summary, ...describeRemaining(goal)];
    for (const line of lines) report.write(line + '\n');
    if (addition?.text) report.write(addition.text + '\n');
    const effort = satisfied ? readEffort?.() : undefined;
    if (effort !== undefined) output.stdout.write(formatEffortResolution(effort) + '\n');
  } else {
    writeJsonResult(output, sessionId, summary, satisfied ? 'success' : 'error', error, {
      ...effortData(readEffort?.()),
      ...(goal !== null ? { goal, reply } : {}),
      ...addition?.data,
    });
  }
  if (satisfied) return 0;
  return error !== undefined || addition?.failed === true ? 1 : GOAL_NOT_SATISFIED_EXIT_CODE;

  async function endedRun(ended: IGoalState): Promise<IHeadlessGoalAddition | undefined> {
    try {
      return await onEnded?.({ sessionId, goal: ended, reply, history: session.getFullHistory() });
    } catch (failure) {
      // The product's step failed after the work was done; the result still has to be written.
      const message = failure instanceof Error ? failure.message : String(failure);
      return { failed: true, text: message, data: { error: message } };
    }
  }
}
