import { ArrowLeft, ArrowUpRight, X } from 'lucide-react';
import React from 'react';

import { describeExecutionEntryStatus } from '../execution-entry-status.js';

import type { TExecutionDetailStatus } from '../hooks/use-execution-detail.js';
import type {
  IExecutionDetailRecord,
  IExecutionWorkspaceEntry,
} from '@robota-sdk/agent-interface/execution';

const STATUS_TAG_TONE: Record<string, string> = {
  warning: 'bg-warning/15 text-warning',
  destructive: 'bg-destructive/12 text-destructive',
  muted: 'bg-subtle/15 text-subtle',
};

function hasEnded(entry: IExecutionWorkspaceEntry): boolean {
  return entry.status === 'completed' || entry.status === 'failed' || entry.status === 'cancelled';
}

const FOLLOW_BOTTOM_MARGIN_PX = 32;

const RECORD_KIND_LABEL: Record<IExecutionDetailRecord['kind'], string> = {
  message: '',
  tool_activity: 'Tool',
  process_output: 'Output',
  progress: 'Progress',
  result: 'Result',
  error: 'Error',
  group_summary: 'Summary',
};

/**
 * Opening an Agents panel entry — status, what it was asked (one line, from its
 * headline), its transcript so far (paginated via `onLoadMore`) and, once it has one, its result.
 * `entry === null` renders nothing; the caller owns showing/hiding this over the panel.
 */
export function ExecutionDetailSheet({
  entry,
  entries = [],
  onSelect,
  status,
  records,
  error,
  complete,
  onClose,
  onLoadMore,
  onStop,
  onSend,
  inputState,
  onContinue,
  mode = 'live',
  unreadable,
  onShowEarlier,
  onShowLive,
}: {
  entry: IExecutionWorkspaceEntry | null;
  entries?: readonly IExecutionWorkspaceEntry[];
  onSelect?: (id: string) => void;
  status: TExecutionDetailStatus;
  records: readonly IExecutionDetailRecord[];
  error: string | null;
  complete: boolean;
  onClose: () => void;
  onLoadMore: () => void;
  onStop?: () => void;
  onSend?: (prompt: string) => void;
  inputState?: { taskId: string; status: 'pending' | 'sent' | 'failed' };
  onContinue?: () => void;
  mode?: 'live' | 'transcript';
  unreadable?: { locked: number; noKeys: number; doesNotOpen: number };
  onShowEarlier?: () => void;
  onShowLive?: () => void;
}): React.ReactElement | null {
  const [prompt, setPrompt] = React.useState('');
  const submitted = React.useRef<string | null>(null);
  const outputRef = React.useRef<HTMLDivElement | null>(null);
  const followingRef = React.useRef(true);
  const isFork = Boolean(entry?.resumeSessionId && entry.controls.includes('attach'));
  React.useLayoutEffect(() => {
    followingRef.current = true;
  }, [entry?.id, mode]);
  React.useLayoutEffect(() => {
    const output = outputRef.current;
    if (output && isFork && mode === 'live' && followingRef.current) {
      output.scrollTop = output.scrollHeight;
    }
  }, [entry?.id, isFork, mode, records]);
  React.useEffect(() => {
    setPrompt('');
    submitted.current = null;
  }, [entry?.id]);
  React.useEffect(() => {
    if (!entry || inputState?.taskId !== entry.sourceId || inputState.status === 'pending') return;
    if (inputState.status === 'sent' && submitted.current !== null) {
      const sent = submitted.current;
      setPrompt((current) => (current.trim() === sent ? '' : current));
    }
    submitted.current = null;
  }, [entry, inputState]);
  if (!entry) return null;
  const described = describeExecutionEntryStatus(entry);
  const canStop = onStop !== undefined && entry.controls.includes('cancel');
  const ended = hasEnded(entry);
  const group =
    entry.kind === 'background_task'
      ? entries.find(
          (candidate) => candidate.kind === 'background_group' && candidate.id === entry.groupId,
        )
      : undefined;
  const members =
    entry.kind === 'background_group'
      ? entries.filter(
          (candidate) => candidate.kind === 'background_task' && candidate.groupId === entry.id,
        )
      : [];
  const askedLine = entry.headline?.text ?? entry.preview;

  return (
    <div
      role="dialog"
      aria-label={entry.title}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
      }}
      className={`agent-ui absolute inset-y-0 right-0 z-30 flex max-w-full flex-col overflow-hidden border-l border-subtle/20 bg-background shadow-2xl shadow-black/40 ${
        members.length > 0 ? 'w-[42rem]' : 'w-96'
      }`}
    >
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-subtle/15 px-4 py-3">
        {group && group.controls.includes('select') && onSelect && (
          <button
            type="button"
            aria-label="Back to group"
            title="Back to group"
            disabled={prompt.length > 0}
            onClick={() => onSelect(group.id)}
            className="rounded-md p-1 text-muted-foreground hover:bg-card disabled:opacity-50"
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">
          {entry.title}
        </span>
        {described && (
          <span
            className={`flex-shrink-0 rounded-md px-1.5 py-px text-[12px] ${STATUS_TAG_TONE[described.tone]}`}
          >
            {described.label}
          </span>
        )}
        {canStop && (
          <button
            type="button"
            aria-label={`Stop ${entry.title}`}
            onClick={onStop}
            className="flex-shrink-0 rounded-md px-1.5 py-px text-[12px] text-subtle hover:bg-destructive/10 hover:text-destructive"
          >
            Stop
          </button>
        )}
        <button
          type="button"
          aria-label="Close"
          aria-keyshortcuts="Escape"
          onClick={onClose}
          className="flex-shrink-0 rounded-md p-1 text-subtle hover:bg-card hover:text-foreground"
        >
          <X size={16} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      {askedLine && (
        <p className="flex-shrink-0 border-b border-subtle/15 px-4 py-2.5 text-[13px] leading-snug text-muted-foreground">
          {askedLine}
        </p>
      )}
      {entry.deniedToolCalls !== undefined && entry.deniedToolCalls > 0 && (
        <p className="flex-shrink-0 px-4 pt-2 text-[12px] text-warning">
          {entry.deniedToolCalls} tool {entry.deniedToolCalls === 1 ? 'call was' : 'calls were'}{' '}
          refused.
        </p>
      )}

      {isFork && onShowEarlier && onShowLive && (
        <div className="flex gap-3 border-b border-subtle/15 px-4 py-2 text-[12px]">
          <button type="button" onClick={onShowLive} disabled={mode === 'live'}>
            Live output
          </button>
          <button type="button" onClick={onShowEarlier} disabled={mode === 'transcript'}>
            Earlier output
          </button>
        </div>
      )}
      <div
        ref={outputRef}
        role={isFork ? (mode === 'live' ? 'log' : 'region') : undefined}
        aria-label={
          isFork ? (mode === 'live' ? 'Live fork output' : 'Earlier fork output') : undefined
        }
        aria-live={isFork && mode === 'live' ? 'polite' : undefined}
        aria-relevant={isFork && mode === 'live' ? 'additions text' : undefined}
        aria-atomic={isFork && mode === 'live' ? false : undefined}
        tabIndex={isFork ? 0 : undefined}
        onScroll={(event) => {
          if (!isFork || mode !== 'live') return;
          const output = event.currentTarget;
          followingRef.current =
            output.scrollHeight - output.scrollTop - output.clientHeight <= FOLLOW_BOTTOM_MARGIN_PX;
        }}
        className="flex-1 space-y-2 overflow-y-auto px-4 py-3"
      >
        {members.length > 0 && onSelect && (
          <section aria-label="Compare results" className="space-y-2 pb-2">
            <h3 className="text-[13px] font-medium text-muted-foreground">Compare results</h3>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] gap-2">
              {members.map((member) => {
                const label = describeExecutionEntryStatus(member);
                const selectable = member.controls.includes('select');
                return (
                  <button
                    key={member.id}
                    type="button"
                    disabled={!selectable}
                    onClick={() => onSelect(member.id)}
                    className="flex min-w-0 flex-col items-start gap-2 rounded-xl border border-subtle/20 bg-card p-3 text-left enabled:hover:border-accent focus-visible:outline-accent"
                  >
                    <span className="flex w-full items-start gap-2 text-sm font-medium text-foreground">
                      <bdi className="min-w-0 flex-1 break-words">{member.title}</bdi>
                      {selectable && <ArrowUpRight size={16} aria-hidden="true" />}
                    </span>
                    {label && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-xs ${STATUS_TAG_TONE[label.tone]}`}
                      >
                        {label.label}
                      </span>
                    )}
                    <bdi className="w-full whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted-foreground">
                      {hasEnded(member)
                        ? member.preview || member.headline?.text
                        : member.currentAction || member.preview || member.headline?.text}
                    </bdi>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        {records.map((record) => (
          <div key={record.id} className="text-[13px] leading-relaxed text-foreground">
            {RECORD_KIND_LABEL[record.kind] && (
              <span className="mr-1.5 text-[11px] font-medium uppercase tracking-wide text-subtle">
                {RECORD_KIND_LABEL[record.kind]}
              </span>
            )}
            <span className="whitespace-pre-wrap break-words">{record.text}</span>
          </div>
        ))}
        {status === 'loading' && records.length === 0 && (
          <p className="text-[13px] text-subtle">Loading…</p>
        )}
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        {unreadable && (
          <p className="text-[12px] text-warning">
            Some records could not be read: {unreadable.locked} locked, {unreadable.noKeys} without
            keys, {unreadable.doesNotOpen} unavailable.
          </p>
        )}
        {(!isFork || mode === 'transcript') && !complete && status !== 'loading' && (
          <button
            type="button"
            onClick={onLoadMore}
            className="text-[12px] text-subtle underline hover:text-foreground"
          >
            Load more
          </button>
        )}
        {(!isFork || mode === 'transcript') &&
          !complete &&
          status === 'loading' &&
          records.length > 0 && <p className="text-[12px] text-subtle">Loading more…</p>}
      </div>
      {isFork && !ended && entry.controls.includes('send') && onSend && (
        <form
          className="border-t border-subtle/15 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!prompt.trim() || submitted.current !== null || inputState?.status === 'pending')
              return;
            submitted.current = prompt.trim();
            onSend(submitted.current);
          }}
        >
          <textarea
            aria-label="Message the fork"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            className="w-full rounded border border-subtle/20 bg-background p-2 text-foreground"
          />
          <button type="submit" disabled={!prompt.trim() || inputState?.status === 'pending'}>
            Send to fork
          </button>
        </form>
      )}
      {isFork && ended && onContinue && (
        <button
          type="button"
          onClick={onContinue}
          className="border-t border-subtle/15 p-3 text-foreground"
        >
          Continue as session
        </button>
      )}
    </div>
  );
}
