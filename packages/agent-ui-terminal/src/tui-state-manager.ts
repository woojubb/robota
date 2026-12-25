/**
 * TuiStateManager — pure TypeScript rendering state manager.
 *
 * Converts InteractiveSession events into rendering state without a React dependency.
 * The React hook subscribes to onChange and reads state for rendering.
 */

import { TuiSessionNoticeStore } from './tui-session-notice-store.js';

import type { TTuiNoticeInput } from './tui-session-events.js';
import type { IContextWindowState, IHistoryEntry } from '@robota-sdk/agent-core';
import type { IExecutionWorkspaceSnapshot } from '@robota-sdk/agent-interface/execution';
import type {
  IExecutionResult,
  IToolState,
  TInteractiveEventName,
} from '@robota-sdk/agent-interface/session';

/** Debounce interval for streaming text notify (limits renderMarkdown frequency) */
export const STREAMING_DEBOUNCE_MS = 300;
/** With no provider activity for this long while thinking, hint that the
 * connection may be stalled (well under the 120s provider idle timeout). */
const STALL_HINT_MS = 15_000;
/**
 * TUI view of the core context-window state. The token fields are derived from the agent-core
 * SSOT (`IContextWindowState`) via `Pick` so they stay structurally tied to it; `percentage` is an
 * explicit display-facing mirror of `IContextWindowState.usedPercentage`.
 */
export type TContextState = Pick<IContextWindowState, 'usedTokens' | 'maxTokens'> & {
  /** Mirror of `IContextWindowState.usedPercentage`, named for the TUI display layer. */
  percentage?: number;
};

/** The display state of a context window state; the window share is absent when none is known. */
export function toTuiContextState(state: IContextWindowState): TContextState {
  return {
    usedTokens: state.usedTokens,
    ...(state.maxTokens !== undefined && { maxTokens: state.maxTokens }),
    ...(state.usedPercentage !== undefined && { percentage: state.usedPercentage }),
  };
}

/** Create a debounced notify — schedules at most one call per interval. */
function createDebouncedNotify(
  notify: () => void,
  ms: number,
): { schedule: () => void; flush: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule() {
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          notify();
        }, ms);
      }
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

export class TuiStateManager {
  // ── Rendering state ───────────────────────────────────────────
  history: IHistoryEntry[] = [];
  /**
   * Notices this terminal added itself (command results, init errors). They are not in the session's
   * history, so each remembers how many session entries preceded it and is re-inserted there on sync.
   */
  private localNotices: { readonly entry: IHistoryEntry; readonly afterSessionEntries: number }[] =
    [];
  streamingText = '';
  activeTools: IToolState[] = [];
  isThinking = false;
  isAborting = false;
  pendingPrompt: string | null = null;
  contextState: TContextState = { usedTokens: 0 };
  executionWorkspaceSnapshot: IExecutionWorkspaceSnapshot | null = null;
  selectedExecutionEntryId: string | undefined;
  /** Humanized message of the last failed turn; cleared when the next turn starts. */
  lastErrorMessage: string | null = null;
  /** No stream/tool activity for STALL_HINT_MS while thinking. */
  isStalled = false;
  private readonly sessionNoticeStore = new TuiSessionNoticeStore();
  /** Bounded render-only projection; never merged into canonical session history. */
  readonly sessionEventNotices = this.sessionNoticeStore.notices;

  /** Called after any state change. React hook sets this to trigger re-render. */
  onChange: (() => void) | null = null;

  // ── Internal ──────────────────────────────────────────────────
  private streamBuf = '';
  private debouncedStreamNotify = createDebouncedNotify(() => this.notify(), STREAMING_DEBOUNCE_MS);
  private stallTimer: ReturnType<typeof setTimeout> | null = null;

  /** (Re)start the dead-air timer — any provider activity proves the connection is alive. */
  private armStallTimer(): void {
    this.clearStallTimer();
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      this.isStalled = true;
      this.notify();
    }, STALL_HINT_MS);
  }

  private clearStallTimer(): void {
    if (this.stallTimer) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
    if (this.isStalled) {
      this.isStalled = false;
    }
  }

  private notify(): void {
    this.onChange?.();
  }

  // ── Event handlers (InteractiveSession → state) ───────────────

  onTextDelta = (delta: string): void => {
    if (this.isThinking) this.armStallTimer();
    this.streamBuf += delta;
    this.streamingText = this.streamBuf;
    this.debouncedStreamNotify.schedule();
  };

  onToolStart = (state: IToolState): void => {
    // A running tool is legitimate activity, not a stalled provider connection —
    // suppress the dead-air hint for the duration of the tool run (re-armed in onToolEnd).
    this.clearStallTimer();
    this.activeTools = [...this.activeTools, state];
    this.notify();
  };

  onToolEnd = (state: IToolState): void => {
    // Attribute by executionId first — two same-named parallel calls can finish out of
    // start order, and `findLastIndex` by name alone would close the wrong (most recently
    // started, not most recently finished) running entry. Fall back to the name+running-order
    // heuristic only when the event carries no executionId (legacy fixtures / old hosts).
    const idx =
      state.executionId !== undefined
        ? this.activeTools.findIndex((t) => t.executionId === state.executionId && t.isRunning)
        : this.activeTools.findLastIndex((t) => t.toolName === state.toolName && t.isRunning);
    if (idx !== -1) {
      const updated = [...this.activeTools];
      updated[idx] = state;
      this.activeTools = updated;
    }
    // Re-arm the dead-air watch only once no tool is still running and the turn is
    // still in progress — otherwise the provider is again the thing we're waiting on.
    if (this.isThinking && !this.activeTools.some((t) => t.isRunning)) {
      this.armStallTimer();
    }
    this.notify();
  };

  onThinking = (thinking: boolean): void => {
    this.isThinking = thinking;
    if (thinking) {
      // Clear at START of new execution (preserves previous result until next)
      this.debouncedStreamNotify.flush();
      this.streamBuf = '';
      this.streamingText = '';
      this.activeTools = [];
      this.lastErrorMessage = null;
      this.armStallTimer();
    } else {
      this.isAborting = false;
      this.activeTools = [];
      this.clearStallTimer();
    }
    this.notify();
  };

  onComplete = (result: Pick<IExecutionResult, 'contextState'>): void => {
    this.clearStallTimer();
    this.debouncedStreamNotify.flush();
    this.streamBuf = '';
    this.streamingText = '';
    this.activeTools = [];
    this.contextState = toTuiContextState(result.contextState);
    this.notify();
  };

  onInterrupted = (): void => {
    this.clearStallTimer();
    this.debouncedStreamNotify.flush();
    this.streamBuf = '';
    this.streamingText = '';
    this.activeTools = [];
    this.notify();
  };

  onError = (error?: Error): void => {
    // The partial answer is preserved as an interrupted history entry by the framework;
    // clearing the local stream buffer here no longer loses it.
    this.clearStallTimer();
    this.lastErrorMessage = error?.message ?? 'Unknown error';
    this.debouncedStreamNotify.flush();
    this.streamBuf = '';
    this.streamingText = '';
    this.activeTools = [];
    this.notify();
  };

  onContextUpdate = (state: IContextWindowState): void => {
    this.setContextState(toTuiContextState(state));
  };

  // ── State updates from external sources ───────────────────────

  /**
   * Sync history from InteractiveSession — authoritative SSOT replace (no front-windowing).
   * The session history grows monotonically during a session, so Ink `<Static>` (count-based) renders
   * only the newly-appended tail; committed lines already in terminal scrollback are never re-printed.
   */
  syncHistory(entries: IHistoryEntry[]): void {
    if (entries.length === 0) return;
    this.history = this.withLocalNotices(entries);
    this.notify();
  }

  /**
   * A host's history as a terminal attached to it last read it, then the echoes of prompts the host
   * has not recorded yet. Unlike `syncHistory`, an empty history is an answer: the host's session
   * has no entries.
   */
  syncHostHistory(entries: readonly IHistoryEntry[], echoes: readonly IHistoryEntry[]): void {
    this.history = [...this.withLocalNotices(entries), ...echoes];
    this.notify();
  }

  private withLocalNotices(entries: readonly IHistoryEntry[]): IHistoryEntry[] {
    // `<Static>` counts what it already printed, so a local notice dropped here would shift every
    // later index by one and the next committed entry (the assistant's answer) would never print.
    const merged: IHistoryEntry[] = [];
    let next = 0;
    for (const notice of this.localNotices) {
      const upTo = Math.min(notice.afterSessionEntries, entries.length);
      while (next < upTo) merged.push(entries[next++]!);
      merged.push(notice.entry);
    }
    while (next < entries.length) merged.push(entries[next++]!);
    return merged;
  }

  /** Add a notice this terminal owns; it survives the next session-history sync in place. */
  addEntry(entry: IHistoryEntry): void {
    this.localNotices.push({
      entry,
      afterSessionEntries: this.history.length - this.localNotices.length,
    });
    this.history = [...this.history, entry];
    this.notify();
  }

  /** Echo the user's prompt at once; the session's own user entry replaces it on the next sync. */
  addUserEcho(entry: IHistoryEntry): void {
    this.history = [...this.history, entry];
    this.notify();
  }

  clearHistory(): void {
    this.history = [];
    this.localNotices = [];
    this.debouncedStreamNotify.flush();
    this.streamBuf = '';
    this.streamingText = '';
    this.activeTools = [];
    this.notify();
  }

  /** Update pending prompt state */
  setPendingPrompt(prompt: string | null): void {
    this.pendingPrompt = prompt;
    this.notify();
  }

  /** Set aborting flag */
  setAborting(aborting: boolean): void {
    this.isAborting = aborting;
    this.notify();
  }

  /** Update context state */
  setContextState(state: TContextState): void {
    this.contextState = state;
    this.notify();
  }

  addSessionEventNotice(input: TTuiNoticeInput): void {
    this.sessionNoticeStore.add(input);
    this.notify();
  }

  addAttentionRecap(line: string): void {
    this.sessionNoticeStore.addAttentionRecap(line);
    this.notify();
  }

  addSessionEventDeliveryError(error: Error, event: TInteractiveEventName): void {
    this.sessionNoticeStore.addDeliveryError(error, event);
    this.notify();
  }

  syncExecutionWorkspaceSnapshot(snapshot: IExecutionWorkspaceSnapshot): void {
    const currentSelection = this.selectedExecutionEntryId;
    const hasCurrentSelection =
      currentSelection !== undefined &&
      snapshot.entries.some((entry) => entry.id === currentSelection);
    const selectedExecutionEntryId = hasCurrentSelection
      ? currentSelection
      : (snapshot.selectedEntryId ?? snapshot.entries[0]?.id);
    this.executionWorkspaceSnapshot = {
      ...snapshot,
      ...(selectedExecutionEntryId ? { selectedEntryId: selectedExecutionEntryId } : {}),
    };
    this.selectedExecutionEntryId = selectedExecutionEntryId;
    this.notify();
  }

  selectExecutionWorkspaceEntry(entryId: string): void {
    if (!this.executionWorkspaceSnapshot?.entries.some((entry) => entry.id === entryId)) return;
    this.selectedExecutionEntryId = entryId;
    this.executionWorkspaceSnapshot = {
      ...this.executionWorkspaceSnapshot,
      selectedEntryId: entryId,
    };
    this.notify();
  }

  /**
   * Release every timer this manager owns and detach the render callback. Called by the
   * channel's teardown (`stop()`); after dispose the manager must never fire `onChange` or trip the
   * stall hint on a discarded session.
   */
  dispose(): void {
    this.clearStallTimer();
    this.debouncedStreamNotify.flush();
    this.onChange = null;
  }
}
