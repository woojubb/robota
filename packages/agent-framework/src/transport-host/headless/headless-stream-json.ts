import { randomId } from '@robota-sdk/agent-core';

import type { IHeadlessOutput } from './headless-output.js';
import type { IHeadlessSession } from './headless-session.js';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type { TBackgroundJobGroupEvent } from '@robota-sdk/agent-interface/execution';
import type { TBackgroundTaskEvent } from '@robota-sdk/agent-interface/execution';
import type { IExecutionResult, IGoalEvent } from '@robota-sdk/agent-interface/session';

type TSlashCommandExecution =
  | { readonly kind: 'not-slash' }
  | { readonly kind: 'command-result'; readonly result: ICommandResult }
  | { readonly kind: 'session-execution' };

function parseSlashCommand(prompt: string): { name: string; args: string } | null {
  const trimmed = prompt.trimStart();
  if (!trimmed.startsWith('/')) return null;
  const withoutSlash = trimmed.slice(1);
  const [name = '', ...args] = withoutSlash.split(/\s+/);
  if (name.length === 0) return null;
  return { name, args: args.join(' ') };
}

export async function executeSlashCommandIfPresent(
  session: IHeadlessSession,
  prompt: string,
): Promise<TSlashCommandExecution> {
  const command = parseSlashCommand(prompt);
  if (!command) return { kind: 'not-slash' };

  const result = await session.executeCommand(command.name, command.args);
  if (result) {
    // `data.sessionExecution` is the requester-local "a session turn is now running" hint.
    if (result.data?.['sessionExecution'] === true) {
      return { kind: 'session-execution' };
    }
    return { kind: 'command-result', result };
  }
  return {
    kind: 'command-result',
    result: { message: `Unknown command "/${command.name}".`, success: false },
  };
}

type TStreamJsonEvent =
  | {
      type: 'content_block_delta';
      delta: { type: 'text_delta'; text: string };
    }
  | {
      type: 'background_task_event';
      background_task_event: TBackgroundTaskEvent;
    }
  | {
      type: 'background_job_group_event';
      background_job_group_event: TBackgroundJobGroupEvent;
    }
  | {
      type: 'goal_event';
      goal_event: IGoalEvent;
    };

export function writeStreamJsonEvent(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  getSessionId: (s: IHeadlessSession) => string,
  event: TStreamJsonEvent,
): void {
  const line = JSON.stringify({
    type: 'stream_event',
    event,
    session_id: getSessionId(session),
    uuid: randomId(),
  });
  output.stdout.write(line + '\n');
}

/** Writes the session's live events as stream-json lines until the returned function is called. */
export function streamSessionEvents(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  getSessionId: (s: IHeadlessSession) => string,
): () => void {
  const emit = (event: TStreamJsonEvent): void =>
    writeStreamJsonEvent(output, session, getSessionId, event);
  const onTextDelta = (text: string): void =>
    emit({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
  const onBackgroundTaskEvent = (event: TBackgroundTaskEvent): void =>
    emit({ type: 'background_task_event', background_task_event: event });
  const onBackgroundJobGroupEvent = (event: TBackgroundJobGroupEvent): void =>
    emit({ type: 'background_job_group_event', background_job_group_event: event });

  session.on('text_delta', onTextDelta);
  session.on('background_task_event', onBackgroundTaskEvent);
  session.on('background_job_group_event', onBackgroundJobGroupEvent);
  return () => {
    session.off('text_delta', onTextDelta);
    session.off('background_task_event', onBackgroundTaskEvent);
    session.off('background_job_group_event', onBackgroundJobGroupEvent);
  };
}

export function subscribeStreamJsonEvents(
  output: IHeadlessOutput,
  session: IHeadlessSession,
  getSessionId: (s: IHeadlessSession) => string,
  writeJsonResult: (
    sessionId: string,
    result: string,
    subtype: 'success' | 'error',
    error?: Error,
  ) => void,
  resolve: (exitCode: number) => void,
): () => void {
  const stopStream = streamSessionEvents(output, session, getSessionId);
  const cleanup = (): void => {
    stopStream();
    session.off('complete', onEnded);
    session.off('interrupted', onEnded);
    session.off('error', onError);
  };

  const onEnded = (result: IExecutionResult): void => {
    cleanup();
    writeJsonResult(getSessionId(session), result.response, 'success');
    resolve(0);
  };
  const onError = (error: Error): void => {
    cleanup();
    writeJsonResult(getSessionId(session), '', 'error', error);
    resolve(1);
  };

  session.on('complete', onEnded);
  session.on('interrupted', onEnded);
  session.on('error', onError);
  return cleanup;
}
