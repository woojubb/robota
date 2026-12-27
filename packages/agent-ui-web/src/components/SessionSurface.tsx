import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AppViewHostContext } from '../app-view/host-context.js';
import { useProductIdentity } from '../product-identity.js';
import { AgentActivityPanel } from './AgentActivityPanel.js';
import { AgentSwitcherSheet } from './AgentSwitcherSheet.js';
import { ProductMark, ProductWordmark } from './Brand.js';
import { Composer, GoalBar } from './Composer.js';
import { ConversationView } from './ConversationView.js';
import { Dialog } from './Dialog.js';
import { ExecutionDetailSheet } from './ExecutionDetailSheet.js';
import { HelpSheet } from './HelpSheet.js';
import { PermissionPrompt } from './PermissionPrompt.js';
import { PersonalUsageDashboard } from './PersonalUsageDashboard.js';
import { ProjectPanel } from './ProjectPanel.js';
import { SessionSidebar, SessionSidebarRail, sessionTitle } from './SessionSidebar.js';
import { ConnectionBanner, SessionNotices, SessionTitleBar } from './SessionSurfaceChrome.js';
import { SettingsScreen } from './SettingsScreen.js';
import { NARROW_WINDOW_QUERY, useMediaQuery } from '../hooks/use-media-query.js';

import type { IComposerHandle, IPickedFile } from './Composer.js';
import type { TSessionView } from './SessionSurfaceChrome.js';
import type { IWsSessionState } from '../hooks/useSessionClient.js';
import type { TBrowserAttachmentDrafts } from './use-browser-attachments.js';

/**
 * The desktop session shell — the GUI analog of the TUI's presentation. Pure presentation over an
 * `IWsSessionState`: no hooks, no transport, no session/command/permission logic — it renders the
 * reconstructed session and forwards user intent through the reducer's `send`/`answer*`. The session
 * sidebar runs the full height on the left once the host has listed its sessions (a host that cannot
 * has none); beside it the title bar, the conversation, the pending question docked above the
 * composer, and the background-activity rail on the right when work runs beside the conversation.
 */

/** The column every part of the conversation shares, so messages, prompt and composer line up. */
const COLUMN = 'mx-auto w-full max-w-[760px] px-6';

const APP_VIEW_HOST_VERSION = '1.0.0';

/**
 * Designed empty state shown before the first turn. Renders in the same slot as `ConversationView`
 * (never together), so it carries the same `main` landmark and label — nothing
 * above this slot supplies one.
 */
function EmptyState({ connected, desktop }: { connected: boolean; desktop: boolean }): React.ReactElement {
  return (
    <main className="flex h-full items-center justify-center" aria-label="Conversation">
      <div className="gui-rise flex max-w-[440px] flex-col items-center gap-4 px-8 text-center">
        <ProductMark size={40} />
        <h2 className="text-[26px] font-semibold tracking-[-0.02em] text-foreground">
          What are we working on?
        </h2>
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          {desktop ? (
            'Describe a task or ask a question. You can review requests for permission here.'
          ) : (
            <>
              {connected ? 'Session connected. Send a message to start — the' : 'The'} agent works in
              the host runtime and asks you here before anything that needs your permission.
            </>
          )}
        </p>
      </div>
    </main>
  );
}

/**
 * Shown in place of the conversation while `sessionStatus.setupRequired` holds: the
 * session is running (the GUI itself connected fine), but has no provider to reply with yet. "Set up
 * provider" runs `/provider add` as a command; its questions dock above where the composer would be
 * (the same `PermissionPrompt` any ask uses), and the panel clears itself once the session reports a
 * real provider, live — no restart, no reload.
 *
 * Renders in the same slot as `ConversationView`/`EmptyState` (never together), so it carries the
 * page's `main` landmark here too — nothing above this slot supplies one.
 */
function SetupPanel({
  onSetUp,
  disabled,
}: {
  onSetUp: () => void;
  disabled: boolean;
}): React.ReactElement {
  return (
    <main className="flex h-full items-center justify-center" aria-label="Set up a provider">
      <div className="gui-rise flex max-w-[440px] flex-col items-center gap-4 px-8 text-center">
        <ProductMark size={40} />
        <h2 className="text-[26px] font-semibold tracking-[-0.02em] text-foreground">
          Connect a model provider to start.
        </h2>
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          Choose a provider and model to start. Enter a key if your provider requires one. You can
          add more providers or change them later the same way.
        </p>
        <button
          type="button"
          onClick={onSetUp}
          disabled={disabled}
          className="rounded-lg bg-primary px-4 py-2 text-[14px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
        >
          Set up provider
        </button>
      </div>
    </main>
  );
}

/**
 * The full desktop layout over an `IWsSessionState`. `surface` is an optional label shown next to the
 * mark (e.g. "app").
 */
export function SessionSurface({
  state,
  surface,
  personalUsageEnabled: personalUsageRequested = false,
  sessionNavigation = true,
  draftMode = 'persistent',
  onReconnect,
  onHostedRetry,
  pickFiles,
  getPathForFile,
  browserTextAttachments = false,
  sessionBoundComposer = false,
  onOpenMemoryInEditor,
  onOpenModelSettings,
  appViewSandboxUrl,
}: {
  state: IWsSessionState & { connectionEpoch?: number };
  surface?: string;
  /** Desktop shells opt in; embedded/session-only surfaces keep their existing chat-only contract. */
  personalUsageEnabled?: boolean;
  /** A panel bound to one conversation can hide the shared session directory controls. */
  sessionNavigation?: boolean;
  /** Secure desktop discards unsent text and attachment paths when the session closes. */
  draftMode?: 'persistent' | 'volatile';
  /**
   * Present only when the host can restart the runtime after the connection is lost for good (the
   * desktop app); absent in the browser, where the banner says how to reopen it instead.
   */
  onReconnect?: () => Promise<void>;
  onHostedRetry?: () => void;
  /** Forwarded to the composer's attach button — present only on the desktop app. */
  pickFiles?: () => Promise<readonly IPickedFile[]>;
  /** Forwarded to the composer's drag-and-drop — present only on the desktop app. */
  getPathForFile?: (file: File) => string;
  /** Enable browser File uploads only for a matching host that accepts them. */
  browserTextAttachments?: boolean;
  /** Keep this product's composer commands and prompts on the chat shown to the user. */
  sessionBoundComposer?: boolean;
  /**
   * The Project panel's memory "Open in editor" action — present only when the host can open a file
   * in an external editor (the desktop app). Absent in the browser, where the action
   * itself is hidden (only shown "if the host supports it").
   */
  onOpenMemoryInEditor?: (path: string) => void;
  /** Hosts with their own provider settings use this in place of the shared model picker and settings. */
  onOpenModelSettings?: () => void;

  appViewSandboxUrl?: string;
}): React.ReactElement {
  // An observer sees the session but changes nothing; the host stays the authority, this is presentation.
  const readOnly = state.role === 'observe';
  const browserAttachmentDrafts = useRef<TBrowserAttachmentDrafts>(new Map());
  useLayoutEffect(() => {
    if (readOnly || !browserTextAttachments || draftMode === 'volatile')
      browserAttachmentDrafts.current.clear();
  }, [readOnly, browserTextAttachments, draftMode]);
  const openingChat = state.openingChat === true;
  const connected = state.status === 'connected' && state.sessionReady !== false;
  const connectionStatus = state.status === 'connected' && !connected ? 'connecting' : state.status;
  const composerSessionId = sessionBoundComposer ? state.sessionStatus?.sessionId : undefined;
  const sendComposerCommand = (name: string, args?: string, silent = false): void => {
    if (sessionBoundComposer && composerSessionId === undefined) return;
    if (silent) {
      if (composerSessionId === undefined) state.sendCommandSilently(name, args);
      else state.sendCommandSilently(name, args, composerSessionId);
    } else {
      state.send({
        type: 'command',
        name,
        ...(args ? { args } : {}),
        ...(composerSessionId !== undefined && { sessionId: composerSessionId }),
      });
    }
  };
  const [view, setView] = useState<TSessionView>('chat');
  const { identity } = useProductIdentity();
  const appViewHost = useMemo(
    () => ({
      ...(appViewSandboxUrl !== undefined ? { sandboxUrl: appViewSandboxUrl } : {}),
      readAppView: state.readAppView,
      callAppTool: state.callAppTool,
      hostInfo: { name: identity.displayName, version: APP_VIEW_HOST_VERSION },
      platform: surface === 'app' ? ('desktop' as const) : ('web' as const),
    }),
    [appViewSandboxUrl, state.readAppView, state.callAppTool, identity.displayName, surface],
  );
  // The personal usage read is not admitted for an observer.
  const personalUsageEnabled = personalUsageRequested && !readOnly;
  const composerRef = useRef<IComposerHandle>(null);
  const tasks = state.executionWorkspace?.entries ?? [];
  // The main thread alone is this conversation; the rail earns its width only for work beside it.
  const hasTasks = tasks.some((entry) => entry.kind !== 'main_thread');
  // The entry open in the detail sheet, resolved fresh from the live snapshot each render
  // (so it reflects the entry's own updates, e.g. a Stop taking effect) rather than a stale copy.
  const openEntry = tasks.find((entry) => entry.id === state.openEntryId) ?? null;
  // A loop's `cancel` means "stop the loop" (`/loop stop <id>`) — never cancel-background-task,
  // which for a self-paced loop would only cancel its disposable wake timer, leaving the loop
  // itself active (see IExecutionWorkspaceEntry.loopId).
  const stopExecutionEntry = (entry: { loopId?: string; sourceId: string }): void => {
    if (entry.loopId !== undefined) {
      state.send({ type: 'command', name: 'loop', args: `stop ${entry.loopId}` });
    } else {
      state.send({ type: 'cancel-background-task', taskId: entry.sourceId });
    }
  };
  // The rail also earns its width for a schedule or a goal, even with no running
  // background task/loop beside the conversation — "Work in progress" covers all four, not only
  // execution-workspace entries.
  const currentGoal = state.sessionStatus?.goal ?? null;
  const hasWorkInProgress = hasTasks || state.scheduledTasks.length > 0 || currentGoal !== null;
  const isEmpty =
    state.messages.length === 0 &&
    !state.streamingText &&
    !state.isThinking &&
    state.activeTools.length === 0;
  // No provider is configured — the session is running (a placeholder stands in for the
  // real one), but there is nothing to reply with yet.
  const setupRequired = state.sessionStatus?.setupRequired === true;
  // Switching, starting, renaming and deleting sessions are driver actions: an observer has no sidebar.
  const hasSessionList =
    sessionNavigation &&
    !readOnly &&
    ((state.sessionListing ?? null) !== null || state.sessionsError?.code === 'list_failed');
  const sidebarOpen = hasSessionList && state.sessionSidebarOpen;
  const usage = personalUsageEnabled && view === 'usage';
  const project = view === 'project';
  const listing = state.sessionListing ?? null;
  const currentRow = listing?.sessions.find((session) => session.id === listing.currentSessionId);
  // A rename seen on this page wins; otherwise the host's listing names the current session.
  const title = state.sessionName ?? (currentRow ? sessionTitle(currentRow) : null);
  // Below `md` the open sidebar is a sheet over the conversation (the shared `Dialog`)
  // rather than a column beside it: a dimmed backdrop, Esc, an outside click or choosing a
  // session all close it again, and it traps Tab inside it while open.
  const isNarrow = useMediaQuery(NARROW_WINDOW_QUERY);
  const sheetActive = sidebarOpen && isNarrow;
  const closeSidebar = (): void => state.setSessionSidebarOpen?.(false);
  // The sheet's own opener — the rail's "Show sessions" button — unmounts in the SAME update that
  // mounts the sheet (the ternary below swaps `SessionSidebarRail` for `Dialog`), so passing it as
  // `Dialog`'s `restoreFocusTo` would only hand back a node already detached from the document by the
  // time `Dialog` reads it — a `.focus()` on that node is a harmless no-op, not a restore. This effect
  // does the real work instead: a `focusin` listener captures the opener the moment it actually had
  // focus, while the sheet is closed; on close, a control that reappeared under the same `aria-label`
  // (the rail's button, remounted) is as good a return address as the original node.
  const sheetOpenerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (sheetActive) return undefined;
    const onFocusIn = (event: FocusEvent): void => {
      if (event.target instanceof HTMLElement) sheetOpenerRef.current = event.target;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [sheetActive]);
  const wasSheetActiveRef = useRef(false);
  useEffect(() => {
    if (wasSheetActiveRef.current && !sheetActive) {
      const opener = sheetOpenerRef.current;
      const label = opener?.getAttribute('aria-label');
      const target =
        opener && document.contains(opener)
          ? opener
          : label
            ? document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
            : null;
      target?.focus();
    }
    wasSheetActiveRef.current = sheetActive;
  }, [sheetActive]);
  // Choosing a session from the sidebar shows its conversation, whichever view was open — and, while
  // it is a narrow-window sheet, closes it too, exactly as a backdrop click or Esc would.
  const sidebarState: IWsSessionState = {
    ...state,
    switchSession: (sessionId) => {
      setView('chat');
      state.switchSession?.(sessionId);
      if (sheetActive) closeSidebar();
    },
    newSession: () => {
      setView('chat');
      state.newSession?.();
      if (sheetActive) closeSidebar();
    },
  };
  const sidebarPanel = (
    <SessionSidebar
      state={sidebarState}
      brand={<ProductWordmark surface={surface} />}
      className={
        sheetActive
          ? 'h-full'
          : 'absolute inset-y-0 left-0 z-30 shadow-2xl shadow-black/40 md:static md:z-auto md:shadow-none'
      }
    />
  );

  return (
    <div className="agent-ui relative flex h-full bg-background text-foreground">
      {hasSessionList ? (
        sidebarOpen ? (
          isNarrow ? (
            <Dialog
              open={sheetActive}
              onClose={closeSidebar}
              title="Sessions"
              panelClassName="mr-auto flex h-full w-[272px] max-w-[85vw] flex-col self-stretch overflow-hidden rounded-2xl bg-sidebar shadow-2xl shadow-black/40 focus:outline-none"
            >
              {sidebarPanel}
            </Dialog>
          ) : (
            // Wide windows keep it as a static column beside the conversation.
            sidebarPanel
          )
        ) : (
          <SessionSidebarRail state={sidebarState} />
        )
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <SessionTitleBar
          status={connectionStatus}
          surface={surface}
          title={title}
          workspace={state.sessionStatus?.workspace}
          showBrand={!sidebarOpen}
          view={view}
          onView={setView}
          personalUsageEnabled={personalUsageEnabled}
          connectionLost={state.connectionLost ?? false}
        />

        {usage ? (
          <div className="min-h-0 flex-1">
            <PersonalUsageDashboard state={state} />
            {/* A gated turn waits on this answer, so it shows over whatever view is open. */}
            {readOnly ? null : (
              <PermissionPrompt
                layout="modal"
                prompts={state.pendingPrompts}
                onAnswerPermission={state.answerPermission}
                onAnswerAsk={state.answerAsk}
                ownDriverId={state.ownDriverId}
              />
            )}
          </div>
        ) : project ? (
          <div className="min-h-0 flex-1">
            <ProjectPanel state={state} onOpenMemoryInEditor={onOpenMemoryInEditor} />
            {readOnly ? null : (
              <PermissionPrompt
                layout="modal"
                prompts={state.pendingPrompts}
                onAnswerPermission={state.answerPermission}
                onAnswerAsk={state.answerAsk}
                ownDriverId={state.ownDriverId}
              />
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              <ConnectionBanner
                status={connectionStatus}
                connectionLost={state.connectionLost ?? false}
                openingChat={openingChat}
                onReconnect={onReconnect}
                onHostedRetry={onHostedRetry}
              />
              <div className="min-h-0 flex-1 overflow-hidden">
                {setupRequired && !readOnly ? (
                  <SetupPanel
                    onSetUp={() => state.send({ type: 'command', name: 'provider', args: 'add' })}
                    disabled={!connected}
                  />
                ) : isEmpty ? (
                  <EmptyState connected={connected} desktop={surface === 'app'} />
                ) : (
                  <AppViewHostContext.Provider value={readOnly ? null : appViewHost}>
                    <ConversationView
                      messages={state.messages}
                      activeTools={state.activeTools}
                      streamingText={state.streamingText}
                      isThinking={state.isThinking}
                      ownDriverId={state.ownDriverId}
                    />
                  </AppViewHostContext.Provider>
                )}
              </div>
              <div
                className={`${COLUMN} relative flex flex-shrink-0 flex-col gap-2 pb-4 before:pointer-events-none before:absolute before:inset-x-0 before:-top-8 before:h-8 before:bg-gradient-to-t before:from-background before:to-transparent`}
              >
                <GoalBar
                  status={state.sessionStatus ?? null}
                  onStop={
                    readOnly
                      ? undefined
                      : () => state.send({ type: 'command', name: 'goal', args: 'cancel' })
                  }
                />
                {readOnly ? null : (
                  <PermissionPrompt
                    layout="dock"
                    prompts={state.pendingPrompts}
                    onAnswerPermission={state.answerPermission}
                    onAnswerAsk={state.answerAsk}
                    ownDriverId={state.ownDriverId}
                    onFocusReturn={() => composerRef.current?.focus()}
                  />
                )}
                {/* Hidden while there is no provider to send to — the setup panel's own
                    button is the only way in, so nobody types into a composer that goes nowhere. */}
                {readOnly ? (
                  <p
                    role="status"
                    className="rounded-2xl bg-card px-4 py-3 text-center text-[14px] text-muted-foreground"
                  >
                    Read-only: you are watching this session.
                  </p>
                ) : setupRequired ? null : (
                  <Composer
                    ref={composerRef}
                    draftMode={draftMode}
                    catalog={state.commandCatalog ?? null}
                    status={state.sessionStatus ?? null}
                    {...(state.connectionEpoch !== undefined && {
                      connectionEpoch: state.connectionEpoch,
                    })}
                    connected={
                      connected &&
                      (!sessionBoundComposer || composerSessionId !== undefined)
                    }
                    openingChat={openingChat}
                    running={state.isThinking}
                    onStop={() =>
                      state.send({
                        type: 'abort',
                        ...(composerSessionId !== undefined && { sessionId: composerSessionId }),
                      })
                    }
                    queued={state.queuedPrompt}
                    pickFiles={pickFiles}
                    getPathForFile={getPathForFile}
                    browserTextAttachments={browserTextAttachments}
                    {...(browserTextAttachments && draftMode === 'persistent' && {
                      browserAttachmentDrafts: browserAttachmentDrafts.current,
                    })}
                    onCancelQueue={(edit) => {
                      if (sessionBoundComposer) {
                        const pendingRevision = state.queuedPrompt?.revision;
                        if (composerSessionId === undefined || pendingRevision === undefined)
                          return;
                        state.send({
                          type: 'cancel-queue',
                          sessionId: composerSessionId,
                          pendingRevision,
                          ...(edit === true && { edit }),
                        });
                      } else {
                        state.send({ type: 'cancel-queue' });
                      }
                      // No push confirms a cleared queue (unlike a resolved prompt); ask, so the row
                      // reliably disappears instead of trusting the clear went through.
                      state.send({ type: 'get-pending' });
                    }}
                    onCommand={sendComposerCommand}
                    {...(onOpenModelSettings === undefined && {
                      modelList: state.modelList,
                      onRequestModelList: () => state.requestModelList(),
                    })}
                    onSilentCommand={(name, args) => sendComposerCommand(name, args, true)}
                    onManageProviders={
                      onOpenModelSettings ?? (() => state.openSettings('providers'))
                    }
                    onSubmit={(prompt, textAttachments) => {
                      if (
                        textAttachments !== undefined ||
                        (sessionBoundComposer && !prompt.startsWith('/'))
                      ) {
                        const sessionId = state.sessionStatus?.sessionId;
                        if (
                          sessionId === undefined ||
                          state.isBoundToSession?.(sessionId) !== true
                        ) {
                          throw new Error(
                            'The active chat changed. Send the message in the intended chat.',
                          );
                        }
                        state.send({
                          type: 'submit',
                          prompt,
                          sessionId,
                          ...(textAttachments !== undefined && { textAttachments }),
                        });
                        return;
                      }
                      if (!prompt.startsWith('/')) {
                        state.send({ type: 'submit', prompt });
                        return;
                      }
                      const [name, ...rest] = prompt.slice(1).trim().split(/\s+/u);
                      if (!name) return;
                      const args = rest.join(' ');
                      sendComposerCommand(name, args);
                    }}
                  />
                )}
              </div>
            </div>

            {hasWorkInProgress && (
              <aside
                aria-label="Agents"
                className="flex w-72 flex-shrink-0 overflow-hidden bg-sidebar"
              >
                <AgentActivityPanel
                  tasks={tasks}
                  className="flex-1"
                  selectedEntryId={state.openEntryId ?? undefined}
                  onSelect={(entry) => state.openExecutionDetail(entry.id)}
                  onReturnToConversation={() => state.closeExecutionDetail()}
                  onStop={readOnly ? undefined : stopExecutionEntry}
                  schedules={state.scheduledTasks}
                  goal={currentGoal}
                  onPauseSchedule={readOnly ? undefined : state.pauseSchedule}
                  onResumeSchedule={readOnly ? undefined : state.resumeSchedule}
                  onDeleteSchedule={readOnly ? undefined : state.deleteSchedule}
                  onCancelGoal={
                    readOnly
                      ? undefined
                      : () => state.send({ type: 'command', name: 'goal', args: 'cancel' })
                  }
                />
              </aside>
            )}

            <ExecutionDetailSheet
              entry={openEntry}
              entries={tasks}
              onSelect={state.openExecutionDetail}
              status={state.executionDetailStatus}
              records={state.executionDetailRecords}
              error={state.executionDetailError}
              complete={state.executionDetailComplete}
              onClose={() => state.closeExecutionDetail()}
              onLoadMore={() => state.loadMoreExecutionDetail()}
              onStop={openEntry && !readOnly ? () => stopExecutionEntry(openEntry) : undefined}
              inputState={state.executionDetailInput}
              mode={state.executionDetailMode}
              unreadable={state.executionDetailUnreadable}
              onShowEarlier={state.showEarlierExecutionDetail}
              onShowLive={state.showLiveExecutionDetail}
              onSend={
                openEntry && !readOnly
                  ? (prompt) =>
                      state.send({
                        type: 'send-background-task',
                        taskId: openEntry.sourceId,
                        input: { prompt },
                      })
                  : undefined
              }
              onContinue={
                openEntry?.resumeSessionId && !readOnly
                  ? () => {
                      if (openEntry.resumeSessionId) state.switchSession(openEntry.resumeSessionId);
                    }
                  : undefined
              }
            />
          </div>
        )}
      </div>

      <SessionNotices state={state} />
      {readOnly ? null : <SettingsScreen state={state} />}
      {readOnly ? null : <AgentSwitcherSheet state={state} />}
      <HelpSheet
        open={state.helpOpen}
        onClose={() => state.closeHelp()}
        catalog={state.commandCatalog}
      />
    </div>
  );
}

/**
 * A centered chrome frame for the pre-session (loading) and fatal states — reused by app shells. Its
 * content area is this page's `main` landmark: nothing above `CenteredChrome`'s
 * three call sites (starting, fatal, the trust question) supplies one, and none of the three ever
 * render alongside `SessionSurface`'s own. `header` stays a sibling of `main`, not inside it, so it
 * keeps its own implicit `banner` role.
 */
export function CenteredChrome({
  tone,
  children,
}: {
  tone: 'muted' | 'fatal';
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="agent-ui flex h-full flex-col bg-background text-foreground">
      <header className="flex h-12 flex-shrink-0 items-center px-5">
        <ProductWordmark />
      </header>
      <main className="flex flex-1 items-center justify-center">
        <div className="gui-rise flex max-w-[520px] flex-col items-center gap-4 px-8 text-center">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              tone === 'fatal' ? 'bg-destructive' : 'animate-pulse bg-warning'
            }`}
          />
          <div
            className={`text-[15px] leading-relaxed ${
              tone === 'fatal' ? 'text-foreground' : 'text-muted-foreground'
            }`}
          >
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}
