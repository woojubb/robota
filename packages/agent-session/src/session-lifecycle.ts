/**
 * Session lifecycle helpers — provider configuration and session start hooks.
 *
 * All functions receive their dependencies explicitly.
 */

import { runHooks, createLogger } from '@robota-sdk/agent-core';

import type { TSessionLogData } from './session-logger.js';
import type { ISessionOptions } from './session-types.js';
import type {
  TExecutionProvider,
  TSessionEndReason,
  THooksConfig,
  IHookInput,
  IHookTypeExecutor,
} from '@robota-sdk/agent-core';

const logger = createLogger('SessionLifecycle');

/**
 * Wire the session's server tool log onto the provider. Mutates the provider object in-place.
 * Which hosted tools a provider runs is decided where it is constructed, never here.
 */
export function configureProvider(
  provider: TExecutionProvider,
  _options: ISessionOptions,
  log: (event: string, data: TSessionLogData) => void,
): void {
  // Wire server tool logging
  if ('onServerToolUse' in provider) {
    (
      provider as { onServerToolUse?: (name: string, input: Record<string, string>) => void }
    ).onServerToolUse = (name: string, input: Record<string, string>) => {
      log('server_tool', { tool: name, ...input });
    };
  }
}

/**
 * Fire SessionStart hook asynchronously.
 * Calls onStdout when the hook produces stdout (used to seed the first run()).
 * The promise settles when the hook has ended and never rejects.
 */
export function fireSessionStartHook(
  sessionId: string,
  cwd: string,
  hooks: Record<string, unknown> | undefined,
  hookTypeExecutors: readonly IHookTypeExecutor[],
  onStdout: (stdout: string) => void,
  permissionMode?: string,
  transcriptPath?: string,
): Promise<void> {
  const hookInput: IHookInput = {
    session_id: sessionId,
    cwd,
    hook_event_name: 'SessionStart',
    ...(permissionMode !== undefined && { permission_mode: permissionMode }),
    ...(transcriptPath !== undefined && { transcript_path: transcriptPath }),
    env: {
      CLAUDE_PROJECT_DIR: cwd,
      CLAUDE_SESSION_ID: sessionId,
    },
  };
  return runHooks(hooks as THooksConfig | undefined, 'SessionStart', hookInput, hookTypeExecutors)
    .then((result) => {
      if (result.stdout) {
        onStdout(result.stdout);
      }
    })
    .catch((error) => logger.warn('SessionStart hook failed', { error }));
}

/** Fire SessionEnd hook and wait for hook completion before process exit. */
export async function fireSessionEndHook(
  sessionId: string,
  cwd: string,
  reason: TSessionEndReason,
  hooks: Record<string, unknown> | undefined,
  hookTypeExecutors: readonly IHookTypeExecutor[],
  permissionMode?: string,
  transcriptPath?: string,
): Promise<void> {
  const hookInput: IHookInput = {
    session_id: sessionId,
    cwd,
    hook_event_name: 'SessionEnd',
    reason,
    ...(permissionMode !== undefined && { permission_mode: permissionMode }),
    ...(transcriptPath !== undefined && { transcript_path: transcriptPath }),
    env: {
      CLAUDE_PROJECT_DIR: cwd,
      CLAUDE_SESSION_ID: sessionId,
    },
  };
  await runHooks(hooks as THooksConfig | undefined, 'SessionEnd', hookInput, hookTypeExecutors);
}
