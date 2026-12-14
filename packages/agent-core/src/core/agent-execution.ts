/**
 * Execution methods (run, runStream) for the ConversationAgent agent.
 */
import { ExecutionSuspendedError } from '../utils/execution-suspended-error';
import { AGENT_EVENTS } from '../agents/constants';

import type {
  TUniversalMessage,
  TAgentExecutionConfig as IAgentConfig,
  IRunOptions,
} from '../interfaces/agent';
import type { IManagedTurnAdmission } from '../interfaces/managed-provider';
import type { IAgentEventData } from '../interfaces/event-service';
import type { ExecutionService } from '../services/execution-service';
import type { IExecutionContext } from '../services/execution-types';
import type { ILogger } from '../utils/logger';

/** Dependencies required by the execution helpers. @internal */
export interface IAgentExecutionDeps {
  readonly conversationId: string;
  readonly config: IAgentConfig;
  readonly logger: ILogger;
  getHistory(): TUniversalMessage[];
  getExecutionService(): ExecutionService;
  emitAgentEvent(eventType: string, data: Omit<IAgentEventData, 'timestamp'>): void;
}

function buildRunContext(
  deps: IAgentExecutionDeps,
  options: IRunOptions,
  managedTurn?: IManagedTurnAdmission,
): Partial<IExecutionContext> {
  return {
    conversationId: deps.conversationId,
    ...(options.sessionId && { sessionId: options.sessionId }),
    ...(options.userId && { userId: options.userId }),
    ...(options.driverId && { driverId: options.driverId }),
    ...(options.turnSource && { turnSource: options.turnSource }),
    ...(options.metadata && { metadata: options.metadata }),
    ...(options.signal && { signal: options.signal }),
    awaitProviderSettlement: options.awaitProviderSettlement,
    ...(options.onTextDelta && { onTextDelta: options.onTextDelta }),
    ...(options.onThinkingDelta && { onThinkingDelta: options.onThinkingDelta }),
    ...(options.onExecutionEvent && { onExecutionEvent: options.onExecutionEvent }),
    ...(options.executionJournal && { executionJournal: options.executionJournal }),
    ...(managedTurn && { managedTurn }),
    ...(options.maxExecutionRounds !== undefined && {
      maxExecutionRounds: options.maxExecutionRounds,
    }),
    ...(options.maxSameToolInputs !== undefined && {
      maxSameToolInputs: options.maxSameToolInputs,
    }),
    ...(options.allowToolOnlyCompletion !== undefined && {
      allowToolOnlyCompletion: options.allowToolOnlyCompletion,
    }),
    ...(options.maxTokens !== undefined && { maxTokens: options.maxTokens }),
    ...(options.temperature !== undefined && { temperature: options.temperature }),
    ...(options.toolChoice !== undefined && { toolChoice: options.toolChoice }),
    ...(options.withholdHostedTools === true && { withholdHostedTools: true }),
    ...(options.ephemeralSystemContext !== undefined && {
      ephemeralSystemContext: options.ephemeralSystemContext,
    }),
    ...(options.traceContext !== undefined && { traceContext: options.traceContext }),
  };
}

/** Execute a single conversation turn. @internal */
export async function agentRun(
  deps: IAgentExecutionDeps,
  input: string,
  options: IRunOptions = {},
  configOverrides?: Partial<IAgentConfig>,
  managedTurn?: IManagedTurnAdmission,
): Promise<string> {
  try {
    deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_START, {});

    deps.logger.debug('Starting ConversationAgent execution', {
      inputLength: input.length,
      conversationId: deps.conversationId,
      sessionId: options.sessionId || 'none',
      userId: options.userId || 'none',
      hasMetadata: !!options.metadata,
    });

    const messages = deps.getHistory();
    const executionConfig: IAgentConfig = { ...deps.config, ...configOverrides };

    const result = await deps
      .getExecutionService()
      .execute(input, messages, executionConfig, buildRunContext(deps, options, managedTurn));

    deps.logger.debug('ConversationAgent execution completed', {
      success: result.success,
      duration: result.duration,
      tokensUsed: result.tokensUsed,
      toolsExecuted: result.toolsExecuted,
      interrupted: result.interrupted,
    });

    if (result.interrupted) {
      deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_COMPLETE, {});
      return result.response;
    }

    if (!result.success) {
      // Every failed result must carry its error (SPEC invariant); a missing
      // error here is a contract violation, not a reason to fall through to the response.
      throw (
        result.error ??
        new Error(
          '[STRICT-POLICY] Failed execution result missing error field — every success:false result must carry error',
        )
      );
    }

    deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_COMPLETE, {});
    return result.response;
  } catch (error) {
    if (error instanceof ExecutionSuspendedError) throw error;
    deps.logger.error('ConversationAgent execution failed', {
      error: error instanceof Error ? error.message : String(error),
      conversationId: deps.conversationId,
    });
    deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_ERROR, {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** Execute a streaming conversation turn. @internal */
export async function* agentRunStream(
  deps: IAgentExecutionDeps,
  input: string,
  options: IRunOptions = {},
  configOverrides?: Partial<IAgentConfig>,
): AsyncGenerator<string, string, undefined> {
  let suspended = false;
  try {
    deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_START, {});

    deps.logger.debug('Starting ConversationAgent streaming execution', {
      inputLength: input.length,
      conversationId: deps.conversationId,
      sessionId: options.sessionId || 'none',
      userId: options.userId || 'none',
      hasMetadata: !!options.metadata,
    });

    const messages = deps.getHistory();
    const executionConfig: IAgentConfig = { ...deps.config, ...configOverrides };

    // The streaming context is built by the SAME buildRunContext as the round
    // path — the historical inline construction dropped signal/onTextDelta/onExecutionEvent
    // (and every run option added after it), making the public streaming API uncancellable.
    const stream = deps
      .getExecutionService()
      .executeStream(input, messages, executionConfig, buildRunContext(deps, options));

    // `yield*` rather than a manual loop -- it forwards `.return()` to the delegated
    // generator, which is what makes the adapter's abort-on-abandonment fire when a consumer breaks
    // out. It also carries the turn's final assistant text out as this generator's return value, so
    // `runStream` answers what `run` answers instead of making every caller re-accumulate deltas.
    const result = yield* stream;

    if (!result.success) {
      // The SAME rule holds on both entry points: `execute` reports a
      // failed turn by resolving with `success: false` and an error, and the caller throws it. The
      // streaming path used to reject from inside its own engine instead, which is how the two
      // could disagree about what a failed run looks like.
      throw (
        result.error ??
        new Error(
          '[STRICT-POLICY] Failed execution result missing error field — every success:false result must carry error',
        )
      );
    }
    return result.response;
  } catch (error) {
    if (error instanceof ExecutionSuspendedError) {
      suspended = true;
      throw error;
    }
    deps.logger.error('ConversationAgent streaming execution failed', {
      error: error instanceof Error ? error.message : String(error),
      conversationId: deps.conversationId,
    });
    deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_ERROR, {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    if (!suspended) deps.emitAgentEvent(AGENT_EVENTS.EXECUTION_COMPLETE, {});
  }
}
