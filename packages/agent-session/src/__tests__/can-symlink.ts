import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function mayCreateSymlinks(): boolean {
  const root = mkdtempSync(join(tmpdir(), 'can-symlink-'));
  try {
    symlinkSync('target', join(root, 'link'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Whether this account may create symbolic links: Windows refuses it (EPERM) without Developer Mode
 * or the privilege. `it.runIf(canSymlink)` skips a case whose own fixture is a link, so the missing
 * privilege is reported as a skip and not as a failure of the code under test.
 */
export const canSymlink = mayCreateSymlinks();
