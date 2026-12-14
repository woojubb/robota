/**
 * Session run — core execution logic for a single agent turn.
 *
 * Stateless: all mutable state is passed in via IRunContext.
 */

import {
  CONTEXT_ESTIMATE_CHARS_PER_TOKEN,
  createLogger,
  createUserMessage,
  createSystemMessage,
  executionCapabilities,
  getProviderCapabilities,
  modelStepProvider,
  requireCapability,
  runHooks,
  traceEnvFor,
  ExecutionSuspendedError,
  ExecutionRecoveryError,
} from '@robota-sdk/agent-core';

import { MANAGED_AUTO_REFUSAL } from './managed-helper.js';
import {
  assertSessionRunOptions,
  managedRunOptions,
  perTurnRunOptions,
} from './session-run-options.js';
import { createRunObservers } from './session-run-observation.js';

import type { IRunContext } from './session-run-context.js';
export type { IRunContext } from './session-run-context.js';
import type { ISessionRunOptions } from './session-types.js';
import type { IManagedTurnAdmission, THooksConfig } from '@robota-sdk/agent-core';

const logger = createLogger('SessionRun');

/**
 * Execute a single agent turn: run hooks, send message to AI, log results.
 *
 * @param message - The processed message to send to the AI
 * @param rawInput - Optional raw user input (used for hook prompt field)
 * @param ctx - Session state and callbacks
 * @param abortSignal - AbortSignal from the session's AbortController
 */
export async function executeRun(
  message: string,
  rawInput: string | undefined,
  ctx: IRunContext,
  abortSignal: AbortSignal,
  runOptions?: ISessionRunOptions,
  managedTurn?: IManagedTurnAdmission,
): Promise<string> {
  // The turn's own options are refused by name first; the core's table stays the terminal check.
  assertSessionRunOptions(ctx.aiProvider, runOptions);
  const providerCapabilities = executionCapabilities(ctx.aiProvider);
  if (!providerCapabilities.modelRequests)
    ctx.agent.assertManagedRunSupported({
      ...perTurnRunOptions(runOptions),
      signal: abortSignal,
      sessionId: ctx.sessionId,
      maxExecutionRounds: ctx.maxTurns ?? 0,
    });
  const modelBackedHook = Object.values((ctx.hooks ?? {}) as THooksConfig).some((groups) =>
    groups?.some((group) =>
      group.hooks.some((hook) => hook.type === 'prompt' || hook.type === 'agent'),
    ),
  );
  if (modelBackedHook) requireCapability(ctx.aiProvider, 'modelRequests', 'a prompt or agent hook');
  if (
    !providerCapabilities.modelRequests &&
    ctx.permissionMode === 'auto' &&
    ctx.managedAutoAllowed !== true
  )
    throw new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', MANAGED_AUTO_REFUSAL);
  // Command hooks fired on this prompt's path name its root span; hooks elsewhere get nothing.
  const traceContext = runOptions?.traceContext;
  const hookTraceEnv = traceContext
    ? traceEnvFor('hooks', traceContext, traceContext.parentSpanId)
    : undefined;
  ctx.log('user', { content: message });

  // Fire UserPromptSubmit hook before AI processes input
  const hookResult = await runHooks(
    ctx.hooks as THooksConfig | undefined,
    'UserPromptSubmit',
    {
      session_id: ctx.sessionId,
      cwd: ctx.cwd,
      hook_event_name: 'UserPromptSubmit',
      user_message: rawInput ?? message,
      prompt: rawInput ?? message,
      ...(ctx.permissionMode !== undefined && { permission_mode: ctx.permissionMode }),
      ...(ctx.transcriptPath !== undefined && { transcript_path: ctx.transcriptPath }),
      env: {
        CLAUDE_PROJECT_DIR: ctx.cwd,
        CLAUDE_SESSION_ID: ctx.sessionId,
      },
    },
    ctx.hookTypeExecutors,
    hookTraceEnv,
  );

  // Inject hook stdout into user message (e.g., plugin path info)
  const hookStdout = [ctx.sessionStartStdout, hookResult.stdout].filter(Boolean).join('\n');
  const enrichedMessage = hookStdout
    ? `<system-reminder>\n${hookStdout}\n</system-reminder>\n${message}`
    : message;

  // Budget the pending request without putting its new input into the history being summarized.
  const pendingInput = createUserMessage(enrichedMessage);
  const ephemeralSystemContext = runOptions?.ephemeralSystemContext;
  const pendingMessages = [
    pendingInput,
    ...(ephemeralSystemContext?.trim() ? [createSystemMessage(ephemeralSystemContext)] : []),
  ];
  ctx.contextTracker.updateFromHistory(ctx.agent.getHistory());
  // The tracker is built by the compaction capability: without it the trigger is off.
  if (ctx.contextTracker.shouldAutoCompact([...ctx.agent.getHistory(), ...pendingMessages])) {
    if (runOptions?.executionJournal) {
      await ctx.compact(abortSignal, hookTraceEnv, runOptions.executionJournal);
    } else {
      await (hookTraceEnv ? ctx.compact(abortSignal, hookTraceEnv) : ctx.compact(abortSignal));
    }
  }

  // Clear sessionStart stdout after first injection
  ctx.clearSessionStartStdout();

  const history = ctx.agent.getHistory();
  const historyJson = JSON.stringify(history);
  const nativeWebCapabilities = providerCapabilities.modelRequests
    ? getProviderCapabilities(modelStepProvider(ctx.aiProvider, 'the native web tool report'))
    : undefined;
  ctx.log('pre_run', {
    historyLength: history.length,
    historyChars: historyJson.length,
    historyEstTokens: Math.ceil(historyJson.length / CONTEXT_ESTIMATE_CHARS_PER_TOKEN),
    input: enrichedMessage,
    history,
    model: ctx.model,
    provider: ctx.aiProvider.name,
    maxTokens: ctx.contextTracker.getContextState().maxTokens,
    nativeWebSearchSupported: nativeWebCapabilities?.nativeWebTools.webSearch.supported ?? false,
    nativeWebSearchEnabled: nativeWebCapabilities?.nativeWebTools.webSearch.enabled ?? false,
    nativeWebFetchSupported: nativeWebCapabilities?.nativeWebTools.webFetch.supported ?? false,
    nativeWebFetchEnabled: nativeWebCapabilities?.nativeWebTools.webFetch.enabled ?? false,
  });
  ctx.contextTracker.updateFromHistory([...history, ...pendingMessages]);
  ctx.onContextUpdate?.(ctx.contextTracker.getContextState());

  // Reply text reaches the host only when the provider streams it; a callback it cannot feed is not sent.
  const { onTextDelta, ...observers } = createRunObservers(ctx, traceContext);
  const streamsReply = providerCapabilities.replyStreaming;
  let response: string;
  try {
    response = managedTurn
      ? await ctx.agent.runManagedTurn(
          enrichedMessage,
          managedTurn,
          managedRunOptions(runOptions, {
            signal: abortSignal,
            sessionId: ctx.sessionId,
            ...observers,
          }),
        )
      : await ctx.agent.run(enrichedMessage, {
          signal: abortSignal,
          maxExecutionRounds: ctx.maxTurns ?? 0,
          // Thin pass-through of the per-turn options to agent-core.
          ...perTurnRunOptions(runOptions),
          ...observers,
          ...(streamsReply && onTextDelta !== undefined ? { onTextDelta } : {}),
          sessionId: ctx.sessionId,
        });

    // If execution was interrupted (abort fired during execution),
    // throw AbortError so the caller (useSubmitHandler) shows "Cancelled."
    if (abortSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
  } catch (error) {
    if (error instanceof ExecutionSuspendedError) throw error;
    try {
      ctx.log('error', {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? (error.stack ?? '') : '',
        historyLength: ctx.agent.getHistory().length,
      });
    } catch {
      // Diagnostic failure cannot replace the execution error and its recovery classification.
    }
    runHooks(
      ctx.hooks as THooksConfig | undefined,
      'StopFailure',
      {
        session_id: ctx.sessionId,
        cwd: ctx.cwd,
        hook_event_name: 'StopFailure',
        reason: error instanceof Error ? error.message : String(error),
        stop_hook_active: false,
        ...(ctx.permissionMode !== undefined && { permission_mode: ctx.permissionMode }),
        ...(ctx.transcriptPath !== undefined && { transcript_path: ctx.transcriptPath }),
        env: {
          CLAUDE_PROJECT_DIR: ctx.cwd,
          CLAUDE_SESSION_ID: ctx.sessionId,
        },
      },
      ctx.hookTypeExecutors,
      hookTraceEnv,
    ).catch((error) => logger.warn('hook failed', { error }));
    throw error;
  }

  // Log the response and full history structure
  const postHistory = ctx.agent.getHistory();
  const historyStructure = postHistory.map((msg) => {
    const hasToolCalls =
      'toolCalls' in msg && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0;
    const toolCallNames = hasToolCalls
      ? (msg.toolCalls as Array<{ function: { name: string } }>).map((tc) => tc.function.name)
      : [];
    return {
      role: msg.role,
      contentLength: typeof msg.content === 'string' ? msg.content.length : 0,
      hasToolCalls,
      toolCallNames,
      ...(msg.metadata ? { metadata: msg.metadata } : {}),
    };
  });
  ctx.log('assistant', {
    content: response,
    historyLength: postHistory.length,
    estimatedChars: JSON.stringify(postHistory).length,
    history: postHistory,
    historyStructure,
  });

  // Update token usage from the latest assistant message metadata
  ctx.contextTracker.updateFromHistory(postHistory);

  const ctxState = ctx.contextTracker.getContextState();
  ctx.onContextUpdate?.(ctxState);
  ctx.log('context', { ...ctxState });

  // Fire Stop hook after AI response is complete (informational, fire and forget)
  runHooks(
    ctx.hooks as THooksConfig | undefined,
    'Stop',
    {
      session_id: ctx.sessionId,
      cwd: ctx.cwd,
      hook_event_name: 'Stop',
      response: response.substring(0, 500),
      last_assistant_message: response,
      stop_hook_active: false,
      ...(ctx.permissionMode !== undefined && { permission_mode: ctx.permissionMode }),
      ...(ctx.transcriptPath !== undefined && { transcript_path: ctx.transcriptPath }),
      env: {
        CLAUDE_PROJECT_DIR: ctx.cwd,
        CLAUDE_SESSION_ID: ctx.sessionId,
      },
    },
    ctx.hookTypeExecutors,
    hookTraceEnv,
  ).catch((error) => logger.warn('hook failed', { error }));

  return response;
}
