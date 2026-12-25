/**
 * Process survival boundary for the interactive TUI.
 *
 * On Node an unhandled rejection or an uncaught exception terminates the process, so any async path
 * outside the turn boundary (background tasks, catalog refresh, persistence) hitting a transient
 * network error could kill the whole TUI. In interactive mode the product installs these
 * last-resort guards: the error is routed into the live session (humanized, styled error block,
 * session log) and the process stays alive. Headless/print mode installs nothing and keeps its
 * fail-fast exit-code contract.
 *
 * This is deliberately product-owned (agent-cli), not library-owned: a neutral library does not
 * decide what its host process does with an error. Each async subsystem should still terminate its
 * own promises; this boundary is the last resort, not the primary handler.
 */

import { forTerminal } from './terminal-error.js';

/** The surface the guards need from the live TUI channel. */
export interface IGuardableChannel {
  getSession(): { reportBackgroundError(error: Error, source?: string): void };
}

let liveChannel: IGuardableChannel | null = null;
let uninstallGuards: (() => void) | null = null;
let guardDiagnosticName = 'robota';

/** bin.ts consults this so its own uncaughtException fallback keeps fail-fast semantics
 * whenever the TUI guards are NOT active (headless/print mode). */
export function areTuiProcessGuardsActive(): boolean {
  return uninstallGuards !== null;
}

/** What bin.ts should do with an uncaught exception. */
export type TUncaughtExceptionDecision = 'ime-hint' | 'guard-owned' | 'rethrow';

/** Message signatures of raw-mode CJK/IME errors that escape React/Ink in the TUI. */
const IME_ERROR_SIGNATURES = [
  'string-width',
  'setCursorPosition',
  'getStringWidth',
  'slice',
  'charCodeAt',
];

/**
 * Classify an uncaught exception for bin.ts.
 *
 * The IME allowlist applies ONLY while the interactive TUI guards are active — raw-mode
 * IME errors cannot occur outside the TUI, and generic signatures like 'slice'/'charCodeAt'
 * match arbitrary crashes. Headless/print mode therefore always rethrows (fail-fast
 * exit-code contract); in interactive mode non-IME errors are guard-owned (routed into
 * the live session by the installed guards).
 */
export function classifyUncaughtException(
  err: Error,
  tuiGuardsActive: boolean,
): TUncaughtExceptionDecision {
  if (!tuiGuardsActive) return 'rethrow';
  const msg = err.message ?? '';
  const isLikelyIME = IME_ERROR_SIGNATURES.some((signature) => msg.includes(signature));
  return isLikelyIME ? 'ime-hint' : 'guard-owned';
}

/** Track the current live channel (session switches re-create it). */
export function setLiveChannel(channel: IGuardableChannel): void {
  liveChannel = channel;
}

function routeProcessError(error: Error, source: string): void {
  try {
    if (liveChannel) {
      liveChannel.getSession().reportBackgroundError(error, source);
      return;
    }
  } catch {
    // allow-fallback: this guard IS the last-resort boundary — if rendering into the session itself fails, stderr below is the only remaining surface
    /* fall through to stderr */
  }
  process.stderr.write(`\n[${guardDiagnosticName}] ${source}: ${forTerminal(error.message)}\n`);
}

/**
 * Install the interactive-mode guards. Idempotent. Never masks errors silently — every
 * routed error is visible in the transcript (styled block) and the session log.
 * Returns what removes the guards and forgets the live channel.
 */
export function installTuiProcessGuards(cliName = 'robota'): () => void {
  guardDiagnosticName = cliName;
  if (uninstallGuards !== null) return uninstallGuards;

  const onRejection = (reason: unknown): void => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    routeProcessError(error, 'unhandled rejection');
  };
  // Note: bin.ts installed its IME-aware uncaughtException handler first; it checks
  // areTuiProcessGuardsActive() and defers to this handler instead of re-throwing.
  const onException = (err: Error): void => {
    const error = err instanceof Error ? err : new Error(String(err));
    routeProcessError(error, 'uncaught exception');
  };
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);

  const uninstall = (): void => {
    // A later installation is not this disposer's to undo.
    if (uninstallGuards !== uninstall) return;
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
    uninstallGuards = null;
    liveChannel = null;
  };
  uninstallGuards = uninstall;
  return uninstall;
}
