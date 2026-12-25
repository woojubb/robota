/**
 * TUI-owned PTY harness.
 *
 * One reusable pseudo-terminal driver for end-to-end tests. Spawns a process in a real PTY (via
 * the prebuilt `@homebridge/node-pty-prebuilt-multiarch`, so Ink renders and reads input exactly as
 * in a user terminal), types into it and waits for what it draws. Two convenience spawners build on
 * the core:
 *
 * - `spawnPty` — drive any command (e.g. the built CLI binary).
 * - `spawnPtyFixture` — drive a TSX fixture through the `tsx/esm` import hook (no build step),
 *   the pattern used for focused source-level E2E.
 *
 * Input is ordered by what the child draws, never by time. A child reads as one chunk whatever
 * reached the terminal since its last read, and a chunk is not the keys in it: text joined with Enter
 * is a paste, and Escape joined with the key behind it is another key. So each step waits until the
 * step before it shows on the terminal, and a child of any speed reads the same input.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { spawn } from '@homebridge/node-pty-prebuilt-multiarch';
import { TestRunner } from 'vitest';

import { createPtyEnv } from './isolated-home.js';

import type { IPty } from '@homebridge/node-pty-prebuilt-multiarch';

const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][B0]|[\x00-\x08\x0b-\x1f]/g;

/** `output` without its escape sequences and control characters: the text a person reads. */
export function stripAnsi(output: string): string {
  return output.replace(ANSI_PATTERN, '');
}

/** An escape sequence whose end has not arrived yet; it is not text, so it is held back until it has. */
// eslint-disable-next-line no-control-regex
const UNFINISHED_ESCAPE_PATTERN = /\x1b(?:\[[0-9;?]*|\][^\x07\x1b]*\x1b?|[()])?$/;

/**
 * Ends a wait for something that never comes. It decides nothing else, so it is not tuned to any step
 * or platform: it is half of the running test's own hang bound, so a stuck step reports what was on
 * the terminal before the test ends without saying.
 */
export function ptyHangBoundMs(): number {
  const test = TestRunner.getCurrentTest();
  if (test === undefined) throw new Error('The PTY harness waits only inside a test or its hooks');
  return test.timeout / 2;
}

const OUTPUT_TAIL_LENGTH = 2000;
/** Grace before escalating a lingering PTY child from SIGTERM to SIGKILL. */
const PTY_KILL_GRACE_MS = 2000;

/**
 * A console host on Windows asks who its terminal is before it shows anything, and holds the child's
 * output back for seconds until it knows. It passes over the answer of a plain VT100 as if none had
 * come, so this one names a conformance level (61) and a feature (22, colour), as current terminals do.
 */
const DEVICE_ATTRIBUTES_REQUEST = '\x1b[c';
const DEVICE_ATTRIBUTES = '\x1b[?61;22c';

export interface IPtyRunOptions {
  command: string;
  args: string[];
  cwd: string;
  /**
   * Environment for the child. Defaults to {@link createPtyEnv} — a minimal env with an ISOLATED
   * HOME. Build overrides with `createPtyEnv({ ... })` rather than by hand, so a caller cannot
   * reintroduce the real `process.env.HOME` (which makes the suite depend on the host's `~`).
   */
  env?: NodeJS.ProcessEnv;
  cols?: number;
  rows?: number;
}

export interface IPtyRunSession {
  /** Send bytes as one write and wait for nothing: the caller waits for what they cause. */
  write(data: string): void;
  /**
   * Send `text` and wait until it is drawn. `echo` is how it shows; by default as the input of a
   * composer or text prompt ({@link drawnInput}). A masked field or a plain question names its own.
   */
  type(text: string, echo?: RegExp | string): Promise<void>;
  /**
   * {@link type} `text`, then Enter, which therefore arrives as a key of its own. Returns the mark
   * taken before Enter, for waiting on the answer. Until Enter is handled a frame may still show `text`.
   */
  submit(text: string, echo?: RegExp | string): Promise<number>;
  /**
   * Send one key, or one escape sequence, and wait until what it does is drawn. Returns the mark taken
   * before the key. A key that draws nothing has no answer to wait for: send the next key that does.
   */
  press(key: string, drawn: RegExp | string): Promise<number>;
  /** Wait until the ANSI-stripped output matches. */
  waitFor(pattern: RegExp | string): Promise<void>;
  /**
   * Current length of the ANSI-stripped output — a mark for `waitForSince`/`snapshotSince`.
   * The stripped output is CUMULATIVE (a transcript, not the current screen): a plain `waitFor`
   * also matches old frames and the echo of your own typed input. Take a mark before acting, then
   * assert only on what arrived after it.
   */
  outputOffset(): number;
  /** Like `waitFor`, but matches only output that arrived after the `since` mark. */
  waitForSince(since: number, pattern: RegExp | string): Promise<void>;
  /** Wait until `holds` is true, asked after everything the child writes; `what` names it in a failure. */
  waitUntil(what: string, holds: () => boolean): Promise<void>;
  /** ANSI-stripped output that arrived after the `since` mark. */
  snapshotSince(since: number): string;
  /** Current ANSI-stripped output. */
  snapshot(): string;
  /** Current raw (un-stripped) output. */
  raw(): string;
  /** Wait for process exit. */
  expectExit(): Promise<number>;
  /** Force-kill / cleanup (no-op if already exited). */
  dispose(): void;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toRegExp(pattern: RegExp | string): RegExp {
  return pattern instanceof RegExp ? pattern : new RegExp(escapeRegExp(pattern));
}

/**
 * `text` as a composer or text prompt draws it: behind the `> ` of its input line, wrapped anywhere,
 * and up to the end of that line, which is what tells it from a menu row that begins with it.
 */
export function drawnInput(text: string): RegExp {
  if (text === '' || text !== text.trim()) {
    throw new Error(
      `Input that starts or ends with a space does not show: ${JSON.stringify(text)}`,
    );
  }
  const characters = [...text].filter((character) => character.trim() !== '').map(escapeRegExp);
  return new RegExp(`> +${characters.join('\\s*')}[ █│]*\\n`, 'u');
}

/** Spawn any command in a real PTY and return a driving session. */
export function spawnPty(options: IPtyRunOptions): IPtyRunSession {
  let output = '';
  let text = '';
  let unfinished = '';
  let exitCode: number | undefined;
  const waits = new Set<() => void>();

  const pty: IPty = spawn(options.command, options.args, {
    name: 'xterm-256color',
    cols: options.cols ?? 100,
    rows: options.rows ?? 32,
    cwd: options.cwd,
    // The default HOME is a throwaway directory, never the developer's real one — a
    // Configured state and HOME are both isolated so the run cannot depend on the developer profile.
    env: createPtyEnv(options.env ?? {}),
    // The console host that current terminals bring along, which hands on what the child writes. The one
    // built into Windows redraws the screen in its own words, so nothing it sends is the child's.
    ...(process.platform === 'win32' ? { useConptyDll: true } : {}),
  });
  let identified = process.platform !== 'win32';

  const recheckWaits = (): void => {
    for (const recheck of [...waits]) recheck();
  };
  pty.onData((data) => {
    output += data;
    if (!identified && output.includes(DEVICE_ATTRIBUTES_REQUEST)) {
      identified = true;
      pty.write(DEVICE_ATTRIBUTES);
    }
    const arrived = unfinished + data;
    unfinished = UNFINISHED_ESCAPE_PATTERN.exec(arrived)?.[0] ?? '';
    text += stripAnsi(arrived.slice(0, arrived.length - unfinished.length));
    recheckWaits();
  });
  pty.onExit(({ exitCode: code }) => {
    exitCode = code;
    recheckWaits();
  });

  const waitUntil = (what: string, holds: () => boolean, since = 0): Promise<void> =>
    new Promise((resolve, reject) => {
      const end = (settle: () => void): void => {
        clearTimeout(hangBound);
        waits.delete(recheck);
        settle();
      };
      const recheck = (): void => {
        try {
          if (holds()) end(resolve);
        } catch (error) {
          end(() => reject(error));
        }
      };
      const hangBound = setTimeout(() => {
        const state = exitCode === undefined ? 'still running' : `exited with ${exitCode}`;
        const shown = text.slice(since).slice(-OUTPUT_TAIL_LENGTH);
        end(() =>
          reject(
            new Error(`PTY child (${state}) never got to: ${what}\n--- shown since ---\n${shown}`),
          ),
        );
      }, ptyHangBoundMs());
      waits.add(recheck);
      recheck();
    });

  const waitForSince = (since: number, pattern: RegExp | string): Promise<void> => {
    const regex = toRegExp(pattern);
    return waitUntil(String(regex), () => regex.test(text.slice(since)), since);
  };
  const press = async (key: string, drawn: RegExp | string): Promise<number> => {
    const mark = text.length;
    pty.write(key);
    await waitForSince(mark, drawn);
    return mark;
  };
  const type = async (typed: string, echo: RegExp | string = drawnInput(typed)): Promise<void> => {
    await press(typed, echo);
  };

  return {
    write(data: string): void {
      pty.write(data);
    },
    type,
    async submit(typed: string, echo?: RegExp | string): Promise<number> {
      await type(typed, echo);
      const mark = text.length;
      pty.write('\r');
      return mark;
    },
    press,
    waitFor: (pattern: RegExp | string): Promise<void> => waitForSince(0, pattern),
    outputOffset: (): number => text.length,
    waitForSince,
    waitUntil: (what: string, holds: () => boolean): Promise<void> => waitUntil(what, holds),
    snapshotSince: (since: number): string => text.slice(since),
    snapshot: (): string => text,
    raw: (): string => output,
    async expectExit(): Promise<number> {
      await waitUntil('its exit', () => exitCode !== undefined);
      return exitCode as number;
    },
    dispose(): void {
      if (exitCode !== undefined) return;
      try {
        pty.kill();
      } catch {
        // allow-fallback: process already exited — kill on a dead pty is a no-op by design
      }
      // Mirror the killProcessTree escalation pattern — a child that ignores SIGTERM
      // is force-killed after the grace window. Keep this test-local lifecycle implementation
      // independent of @robota-sdk/agent-os/process.
      const graceTimer = setTimeout(() => {
        if (exitCode === undefined) {
          try {
            pty.kill('SIGKILL');
          } catch {
            // allow-fallback: process exited during the grace window — SIGKILL is a no-op
          }
        }
      }, PTY_KILL_GRACE_MS);
      graceTimer.unref?.();
    },
  };
}

export interface ISpawnFixtureOptions {
  /** Extra argv passed to the fixture after its path (e.g. an output JSON path). */
  argv?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  cols?: number;
  rows?: number;
}

let tsxEsmHookPath: string | undefined;
function resolveTsxEsmHook(): string {
  // Lazily resolved so built-CLI consumers (which never run a TSX fixture) don't require tsx. `--import`
  // takes a module specifier, so the path goes in as a `file:` URL: a bare Windows path (`d:\...`) reads
  // as a URL with the scheme `d:` and the ESM loader refuses it.
  tsxEsmHookPath ??= pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href;
  return tsxEsmHookPath;
}

/**
 * Spawn a TSX fixture inside a PTY via the `tsx/esm` import hook. The fixture's own relative imports
 * resolve from its absolute path; `cwd` controls module resolution for bare specifiers (point it at
 * the package dir or repo root). Workspace packages resolve to their source, like the suite's own
 * imports, so no build decides what the fixture runs.
 */
export function spawnPtyFixture(
  fixturePath: string,
  options: ISpawnFixtureOptions,
): IPtyRunSession {
  return spawnPty({
    command: process.execPath,
    args: [
      '--conditions=source',
      '--import',
      resolveTsxEsmHook(),
      fixturePath,
      ...(options.argv ?? []),
    ],
    cwd: options.cwd,
    ...(options.env ? { env: options.env } : {}),
    ...(options.cols !== undefined ? { cols: options.cols } : {}),
    ...(options.rows !== undefined ? { rows: options.rows } : {}),
  });
}
