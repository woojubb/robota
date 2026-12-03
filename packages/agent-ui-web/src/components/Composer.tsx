import { useProductIdentity } from '../product-identity.js';
import { ArrowUp, Paperclip, Square, Target, X } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { commandMenuFor } from '../hooks/command-menu.js';
import type { ICommandMenuItem } from '../hooks/command-menu.js';
import {
  buildPromptWithAttachments,
  evaluateCandidateFile,
  type ICandidateFile,
  type IDraftAttachment,
  type IPickedFile,
} from './composer-attachments.js';
import { StatusRow } from './StatusControls.js';
import { useBrowserAttachments, type TBrowserAttachmentDrafts } from './use-browser-attachments.js';

import type { ITextAttachment } from '@robota-sdk/agent-interface/session';
import type {
  IQueuedPrompt,
  TCommandCatalog,
  TModelListSnapshot,
  TSessionStatus,
} from '../hooks/session-client-types.js';

export type { IPickedFile } from './composer-attachments.js';

/** What a caller can do to the composer from outside it — currently just reclaiming focus. */
export interface IComposerHandle {
  /** Focuses the message field — used to send focus back there once a docked prompt is answered. */
  focus: () => void;
}

/** The draft as persisted: the typed text plus any attachment chips. */
interface IStoredDraft {
  readonly text: string;
  readonly attachments: readonly IDraftAttachment[];
}

const EMPTY_DRAFT: IStoredDraft = { text: '', attachments: [] };

/**
 * A command whose whole job is opening a GUI screen — choosing it from the `/` menu runs
 * it at once (its `ui_intent` opens the screen the normal way) instead of filling the draft and
 * waiting for Enter, since there is nothing useful to type after it. `help` never reaches the
 * session at all (`useSessionClient.ts`'s `send` opens the Help sheet locally). Every other command
 * still "runs as today": chosen or Tab-completed, it fills the draft for its arguments.
 */
const IMMEDIATE_SCREEN_COMMANDS: ReadonlySet<string> = new Set(['settings', 'resume', 'help']);

function isImmediateScreenCommand(item: ICommandMenuItem): boolean {
  return item.kind === 'command' && IMMEDIATE_SCREEN_COMMANDS.has(item.name);
}

/** The group a menu row falls under — shown as a header above the first row of each. */
function menuGroupLabel(item: ICommandMenuItem): 'Commands' | 'Skills' {
  return item.kind === 'skill' ? 'Skills' : 'Commands';
}

/**
 * The unsent draft survives a Chat → Usage → Chat switch (the composer unmounts), a page
 * reload, and a desktop relaunch — `localStorage`, not `sessionStorage`, since only `localStorage`
 * survives a closed window/tab being reopened. Namespaced (the configured draft prefix, matching
 * the configured restore key in `use-session-directory.ts`) so a page hosting other state under the
 * same origin does not collide. Per session id when one is known; a single fallback key before the
 * first status arrives (the gap is brief and is reconciled once it does — see the effect below).
 *
 * The stored value is now JSON (`IStoredDraft`), not the bare text string it used to be —
 * `parseStoredDraft` treats anything that does not parse as that shape (including a draft saved
 * before this change shipped) as plain text with no attachments, so an old stored draft still loads.
 */

function draftStorageKey(namespace: string, sessionId: string | undefined): string {
  return sessionId ? `${namespace}.draft.${sessionId}` : `${namespace}.draft`;
}

/**
 * A stored attachment's shape is never trusted blindly: it is `localStorage`, not this component's
 * own state, so it can be edited by hand, left over from a future version with a different shape, or
 * just corrupted. A missing/non-string `name` or `relativePath` would otherwise show a blank chip and
 * send a broken (or empty) `@`-reference on submit — dropped instead of risking either.
 */
function isStoredAttachment(value: unknown): value is IDraftAttachment {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.relativePath === 'string' &&
    typeof candidate.size === 'number'
  );
}

function parseStoredDraft(raw: string | null): IStoredDraft {
  if (!raw) return EMPTY_DRAFT;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { text?: unknown }).text === 'string'
    ) {
      const attachments = (parsed as { attachments?: unknown }).attachments;
      return {
        text: (parsed as { text: string }).text,
        attachments: Array.isArray(attachments) ? attachments.filter(isStoredAttachment) : [],
      };
    }
  } catch {
    // Not JSON — a draft saved before attachments shipped. Fall through to plain text below.
  }
  return { text: raw, attachments: [] };
}

/** Best-effort: a private window, cleared site data, or a full quota still leaves typing working. */
function readDraft(namespace: string, sessionId: string | undefined): IStoredDraft {
  try {
    return parseStoredDraft(window.localStorage.getItem(draftStorageKey(namespace, sessionId)));
  } catch {
    // allow-fallback: storage unavailable — the draft still lives in component state this session.
    return EMPTY_DRAFT;
  }
}

function writeDraft(namespace: string, sessionId: string | undefined, value: IStoredDraft): void {
  try {
    const key = draftStorageKey(namespace, sessionId);
    if (!value.text && value.attachments.length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // allow-fallback: same as readDraft — typing (and sending) still work without persistence.
  }
}

/**
 * The composer — the control centre, as desktop agent apps place it: the message box, a `/` menu of
 * the commands and skills the session offers, and a status row (model, permission mode, effort,
 * context). The row's controls run the session's own commands (`/provider`, `/mode`, `/effort`), so a
 * setting changes through the one path every client shares.
 */
const ComposerInstance = forwardRef<
  IComposerHandle,
  {
    /** Volatile drafts stay within this composer lifetime and never access persistent storage. */
    draftMode?: 'persistent' | 'volatile';
    onSubmit: (prompt: string, files?: readonly ITextAttachment[]) => void;
    /** The current host accepts browser text files on the authenticated prompt channel. */
    browserTextAttachments?: boolean;
    browserAttachmentDrafts?: TBrowserAttachmentDrafts;
    onCommand: (name: string, args?: string) => void;
    catalog: TCommandCatalog | null;
    status: TSessionStatus | null;
    /**
     * False while the transport is not `connected`: Enter and Send refuse to submit,
     * and nothing typed is cleared or lost — the composer never sends into a socket that is not there.
     * The status chips and the `/` command menu are disabled the same way.
     */
    connected?: boolean;
    /** Keep the previous draft readable while the chat selection is being confirmed. */
    openingChat?: boolean;
    connectionEpoch?: number;
    /** A turn (or a blocking command) is running — Send becomes Stop and Esc stops it too. */
    running: boolean;
    onStop: () => void;
    /** The prompt queued behind the running turn, or null when none is queued. */
    queued: IQueuedPrompt | null;
    onCancelQueue: (edit?: boolean) => void;
    /**
     * Opens the host's native multi-file dialog with real filesystem paths — present only on the
     * desktop app. Its absence means the attach button falls back to a plain HTML file
     * picker, whose picks a browser can never resolve to a path (rule 3: shown plainly, nothing
     * attached).
     */
    pickFiles?: () => Promise<readonly IPickedFile[]>;
    /**
     * Resolves a dropped or picked `File` to its real filesystem path — present only on the desktop
     * app, via Electron's `webUtils.getPathForFile`. Its absence means a drop can never
     * become an `@`-reference either.
     */
    getPathForFile?: (file: File) => string;
    /** The model control's pop-up menu — null until requested. */
    modelList?: TModelListSnapshot | null;
    onRequestModelList?: () => void;
    /** Applies a model/mode/effort choice without a conversation card (the control's label confirms it). */
    onSilentCommand?: (name: string, args?: string) => void;
    /**
     * "Manage providers…" opens Settings at the Providers & Models section. Defaults to
     * dispatching the bare `/provider` command (the legacy behavior) for a caller that has not
     * wired Settings — every shipped caller passes its own `state.openSettings('providers')`.
     */
    onManageProviders?: () => void;
  }
>(function Composer(
  {
    draftMode = 'persistent',
    onSubmit,
    browserTextAttachments = false,
    browserAttachmentDrafts,
    onCommand,
    catalog,
    status,
    connected: transportConnected = true,
    openingChat = false,
    connectionEpoch,
    running,
    onStop,
    queued,
    onCancelQueue,
    pickFiles,
    getPathForFile,
    modelList = null,
    onRequestModelList = () => {},
    onSilentCommand = onCommand,
    onManageProviders = () => onCommand('provider'),
  },
  ref,
): React.ReactElement {
  const {
    identity,
    storage: { browserNamespace },
  } = useProductIdentity();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => textareaRef.current?.focus() }), []);
  const connected = transportConnected && !openingChat;
  const sessionId = status?.sessionId;
  const workspacePath = status?.workspace?.path;
  const browserFiles = useBrowserAttachments(
    sessionId,
    browserTextAttachments,
    connected,
    connectionEpoch,
    browserAttachmentDrafts,
  );
  const pickerGeneration = useRef(0);
  const [fileInputEpoch, setFileInputEpoch] = useState(0);
  const browserPickerOpen = useRef(false);
  useLayoutEffect(() => {
    pickerGeneration.current += 1;
    browserPickerOpen.current = false;
    return () => {
      pickerGeneration.current += 1;
    };
  }, [sessionId, workspacePath]);
  const invalidatePickers = (): void => {
    pickerGeneration.current += 1;
    browserPickerOpen.current = false;
    setFileInputEpoch((epoch) => epoch + 1);
  };
  const sessionIdRef = useRef(sessionId);
  // Whether a REAL session id has ever been seen. A switch goes A -> null -> B — `session_switched`
  // clears `sessionStatus` before `get-status` answers (`useSessionClient.ts`) — so `sessionId` turns
  // transiently `undefined` on an ordinary switch too, not only before the very first status. This
  // ref is the one thing that distinguishes "no session has ever been known yet" (the fallback-key
  // migration case) from "between two known sessions right now" — never overload `undefined` for it.
  const hasKnownSessionRef = useRef(sessionId !== undefined);
  // The draft (text + attachments) as last set, read inside effects/handlers without depending on
  // component state and risking a stale closure — kept in lockstep with the `draft`/`attachments`
  // state below by `setDraft`/`setAttachments`, the only two places that mutate it.
  const stateRef = useRef<IStoredDraft>(EMPTY_DRAFT);
  const [draft, setDraftState] = useState(() => {
    const initial = draftMode === 'volatile' ? EMPTY_DRAFT : readDraft(browserNamespace, sessionId);
    stateRef.current = initial;
    return initial.text;
  });
  const [attachments, setAttachmentsState] = useState<readonly IDraftAttachment[]>(
    () => stateRef.current.attachments,
  );
  const legacyAttachments = browserTextAttachments ? [] : attachments;
  const displayAttachments = [...legacyAttachments, ...browserFiles.files];
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (browserTextAttachments) setAttachmentNotice(null);
  }, [browserTextAttachments, sessionId]);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  // The slash menu is disabled while disconnected — none of its commands could run.
  const menu =
    dismissed || !connected || browserFiles.files.length > 0
      ? null
      : commandMenuFor(catalog, draft);
  // The menu can hold more rows than fit in its scroll area — keyboard navigation (below)
  // must keep the highlighted row in view, not just move the highlight off-screen.
  const menuOptionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    menuOptionRefs.current[selected]?.scrollIntoView?.({ block: 'nearest' });
  }, [selected, menu]);
  /**
   * Every draft change starts the `/` menu afresh: its highlight and an Esc dismissal belonged to the
   * text before the edit. Reset in the same update as the text, never from an effect: a state update
   * from an effect after each keystroke leaves React another render pending at every commit, and a
   * fast typist's unbroken run of those counts as an update loop, so React throws on the next
   * keystroke's update and that character is lost.
   */
  const resetMenu = (): void => {
    setSelected(0);
    setDismissed(false);
  };
  /** Every draft change is persisted at once, so a reload or relaunch loses nothing. */
  const setDraft = (value: string): void => {
    if (value !== stateRef.current.text) resetMenu();
    stateRef.current = { ...stateRef.current, text: value };
    setDraftState(value);
    if (draftMode === 'persistent')
      writeDraft(browserNamespace, sessionIdRef.current, stateRef.current);
  };
  /** Attachment chips persist alongside the text, under the same per-session draft key. */
  const setAttachments = (
    updater:
      | readonly IDraftAttachment[]
      | ((current: readonly IDraftAttachment[]) => readonly IDraftAttachment[]),
  ): void => {
    const next = typeof updater === 'function' ? updater(stateRef.current.attachments) : updater;
    stateRef.current = { ...stateRef.current, attachments: next };
    setAttachmentsState(next);
    if (draftMode === 'persistent')
      writeDraft(browserNamespace, sessionIdRef.current, stateRef.current);
  };
  // Load the confirmed chat's own saved draft before the editor can accept input for it. A
  // temporarily missing session id keeps the last known draft. On the first concrete id, carry
  // any text and attachments written to the fallback key into an empty destination draft.
  useLayoutEffect(() => {
    if (draftMode === 'volatile') return;
    if (sessionId === undefined && hasKnownSessionRef.current) return;
    if (sessionIdRef.current === sessionId) return;
    const firstArrival = !hasKnownSessionRef.current;
    const previous = sessionIdRef.current;
    sessionIdRef.current = sessionId;
    if (sessionId !== undefined) hasKnownSessionRef.current = true;
    const stored = readDraft(browserNamespace, sessionId);
    const hasStored = stored.text !== '' || stored.attachments.length > 0;
    const hasCarryOver = stateRef.current.text !== '' || stateRef.current.attachments.length > 0;
    if (firstArrival && !hasStored && hasCarryOver) {
      writeDraft(browserNamespace, sessionId, stateRef.current);
      writeDraft(browserNamespace, previous, EMPTY_DRAFT);
      return;
    }
    if (stored.text !== stateRef.current.text) resetMenu();
    stateRef.current = stored;
    setDraftState(stored.text);
    setAttachmentsState(stored.attachments);
    setAttachmentNotice(null); // a notice belongs to the attempt just made in the session left behind
  }, [browserNamespace, draftMode, sessionId]);

  const submit = (): void => {
    if (!connected || browserFiles.reading) return;
    const text = draft.trim();
    if (!text && displayAttachments.length === 0) return;
    invalidatePickers();
    const clearDraft = (): void => {
      setDraft('');
      setAttachments([]);
      setAttachmentNotice(null);
    };
    if (browserFiles.files.length > 0) {
      void browserFiles
        .send((files) => {
          onSubmit(text, files);
          clearDraft();
        })
        .then((notice) => {
          if (notice) setAttachmentNotice(notice);
        });
      return;
    }
    try {
      onSubmit(buildPromptWithAttachments(text, legacyAttachments));
      clearDraft();
    } catch (error) {
      setAttachmentNotice(error instanceof Error ? error.message : 'Could not send the message.');
    }
  };
  /** Evaluate every dropped/picked file in order, so a mixed batch attaches what it can. */
  const addCandidates = (candidates: readonly ICandidateFile[]): void => {
    if (candidates.length === 0) return;
    let total = stateRef.current.attachments.reduce((sum, attachment) => sum + attachment.size, 0);
    let count = stateRef.current.attachments.length;
    const added: IDraftAttachment[] = [];
    let notice: string | null = null;
    for (const candidate of candidates) {
      const outcome = evaluateCandidateFile(candidate, workspacePath, total, count);
      if (outcome.kind === 'attached') {
        added.push(outcome.attachment);
        total += outcome.attachment.size;
        count += 1;
      } else {
        notice = outcome.message;
      }
    }
    if (added.length > 0) setAttachments((current) => [...current, ...added]);
    setAttachmentNotice(notice);
  };
  const removeAttachment = (id: string | number): void => {
    if (openingChat) return;
    if (typeof id === 'number') return browserFiles.remove(id);
    setAttachments((current) => current.filter((a) => a.id !== id));
  };
  const toCandidateFromFile = (file: File): ICandidateFile => ({
    name: file.name,
    size: file.size,
    mimeType: file.type || undefined,
    absolutePath: getPathForFile ? getPathForFile(file) || undefined : undefined,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = fileInputRef.current;
    if (!input) return;
    const cancel = (): void => {
      browserPickerOpen.current = false;
    };
    input.addEventListener('cancel', cancel);
    return () => {
      input.removeEventListener('cancel', cancel);
    };
  }, [sessionId, workspacePath, fileInputEpoch]);
  const handleAttachClick = (): void => {
    if (!connected) return;
    if (!browserTextAttachments && pickFiles) {
      const generation = pickerGeneration.current;
      pickFiles()
        .then((picked) => {
          if (generation !== pickerGeneration.current) return;
          addCandidates(picked.map((f) => ({ name: f.name, size: f.size, absolutePath: f.path })));
        })
        // The host's dialog IPC can reject (e.g. the window closed mid-pick) — say so rather than
        // leaving an unhandled rejection and a button that silently did nothing (rule 5: never fail
        // silently).
        .catch(() => {
          if (generation !== pickerGeneration.current) return;
          setAttachmentNotice('Could not open the file picker. Try again.');
        });
      return;
    }
    if (browserPickerOpen.current) return;
    browserPickerOpen.current = true;
    fileInputRef.current?.click();
  };
  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    browserPickerOpen.current = false;
    const files = Array.from(event.target.files ?? []);
    event.target.value = ''; // allow picking the same (rejected) file again after fixing it
    addFiles(files);
  };
  const addFiles = (files: readonly File[]): void => {
    if (openingChat) return;
    if (browserTextAttachments) setAttachmentNotice(browserFiles.add(files));
    else addCandidates(files.map(toCandidateFromFile));
  };
  const dragDepthRef = useRef(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const hasFilesDrag = (event: React.DragEvent): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const onDragEnter = (event: React.DragEvent): void => {
    if (!connected || !hasFilesDrag(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };
  const onDragOver = (event: React.DragEvent): void => {
    if (!connected || !hasFilesDrag(event)) return;
    event.preventDefault(); // required for onDrop to fire
  };
  const onDragLeave = (): void => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  };
  const onDrop = (event: React.DragEvent): void => {
    if (!connected || !hasFilesDrag(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    addFiles(Array.from(event.dataTransfer?.files ?? []));
  };
  /** Choosing a command from the menu, by mouse or by keyboard (`acceptMenu` below). */
  const chooseMenuItem = (item: ICommandMenuItem): void => {
    if (isImmediateScreenCommand(item)) {
      invalidatePickers();
      setDraft('');
      onCommand(item.name);
      return;
    }
    setDraft(`/${item.name} `);
  };
  /** Complete the highlighted name; a draft that already names it is sent instead. A command whose
   *  whole job is opening a screen runs at once either way — see `IMMEDIATE_SCREEN_COMMANDS`. */
  const acceptMenu = (): boolean => {
    const item = menu?.[selected];
    if (!item) return false;
    if (!isImmediateScreenCommand(item) && draft === `/${item.name}`) return false;
    chooseMenuItem(item);
    return true;
  };
  /** Edit puts the queued text back in the draft and cancels the queue behind it (the wire
   *  has no per-message cancel — only a whole-queue clear). Offered only when exactly one prompt is
   *  queued: with more than one, `cancel-queue` would still drop every one of them, but only the
   *  shown prompt's text is known here, so "Edit" would silently lose the rest — the row offers only
   *  "Remove all" instead once `queued.count > 1`. */
  const editQueued = (): void => {
    if (openingChat || !queued || queued.hasAttachments) return;
    setDraft(queued.text);
    onCancelQueue(true);
  };

  return (
    <div
      className="relative flex-shrink-0"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {/* The drop target is announced even to someone who cannot drag a file —
          the attach button beside the textarea is how they reach the same result. */}
      <p id="composer-attach-hint" className="sr-only">
        {browserTextAttachments
          ? 'Attach UTF-8 text files. Up to 64 KB per file and 256 KB per message. The model receives them when you send the message.'
          : 'Drag files here, or use Attach files, to add them to your message.'}
      </p>
      {isDraggingFiles && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[22px] border-2 border-dashed border-accent bg-accent/10 text-[14px] font-medium text-accent"
        >
          Drop to attach
        </div>
      )}
      {queued && (
        <div
          role="status"
          aria-label="queued prompt"
          className="gui-rise mb-2 flex items-center gap-3 rounded-2xl bg-card px-4 py-2 text-[13px]"
        >
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            Queued: {queued.text}
            {queued.hasAttachments && <span className="text-subtle"> (with files)</span>}
            {queued.count > 1 && <span className="text-subtle"> and {queued.count - 1} more</span>}
          </span>
          {queued.count === 1 ? (
            <>
              {!queued.hasAttachments && (
                <button
                  type="button"
                  disabled={openingChat}
                  onClick={editQueued}
                  className="flex-shrink-0 rounded-lg px-2 py-1 text-muted-foreground hover:bg-hover hover:text-foreground"
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                disabled={openingChat}
                onClick={() => onCancelQueue()}
                className="flex-shrink-0 rounded-lg px-2 py-1 text-muted-foreground hover:bg-hover hover:text-foreground"
              >
                Remove
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={openingChat}
              onClick={() => onCancelQueue()}
              className="flex-shrink-0 rounded-lg px-2 py-1 text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              Remove all
            </button>
          )}
        </div>
      )}
      {menu && (
        <div
          role="listbox"
          aria-label="commands"
          className="gui-rise absolute bottom-full left-0 right-0 mb-2 max-h-[320px] overflow-y-auto rounded-2xl bg-popover p-1.5 shadow-2xl shadow-black/35"
        >
          {menu.map((item, index) => {
            // "Commands" then "Skills" — a header appears once, above the first row of
            // its group (the menu always lists every command before every skill, so a group's rows
            // are contiguous).
            const showGroupHeader =
              index === 0 || menuGroupLabel(menu[index - 1]!) !== menuGroupLabel(item);
            return (
              <div key={`${item.kind}:${item.name}`}>
                {showGroupHeader && (
                  <div
                    role="presentation"
                    className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-subtle first:pt-1"
                  >
                    {menuGroupLabel(item)}
                  </div>
                )}
                <button
                  ref={(el) => {
                    menuOptionRefs.current[index] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={index === selected}
                  onMouseEnter={() => setSelected(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    chooseMenuItem(item);
                  }}
                  className={`flex w-full items-baseline gap-3 rounded-xl px-3 py-2 text-left text-[14px] ${
                    index === selected ? 'bg-hover' : ''
                  }`}
                >
                  <span className="flex-shrink-0 font-mono text-[13.5px] text-foreground">
                    /{item.name}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {item.description}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
      <form
        className="rounded-[22px] bg-card px-2.5 pb-2 pt-2.5 shadow-[0_8px_30px_-12px_rgb(0_0_0/0.45)] transition-shadow focus-within:ring-2 focus-within:ring-ring"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {displayAttachments.length > 0 && (
          <ul aria-label="attachments" className="mb-1.5 flex flex-wrap gap-1.5 px-1 pt-0.5">
            {displayAttachments.map((attachment) => (
              <li
                key={attachment.id}
                title={'relativePath' in attachment ? attachment.relativePath : attachment.name}
                className="flex max-w-full items-center gap-1.5 rounded-lg bg-raised px-2 py-1 text-[12.5px] text-muted-foreground"
              >
                <Paperclip
                  size={12}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="flex-shrink-0"
                />
                <span className="max-w-[180px] truncate">{attachment.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${attachment.name}`}
                  disabled={browserFiles.reading || openingChat}
                  onClick={() => removeAttachment(attachment.id)}
                  className="flex-shrink-0 rounded-full p-0.5 hover:bg-hover hover:text-foreground"
                >
                  <X size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {attachmentNotice && (
          <p
            role="status"
            aria-live="polite"
            className="mb-1.5 px-1.5 text-[12.5px] text-muted-foreground"
          >
            {attachmentNotice}
          </p>
        )}
        <input
          ref={fileInputRef}
          key={JSON.stringify([sessionId ?? null, workspacePath ?? null, fileInputEpoch])}
          type="file"
          multiple
          onChange={handleFileInputChange}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
        />
        <textarea
          ref={textareaRef}
          aria-label="message"
          aria-describedby="composer-attach-hint"
          rows={1}
          value={draft}
          readOnly={browserFiles.reading || openingChat}
          onChange={(e) => {
            if (!openingChat) setDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            // An Enter that only finishes an IME (Korean/Japanese/Chinese) composition must
            // not submit or accept the menu — `isComposing` (or `keyCode` 229, on browsers that
            // predate it) marks it; the keystroke is left alone so the browser commits the composition
            // normally, matching the guard the free-text prompt field uses.
            if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) return;
            if (menu) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const step = e.key === 'ArrowDown' ? 1 : -1;
                setSelected((index) => (index + step + menu.length) % menu.length);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setDismissed(true);
                return;
              }
              if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && acceptMenu()) {
                e.preventDefault();
                return;
              }
            }
            // Esc stops a running turn — but only once the menu (handled above) is out of
            // the way, so dismissing the `/` menu never doubles as an abort. Not while disconnected:
            // an abort could not reach the host either.
            if (e.key === 'Escape' && running && connected) {
              e.preventDefault();
              onStop();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={`Ask ${identity.displayName} anything — type / for commands`}
          className="block max-h-[220px] min-h-[48px] w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed text-foreground [field-sizing:content] focus:outline-none"
        />
        <div className="mt-1 flex items-center gap-1">
          <button
            type="button"
            aria-label="Attach files"
            // The attach button follows the same disconnected rule as the status
            // chips and the `/` menu — a short "Reconnecting…" tooltip in place of its usual one.
            title={
              connected
                ? browserTextAttachments
                  ? 'Attach UTF-8 text files (64 KB each)'
                  : 'Attach files'
                : 'Reconnecting…'
            }
            disabled={
              !connected ||
              browserFiles.reading ||
              (browserTextAttachments && sessionId === undefined)
            }
            onClick={handleAttachClick}
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-hover hover:text-foreground disabled:text-subtle disabled:hover:bg-transparent"
          >
            <Paperclip size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <StatusRow
            status={status}
            catalog={catalog}
            modelList={modelList}
            onRequestModelList={onRequestModelList}
            onManageProviders={onManageProviders}
            onSilentCommand={onSilentCommand}
            connected={connected}
          />
          <button
            type={running ? 'button' : 'submit'}
            onClick={running ? onStop : undefined}
            // Stop is unavailable while disconnected too: an abort could not reach the host either.
            disabled={
              !connected ||
              browserFiles.reading ||
              (!running && !draft.trim() && displayAttachments.length === 0)
            }
            aria-description={openingChat ? 'Opening chat' : connected ? undefined : 'Not connected'}
            className="ml-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-all hover:opacity-85 disabled:bg-raised disabled:text-subtle"
          >
            {running ? (
              <Square size={13} strokeWidth={2} fill="currentColor" aria-hidden="true" />
            ) : (
              <ArrowUp size={17} strokeWidth={2.25} aria-hidden="true" />
            )}
            <span className="sr-only">{running ? 'Stop' : 'Send'}</span>
          </button>
        </div>
      </form>
    </div>
  );
});

/** Volatile state belongs to one session and never crosses a mode or session boundary. */
export const Composer = forwardRef<IComposerHandle, React.ComponentProps<typeof ComposerInstance>>(
  function Composer(props, ref) {
    const key =
      props.draftMode === 'volatile'
        ? JSON.stringify(['volatile', props.status?.sessionId ?? null])
        : 'persistent';
    return <ComposerInstance {...props} key={key} ref={ref} />;
  },
);

/**
 * The goal being pursued (`/goal`), above the composer while it is active — the objective, how far
 * the turn budget has gone, and a way to stop it (`/goal cancel`).
 */
export function GoalBar({
  status,
  onStop,
}: {
  status: TSessionStatus | null;
  /** Absent for an observer: the goal is shown without a Stop. */
  onStop?: () => void;
}): React.ReactElement | null {
  const goal = status?.goal;
  if (!goal || goal.status !== 'active') return null;
  const progress = goal.maxIterations > 0 ? Math.min(1, goal.iterations / goal.maxIterations) : 0;
  return (
    <div
      role="status"
      aria-label="goal"
      className="gui-rise relative flex flex-shrink-0 items-center gap-3 overflow-hidden rounded-2xl bg-card px-4 py-2.5 text-[14px]"
    >
      <Target size={16} strokeWidth={1.75} className="flex-shrink-0 text-accent" />
      <span className="flex-shrink-0 font-medium text-foreground">Goal</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{goal.objective}</span>
      <span className="flex-shrink-0 text-[13px] tabular-nums text-subtle">
        {goal.iterations}/{goal.maxIterations}
      </span>
      {onStop && (
        <button
          type="button"
          aria-label="Stop goal"
          onClick={onStop}
          className="flex flex-shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Square size={11} fill="currentColor" aria-hidden="true" />
          Stop
        </button>
      )}
      <span
        aria-hidden="true"
        className="absolute bottom-0 left-0 h-[2px] bg-accent/70 transition-[width]"
        style={{ width: `${progress * 100}%` }}
      />
    </div>
  );
}

// `StatusRow` (model/mode/effort pop-up menus) and its `ContextRing` moved to `StatusControls.tsx`
// — imported above.
