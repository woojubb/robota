/**
 * useTuiChannel — React hook that subscribes to the bounded TUI channel port.
 */

import { useState, useEffect, useCallback } from 'react';

import type { ITuiAppChannelPort, ITuiChannelSnapshot } from '../tui-app-channel-port.js';
import type { IHistoryEntry, TSessionEndReason } from '@robota-sdk/agent-core';
import type { IExecutionDetailCursor } from '@robota-sdk/agent-interface/execution';

/** The hook normalizes optional host state and binds commands to this channel. */
export interface ITuiChannelState extends ITuiChannelSnapshot {
  uiEventPort: ReturnType<ITuiAppChannelPort['getSessionUiEventPort']>;
  commandQueryPort: ReturnType<ITuiAppChannelPort['getCommandQueryPort']>;
  hostSessions: ITuiChannelSnapshot['hostSessions'];
  hostLockedSessionCount: number;
  transcriptGeneration: number;
  readOnly: boolean;
  attached: boolean;
  addEntry: ITuiAppChannelPort['addEntry'];
  handleSubmit: ITuiAppChannelPort['handleInput'];
  handleAbort: ITuiAppChannelPort['abort'];
  handleCancelQueue: ITuiAppChannelPort['cancelQueue'];
  handleStopWaitingLoop: ITuiAppChannelPort['stopWaitingSelfPacedLoop'];
  handleShutdown: (reason?: TSessionEndReason) => Promise<void>;
  sendAgentJob: ITuiAppChannelPort['sendAgentJob'];
  resolveUserAction: ITuiAppChannelPort['resolveUserAction'];
  getRuntimeStatusSnapshot: ITuiAppChannelPort['getRuntimeStatusSnapshot'];
  selectExecutionWorkspaceEntry: ITuiAppChannelPort['selectExecutionWorkspaceEntry'];
  readExecutionWorkspaceDetail: ITuiAppChannelPort['readExecutionWorkspaceDetail'];
}

interface IHistoryReadableSession {
  getFullHistory(): IHistoryEntry[];
}

interface IHistorySyncManager {
  syncHistory(entries: IHistoryEntry[]): void;
}

export function applyCompactEventToManager(
  interactiveSession: IHistoryReadableSession,
  manager: IHistorySyncManager,
): void {
  manager.syncHistory(interactiveSession.getFullHistory());
}

export function useTuiChannel(channel: ITuiAppChannelPort): ITuiChannelState {
  const [, forceRender] = useState(0);

  useEffect(() => channel.subscribe(() => forceRender((n) => n + 1)), [channel]);
  const snapshot = channel.getSnapshot();

  // These are consumed in `useEffect` dependency arrays in App. `channel` is stable
  // (created once), so memoize them — a fresh closure each render made the detail-loading effect
  // re-run every render and `setState`-loop ("Maximum update depth exceeded") whenever a background
  // entry was selected.
  const selectExecutionWorkspaceEntry = useCallback(
    (id: string) => channel.selectExecutionWorkspaceEntry(id),
    [channel],
  );
  const readExecutionWorkspaceDetail = useCallback(
    (id: string, cursor?: IExecutionDetailCursor) =>
      channel.readExecutionWorkspaceDetail(id, cursor),
    [channel],
  );

  return {
    ...snapshot,
    uiEventPort: channel.getSessionUiEventPort(),
    commandQueryPort: channel.getCommandQueryPort(),
    addEntry: (entry) => channel.addEntry(entry),
    hostSessions: snapshot.hostSessions,
    hostLockedSessionCount: snapshot.hostLockedSessionCount ?? 0,
    transcriptGeneration: snapshot.transcriptGeneration ?? 0,
    readOnly: snapshot.readOnly === true,
    attached: snapshot.attached === true,
    handleSubmit: (input) => channel.handleInput(input),
    handleAbort: () => channel.abort(),
    handleCancelQueue: () => channel.cancelQueue(),
    handleStopWaitingLoop: () => channel.stopWaitingSelfPacedLoop(),
    handleShutdown: (reason) => channel.shutdown({ reason }),
    sendAgentJob: (taskId, input) => channel.sendAgentJob(taskId, input),
    resolveUserAction: (request, response) => channel.resolveUserAction(request, response),
    getRuntimeStatusSnapshot: (fallback) => channel.getRuntimeStatusSnapshot(fallback),
    selectExecutionWorkspaceEntry,
    readExecutionWorkspaceDetail,
  };
}
