import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openTelegramBroker } from '../node/telegram-broker.js';

let dir: string;
const token = '54321:synthetic_fixture';
const owner = 4_000_000_001;
const worker = new URL('../../testing/bot-broker.mjs', import.meta.url);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'private-bot-'));
  mkdirSync(join(dir, 'state'));
  writeFileSync(join(dir, 'key'), token, { mode: 0o600 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('runs fixed API calls in a separate clean process and interrupts a blocked poll on close', async () => {
  const broker = openTelegramBroker(
    { owner, tokenFile: join(dir, 'key'), stateDir: join(dir, 'state') },
    worker,
  );
  try {
    expect(await broker.request({ action: 'identify' })).toEqual({ kind: 'bot', id: 54321 });
    expect(await broker.request({ action: 'poll' })).toEqual({
      kind: 'update',
      id: 12,
      text: 'hello',
    });
    expect(await broker.request({ action: 'send', text: 'reply' })).toEqual({ kind: 'sent' });
    const pending = broker.request({ action: 'poll', offset: 13 });
    await broker.close();
    expect(await pending).toEqual({ kind: 'unavailable' });
  } finally {
    await broker.close();
  }
});

it('refuses unsafe token paths and malformed credentials before any network access', async () => {
  const bad = ['state/bot', 'invalid'];
  writeFileSync(join(dir, 'state/bot'), token, { mode: 0o600 });
  writeFileSync(join(dir, 'invalid'), 'broken', { mode: 0o600 });
  if (process.platform !== 'win32') {
    chmodSync(join(dir, 'key'), 0o644);
    symlinkSync(join(dir, 'key'), join(dir, 'link'));
    bad.push('key', 'link');
  }
  for (const path of bad) {
    const broker = openTelegramBroker(
      { owner, tokenFile: join(dir, path), stateDir: join(dir, 'state') },
      worker,
    );
    try {
      expect(await broker.request({ action: 'identify' })).toEqual({ kind: 'refused' });
    } finally {
      await broker.close();
    }
  }
});
