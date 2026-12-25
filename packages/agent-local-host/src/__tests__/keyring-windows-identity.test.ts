import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createKeyring, serializeKeyring, type IKeyring } from '@robota-sdk/agent-keyring';
import { expect, it } from 'vitest';

import { createKeyringFileStore } from '../keyring-store.js';
import { readWindowsKeyringFile, removeWindowsMarker } from '../windows-keyring-read.js';

let fixture: Promise<{ readonly keyring: IKeyring }> | undefined;
function fixtureKeyring(): Promise<{ readonly keyring: IKeyring }> {
  fixture ??= createKeyring({ passphrase: 'correct horse battery staple' }).then(({ keyring, unlocked }) => {
    unlocked.lock();
    return { keyring };
  });
  return fixture;
}

it('creates and reads the same synthetic keyring on a real filesystem', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-identity-')));
  try {
    const path = join(root, 'secure', 'keyring.json');
    const { keyring } = await fixtureKeyring();
    const store = createKeyringFileStore({ root, path });
    store.create(keyring);
    const result = store.load();
    expect(result.status).toBe('present');
    if (result.status === 'present') {
      expect(serializeKeyring(result.keyring)).toBe(serializeKeyring(keyring));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('recovers an abandoned marker without waiting for an old dead owner', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-dead-marker-')));
  try {
    const secureDir = join(root, 'secure');
    const path = join(secureDir, 'keyring.json');
    const { keyring } = await fixtureKeyring();
    mkdirSync(secureDir);
    const marker = `${path}.lock`;
    const program = `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], JSON.stringify({ token: 'dead-owner', pid: process.pid, host: 'another-machine', monotonicMs: 0 })); process.stdout.write('ready'); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ['-e', program, marker], {
      cwd: root,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: root,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let complaint = '';
    child.stderr.on('data', (chunk) => (complaint += String(chunk)));
    const exited = once(child, 'close');
    const endedEarly = exited.then(() => {
      throw new Error(`The owner ended before it wrote its marker: ${complaint}`);
    });
    try {
      await Promise.race([once(child.stdout, 'data'), endedEarly]);
      child.kill('SIGKILL');
      await exited;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    const old = new Date(Date.now() - 120_000);
    utimesSync(marker, old, old);
    const store = createKeyringFileStore({ root, path });
    store.create(keyring);
    expect(store.load().status).toBe('present');
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'win32')(
  'refuses a final-component Windows symbolic link',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-reparse-')));
    try {
      const secure = join(root, 'secure');
      mkdirSync(secure);
      const path = join(secure, 'keyring.json');
      const target = join(root, 'target.json');
      const { keyring } = await fixtureKeyring();
      writeFileSync(target, serializeKeyring(keyring));
      symlinkSync(target, path, 'file');
      const store = createKeyringFileStore({ root, path });
      try {
        store.load();
        throw new Error('Expected a keyring refusal');
      } catch (error) {
        expect(error).toMatchObject({ code: 'symlink' });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === 'win32')(
  'does not read or remove a replacement at the checked path',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-replaced-')));
    try {
      const path = join(root, 'marker');
      const old = join(root, 'original');
      writeFileSync(path, 'original');
      let replacedWhileOpen = false;
      const first = readWindowsKeyringFile(path, 1024, () => {
        try {
          renameSync(path, old);
          writeFileSync(path, 'replacement');
          replacedWhileOpen = true;
        } catch (error) {
          expect(error).toMatchObject({ code: expect.stringMatching(/^(EPERM|EACCES|EBUSY)$/) });
        }
      });
      if (replacedWhileOpen) {
        expect(first.status).toBe('unreadable');
      } else {
        expect(first.status).toBe('present');
        if (first.status === 'present') expect(first.content.toString()).toBe('original');
      }
      const checked = readWindowsKeyringFile(path, 1024);
      expect(checked.status).toBe('present');
      if (checked.status !== 'present') throw new Error('Expected checked marker');
      renameSync(path, `${old}-checked`);
      writeFileSync(path, 'newer marker');
      expect(removeWindowsMarker(path, checked.identity, checked.modified)).toBe(false);
      expect(readFileSync(path, 'utf8')).toBe('newer marker');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === 'win32')('stops at the limit in a file that grew after it was opened', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-grown-')));
  try {
    const path = join(root, 'marker');
    writeFileSync(path, 'x'.repeat(16));
    expect(readWindowsKeyringFile(path, 16).status).toBe('present');
    expect(readWindowsKeyringFile(path, 16, () => appendFileSync(path, 'x'.repeat(1024))).status).toBe('too-large');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('can recover an oversized abandoned marker without reading the whole file', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-large-marker-')));
  try {
    const secure = join(root, 'secure');
    mkdirSync(secure);
    const path = join(secure, 'keyring.json');
    const marker = `${path}.lock`;
    writeFileSync(marker, Buffer.alloc(2048, 120));
    const old = new Date(Date.now() - 120_000);
    utimesSync(marker, old, old);
    const store = createKeyringFileStore({ root, path });
    const { keyring } = await fixtureKeyring();
    store.create(keyring);
    expect(store.load().status).toBe('present');
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
