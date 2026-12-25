import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { createFileRecoveryJournals } from './node';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots: string[] = [];

/** The child as plain JavaScript, built once, so no case waits for a loader before the kill. */
let child: string;
let built: string;

beforeAll(async () => {
  built = mkdtempSync(join(tmpdir(), 'file-recovery-journal-child-'));
  child = join(built, 'child.cjs');
  await build({
    entryPoints: [join(packageRoot, 'src', 'file-recovery-journal-crash-child.ts')],
    outfile: child,
    bundle: true,
    conditions: ['source'],
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
  });
});

afterAll(() => rmSync(built, { recursive: true, force: true }));

/** Starts the built child with only what it reads, and ends it with the test if it is still running. */
function startChild(env: Record<string, string>) {
  return new Promise<{ killed: boolean; status: number | null; stderr: string }>((resolve) => {
    // Windows cannot start a process without its system directory.
    const platform = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const running = execFile(
      process.execPath,
      [child],
      { env: { ...platform, ...env } },
      (_error, stdout, stderr) => {
        // Windows has no signals: killing a process ends it abnormally with no signal, no reply and
        // no error text.
        const killed =
          running.signalCode === 'SIGKILL' ||
          (process.platform === 'win32' &&
            running.exitCode !== 0 &&
            stdout === '' &&
            stderr === '');
        resolve({ killed, status: running.exitCode, stderr });
      },
    );
    onTestFinished(() => void running.kill('SIGKILL'));
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function run(kill: '' | 'mid-line') {
  const root = mkdtempSync(join(tmpdir(), 'file-recovery-journal-crash-'));
  roots.push(root);
  return { root, ...(await startChild({ JOURNAL_ROOT: root, JOURNAL_KILL: kill })) };
}

const scope = { conversationId: 'room', participantId: 'alice' };
const file = (root: string): string =>
  join(
    root,
    'recovery-journal',
    Buffer.from(scope.conversationId).toString('hex'),
    `${Buffer.from(scope.participantId).toString('hex')}.jsonl`,
  );

describe('the file recovery journal after a real process kill', () => {
  it('lets the child finish when nothing kills it', async () => {
    const done = await run('');
    expect(done.status, done.stderr).toBe(0);
    const read = await createFileRecoveryJournals(done.root).journal(scope).read();
    expect(read).toHaveLength(2);
  });

  it('refuses the torn line a killed append left, on read and on append, and keeps the file', async () => {
    const { root, killed } = await run('mid-line');
    expect(killed).toBe(true);
    const bytes = readFileSync(file(root));
    expect(bytes[bytes.length - 1]).not.toBe(0x0a);
    const journal = createFileRecoveryJournals(root).journal(scope);
    await expect(journal.read()).rejects.toMatchObject({ code: 'torn-tail' });
    await expect(
      journal.append({ kind: 'effect-call', attemptId: 'a1', actionId: 'x', callId: 'effect:x' }),
    ).rejects.toMatchObject({ code: 'torn-tail' });
    expect(readFileSync(file(root)).equals(bytes)).toBe(true);
  });
});
