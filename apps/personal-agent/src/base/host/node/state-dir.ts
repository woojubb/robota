/**
 * Where the personal agent keeps its state.
 *
 * Everything the agent keeps lives under one owner-private state directory, so a local install, a
 * test run and a container differ only in which directory they hand in.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The state directory: an explicit one, else `$PERSONAL_AGENT_STATE_DIR`, else `~/.robota/personal`. */
export function resolveStateDir(
  explicit: string | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  if (explicit !== undefined && explicit !== '') return explicit;
  const fromEnvironment = environment['PERSONAL_AGENT_STATE_DIR'];
  if (fromEnvironment !== undefined && fromEnvironment !== '') return fromEnvironment;
  return join(environment['HOME'] ?? homedir(), '.robota', 'personal');
}

/**
 * Create the state directory owner-only. An existing directory is used only when nobody else can
 * read it, or when it is empty (then it is tightened): permissions are never changed on a directory
 * that already holds someone's files, such as a home directory named by mistake.
 */
export function ensureStateDir(stateDir: string): void {
  if (!existsSync(stateDir)) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    return;
  }
  if (process.platform === 'win32') return;
  const mode = statSync(stateDir).mode & 0o777;
  if ((mode & 0o077) === 0) return;
  if (readdirSync(stateDir).length > 0) {
    throw new Error(
      `${stateDir} is readable by other users; choose an owner-only or empty state directory`,
    );
  }
  chmodSync(stateDir, 0o700);
}
