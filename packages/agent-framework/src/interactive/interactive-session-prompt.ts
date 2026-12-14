/**
 * Prompt turn execution for InteractiveSession.
 *
 * Standalone function that runs one prompt turn, using callbacks to access
 * InteractiveSession state without coupling to the class directly.
 */

import {
  isManagedRunProvider,
  createUserMessage,
  createAssistantMessage,
  createSystemMessage,
  messageToHistoryEntry,
} from '@robota-sdk/agent-core';
import { OWNER_DRIVER_ID } from '@robota-sdk/agent-interface/session';
import { revokeSessionManagedRestart, runJournaledTurn } from '@robota-sdk/agent-session';

import {
  isAbortError,
  buildResult,
  buildInterruptedResult,
  createUsageSummaryEntry,
  collectSpanEntries,
} from './interactive-session-execution.js';
import { preparePromptInput } from './interactive-session-prepare-prompt.js';
import { pushToolSummaryToHistory } from './interactive-session-streaming.js';
import { ATTACHMENT_TITLE_INPUT, promptWithTextAttachments } from './text-attachment-prompt.js';
import { withPeerTurnStatement } from './peer-turn-statement.js';
import { describeModelFallback } from '../routing/model-fallback-chain.js';
import { humanizeApiError } from '../utils/error-humanizer.js';

import type { IToolState, IExecutionResult } from './types.js';
import type { IContextReferenceItem } from '../context/context-reference-inventory.js';
import type { IPromptFileReferenceRecord } from '../context/prompt-file-references.js';
import type { IProviderErrorGuidance } from '../utils/error-humanizer.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type {
  IHistoryEntry,
  IRunTraceContext,
  TProviderCallObservation,
} from '@robota-sdk/agent-core';
import type { ISessionExecutionJournal, Session } from '@robota-sdk/agent-session';
import type {
  ISpanCollector,
  ISpanCollectorOptions,
  IToolBodyTraceObservation,
  IToolPermissionDecisionObservation,
} from './interactive-session-execution.js';
import type {
  IPeerTurnContext,
  ITextAttachment,
  TTurnSource,
} from '@robota-sdk/agent-interface/session';

/**
 * The per-turn optional inputs to a prompt turn: the ephemeral recall block and
 * the `driverId` the turn is attributed to for DISPLAY.
 *
 * The OWNER is elided rather than stamped on every message: every surface already reads an
 * unattributed message as the operator's, so carrying the constant would mark each stored message and
 * change the `run()` call shape for the dominant path to say nothing new. Display only — a driver id
 * is never an authorization input.
 */
export function promptTurnAttribution(
  ephemeralSystemContext?: string,
  driverId?: string,
): { ephemeralSystemContext?: string; driverId?: string } {
  return {
    ...(ephemeralSystemContext !== undefined && { ephemeralSystemContext }),
    ...(driverId !== undefined && driverId !== OWNER_DRIVER_ID && { driverId }),
  };
}

export interface IPromptTurnContext {
  textAttachments?: readonly ITextAttachment[];
  signal?: AbortSignal;
  turnSource?: TTurnSource;
  providerErrorGuidance?: IProviderErrorGuidance;
  promptFileReferenceTag?: string;
  /**
   * An EPHEMERAL per-turn system block (rendered recalled memory) to include in THIS
   * turn's model call only — passed through to `session.run` and never persisted. Absent ⇒ no injection.
   */
  ephemeralSystemContext?: string;
  /**
   * Who drove this turn (`owner`, `agent`, or `peer:<session-id>`), carried to
   * the stored user message so the transcript attributes it. Display only — never authorization.
   */
  driverId?: string;
  /** A peer turn's reply route, as the admitting host set it. */
  peer?: IPeerTurnContext;
  /** Trusted trace context for this prompt's provider calls; absent unless the host configured it. */
  traceContext?: IRunTraceContext;
  getSession: () => Session;
  /** The durable journal managed turns go through; absent when the host keeps none. */
  getExecutionJournal?: () => ISessionExecutionJournal | undefined;
  assertManagedRestartWriter?: (sessionId: string) => void;
  getCwd: () => string;
  getProjectAccess: () => TWorkspaceProjectAccess;
  getHistory: () => IHistoryEntry[];
  getContextReferences: () => readonly IContextReferenceItem[];
  getActiveTools: () => IToolState[];
  recordContextReferenceUsage: (records: readonly IPromptFileReferenceRecord[]) => void;
  recordPromptContextReferences: (records: readonly IPromptFileReferenceRecord[]) => void;
  beginEditCheckpointTurn: (prompt: string) => Promise<void>;
  flushStreaming: () => void;
  clearStreaming: () => void;
  /** Accumulated streamed text of the in-flight turn (preserved on error). */
  getStreamingText: () => string;
  onComplete: (result: IExecutionResult) => void;
  /** Subscribe to the provider calls the session reports for this turn. */
  observeProviderCalls?: ISpanCollectorOptions['observeProviderCalls'];
  onProviderCallCompleted?: (observation: TProviderCallObservation) => void;
  onToolBodyCompleted?: (observation: IToolBodyTraceObservation) => void;
  onToolPermissionDecided?: (observation: IToolPermissionDecisionObservation) => void;
  onQueueSummary?: (summary: ISpanCollector['queueSummary']) => void;
  /** Synchronous, per event: which tool calls reached this turn's own collector. */
  onToolCallObserved?: ISpanCollectorOptions['onToolCallObserved'];
  onCompletionsOmitted?: (counts: { readonly tool: number; readonly permission: number }) => void;
  onInterrupted: (result: IExecutionResult) => void;
  onError: (err: Error) => void;
  onContextUpdate: () => void;
  onWorkspaceUpdated: () => void;
}

export async function executePromptTurn(
  input: string,
  displayInput: string | undefined,
  rawInput: string | undefined,
  ctx: IPromptTurnContext,
): Promise<void> {
  const history = ctx.getHistory();
  // Keep the accepted driver's identity, and where the turn came from, in the persisted display
  // history as well as on the stored message. A TUI history refresh must not relabel an external
  // (or peer) message as the operator, and a session carried elsewhere keeps both. The operator's
  // own turn stays unmarked, as every surface already reads an unmarked message.
  const turnSource =
    ctx.turnSource !== undefined && ctx.turnSource !== 'user' ? ctx.turnSource : undefined;
  const files = ctx.textAttachments;
  const origin = {
    ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
    ...(turnSource !== undefined ? { turnSource } : {}),
    // The display includes the filenames. Keep only the typed text available for the title.
    ...(files?.length ? { [ATTACHMENT_TITLE_INPUT]: input } : {}),
  };
  history.push(
    messageToHistoryEntry(
      createUserMessage(
        displayInput ?? input,
        Object.keys(origin).length > 0 ? { metadata: origin } : {},
      ),
    ),
  );
  ctx.onWorkspaceUpdated();
  const historyBefore = ctx.getSession().getHistory().length;

  // Collect the per-operation span events tools emit during this turn's run, so
  // they can be projected onto history under the owning turn (drained just before its usage-summary).
  const spanCollector = collectSpanEntries(ctx.getSession().getEventService(), {
    ...(ctx.observeProviderCalls ? { observeProviderCalls: ctx.observeProviderCalls } : {}),
    ...(ctx.onToolCallObserved ? { onToolCallObserved: ctx.onToolCallObserved } : {}),
    // Said where the user reads the turn, ahead of the answer the other model gives.
    onProviderFallback: (notice) =>
      history.push(messageToHistoryEntry(createSystemMessage(describeModelFallback(notice)))),
  });

  // Text from outside the owner — an external event or a peer session's message — is received text,
  // not the owner's prompt: it expands no `@path` and attaches no context reference. An external
  // event runs no tool. A peer's message carries no authority, so what the model does with it is
  // decided by the session's ordinary permissions, like its own work.
  const receivedText = ctx.turnSource === 'external' || ctx.turnSource === 'peer';
  const peerTurn = ctx.turnSource === 'peer';
  const noTools = ctx.turnSource === 'external';
  const ephemeralSystemContext = withPeerTurnStatement(
    ctx.ephemeralSystemContext,
    ctx.turnSource,
    ctx.driverId,
    ctx.peer !== undefined,
  );
  try {
    ctx.signal?.throwIfAborted();
    const preparedPrompt = await preparePromptInput(
      input,
      ctx.getProjectAccess(),
      ctx.getCwd(),
      rawInput,
      ctx.getContextReferences(),
      !receivedText,
      ctx.promptFileReferenceTag,
    );
    if (preparedPrompt.promptFileReferenceEntry) {
      history.push(preparedPrompt.promptFileReferenceEntry);
    }
    ctx.recordContextReferenceUsage(preparedPrompt.activeContextReferenceRecords);
    ctx.recordPromptContextReferences(preparedPrompt.promptFileReferenceRecords);
    const modelInput = files?.length
      ? promptWithTextAttachments(preparedPrompt.modelInput, files)
      : preparedPrompt.modelInput;
    const hookInput = preparedPrompt.hookInput ?? (files?.length ? input : undefined);

    await ctx.beginEditCheckpointTurn(displayInput ?? input);
    // Pass per-turn options only when present, preserving the 2-arg call
    // shape for the (dominant) plain path so existing run() call contracts are unchanged.
    const runOptions = {
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      ...(ephemeralSystemContext !== undefined ? { ephemeralSystemContext } : {}),
      ...(ctx.driverId !== undefined ? { driverId: ctx.driverId } : {}),
      ...(turnSource !== undefined ? { turnSource } : {}),
      ...(ctx.traceContext !== undefined ? { traceContext: ctx.traceContext } : {}),
      ...(noTools ? { toolChoice: 'none' as const } : {}),
      ...(peerTurn ? { peerTurn: true } : {}),
    };
    const session = ctx.getSession();
    const executionProvider = session.getExecutionProvider?.();
    const managed = executionProvider !== undefined && isManagedRunProvider(executionProvider);
    const assertWriter = ctx.assertManagedRestartWriter;
    const journal = managed || assertWriter ? ctx.getExecutionJournal?.() : undefined;
    if (!managed && assertWriter) revokeSessionManagedRestart(session, journal, assertWriter);
    // A managed provider runs the whole turn itself and needs a durable tool journal. A model-step
    // provider only retires a saved native position if it starts work on a checkpointed session.
    const response =
      managed && journal !== undefined
        ? await runJournaledTurn(
            session,
            journal,
            modelInput,
            assertWriter === undefined
              ? runOptions
              : { ...runOptions, assertManagedRestartWriter: assertWriter },
            hookInput,
          )
        : Object.keys(runOptions).length > 0
          ? await session.run(modelInput, hookInput, runOptions)
          : await session.run(modelInput, hookInput);
    ctx.flushStreaming();
    pushToolSummaryToHistory({ activeTools: ctx.getActiveTools(), history });
    ctx.clearStreaming();
    const result = buildResult(
      response || '(empty response)',
      ctx.getSession().getHistory(),
      history,
      historyBefore,
      ctx.getSession().getContextState(),
      preparedPrompt.promptFileReferenceRecords,
      ctx.getSession().getModelId(),
      spanCollector.providerCalls,
    );
    history.push(messageToHistoryEntry(createAssistantMessage(result.response)));
    // Drain the turn's spans immediately BEFORE its usage-summary — the usage-summary is
    // the reducer's turn boundary, so spans are recorded ONLY when that boundary exists. Pairing them
    // avoids attributing this turn's spans to a later turn's usage-summary (a usage-less turn drops
    // them rather than misgroup them).
    if (result.usage) {
      for (const spanEntry of spanCollector.entries) history.push(spanEntry);
      history.push(createUsageSummaryEntry(result.usage));
    }
    ctx.onComplete(result);
    ctx.onContextUpdate();
  } catch (err) {
    ctx.flushStreaming();
    if (isAbortError(err)) {
      const result = buildInterruptedResult(
        ctx.getSession().getHistory(),
        history,
        historyBefore,
        ctx.getSession().getContextState(),
        ctx.getSession().getModelId(),
        spanCollector.providerCalls,
      );
      pushToolSummaryToHistory({ activeTools: ctx.getActiveTools(), history });
      ctx.clearStreaming();
      if (result.response)
        history.push(messageToHistoryEntry(createAssistantMessage(result.response)));
      // Spans before the interrupt belong to this (final) turn — pair them with the
      // usage-summary boundary (drop them if this interrupted turn carries no usage, same as above).
      if (result.usage) {
        for (const spanEntry of spanCollector.entries) history.push(spanEntry);
        history.push(createUsageSummaryEntry(result.usage));
      }
      history.push(messageToHistoryEntry(createSystemMessage('Interrupted by user.')));
      ctx.onInterrupted(result);
    } else {
      pushToolSummaryToHistory({ activeTools: ctx.getActiveTools(), history });
      // A mid-stream failure must not evaporate the partial answer — commit it
      // to history marked interrupted before clearing the stream buffer.
      const partial = ctx.getStreamingText();
      ctx.clearStreaming();
      if (partial.trim().length > 0) {
        const partialMessage = createAssistantMessage(partial);
        partialMessage.state = 'interrupted';
        history.push(messageToHistoryEntry(partialMessage));
      }
      const errObj = err instanceof Error ? err : new Error(String(err));
      const errMsg = humanizeApiError(errObj, ctx.providerErrorGuidance);
      // metadata.kind lets transports render a styled error block instead of a plain system note.
      history.push(
        messageToHistoryEntry(
          createSystemMessage(`Error: ${errMsg}`, { metadata: { kind: 'error' } }),
        ),
      );
      ctx.onError(errObj);
    }
  } finally {
    for (const completion of spanCollector.completions) {
      if (completion.kind === 'provider') ctx.onProviderCallCompleted?.(completion.observation);
      else if (completion.kind === 'tool') ctx.onToolBodyCompleted?.(completion.observation);
      else ctx.onToolPermissionDecided?.(completion.observation);
    }
    ctx.onCompletionsOmitted?.(spanCollector.omittedCompletions);
    ctx.onQueueSummary?.(spanCollector.queueSummary);
    // Always unsubscribe the span collector so a completed turn leaves no listener.
    spanCollector.dispose();
  }
}
