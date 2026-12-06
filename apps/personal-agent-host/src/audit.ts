import { appendFile, chmod, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

import { ensurePrivateDir, isNotFound, PRIVATE_FILE_MODE } from './fs-util.js';

export type AuditResult = 'ok' | 'refused' | 'failed' | 'recovered';

export interface IAuditEntry {
  ts: string;
  actor: string;
  command: string;
  account: string | null;
  result: AuditResult;
  reason: string | null;
}

/** What the sidecar may hold; past it the entries stop and one marker line says so. */
const HELD_LIMIT_BYTES = 256 * 1024;
const OVERFLOW_COMMAND = 'audit-overflow';

/**
 * Append-only JSON lines, owner-only. Callers pass reasons that are already free of secrets. An
 * entry the log cannot take is kept in a sidecar beside it and moved into the log, in order, by the
 * next write that succeeds or by the next open.
 */
export class AuditLog {
  private constructor(
    private readonly path: string,
    private readonly heldPath: string,
    private readonly heldLimit: number,
  ) {}

  static async open(path: string, options: { heldLimitBytes?: number } = {}): Promise<AuditLog> {
    await ensurePrivateDir(dirname(path));
    const log = new AuditLog(path, `${path}.held`, options.heldLimitBytes ?? HELD_LIMIT_BYTES);
    for (const file of [log.path, log.heldPath]) {
      try {
        await chmod(file, PRIVATE_FILE_MODE);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
    // Held entries from before a restart come first; a log still unwritable keeps them for later.
    await log.release().catch(() => undefined);
    return log;
  }

  async append(entry: Omit<IAuditEntry, 'ts'> & { ts?: string }): Promise<void> {
    const { ts, ...rest } = entry;
    const line: IAuditEntry = { ts: ts ?? new Date().toISOString(), ...rest };
    try {
      await this.release();
      await appendFile(this.path, `${JSON.stringify(line)}\n`, { mode: PRIVATE_FILE_MODE });
    } catch (error) {
      await this.hold(line).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Moves the held entries into the log, then removes the sidecar. A crash between the two repeats
   * them on the next try; it never drops one.
   */
  private async release(): Promise<void> {
    let held: string;
    try {
      held = await readFile(this.heldPath, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    await appendFile(this.path, held, { mode: PRIVATE_FILE_MODE });
    await unlink(this.heldPath).catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
    });
  }

  private async hold(line: IAuditEntry): Promise<void> {
    let held = '';
    try {
      held = await readFile(this.heldPath, 'utf8');
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    if (held.includes(`"command":"${OVERFLOW_COMMAND}"`)) return;
    const next =
      Buffer.byteLength(held) + Buffer.byteLength(JSON.stringify(line)) > this.heldLimit
        ? {
            ts: line.ts,
            actor: line.actor,
            command: OVERFLOW_COMMAND,
            account: null,
            result: 'failed',
            reason: 'later entries were dropped while the audit log could not be written',
          }
        : line;
    await appendFile(this.heldPath, `${JSON.stringify(next)}\n`, { mode: PRIVATE_FILE_MODE });
  }
}
