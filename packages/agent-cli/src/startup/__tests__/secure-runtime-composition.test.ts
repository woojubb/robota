/**
 * What the CLI supplies to the secure-runtime start: the part of argv before `--`, the option names
 * that say a launch is supervised or serves, the secure decision and keyring of its own state root,
 * and the registration of the returned holder as the product's sealing. The agreement rule itself is
 * the local host's. Every process that runs as its own starts on a locked holder; the terminal's is
 * the one a person can unlock.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ArtifactLockedError } from '@robota-sdk/agent-core';
import { SUPERVISED_SPAWNER_PAIR_FLAG } from '@robota-sdk/agent-local-host';
import { createRuntimeIdentity } from '@robota-sdk/agent-keyring';
import { FIXTURE_PASSPHRASE } from '@robota-sdk/agent-local-host/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cleanupTestProductRuntimes,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import {
  enableSecureConversations,
  resolveRuntimeAgain,
} from '../../__tests__/helpers/secure-product-state.js';
import {
  DEBUGGER_ATTACH_OPT_OUT_ENV,
  debuggerAttachState,
  resetDebuggerAttachStateForTests,
} from '../../secure/debugger-attach.js';
import {
  overrideProductSecureMode,
  productKeyHolder,
  productSecureMode,
  resolveProductSessionSealing,
} from '../../product/session-sealing.js';
import {
  registerLockedKeyHolder,
  startSecureRuntimeOrExit,
} from '../secure-runtime-composition.js';

// The wiring below is checked against a stand-in for the kernel call: running it for real would
// make the test worker itself undebuggable on macOS (`debugger-attach-kernel.test.ts` runs it for real).
const denyDebuggerAttachOnMacos = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../process-hardening.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../process-hardening.js')>()),
  denyDebuggerAttachOnMacos,
}));
// The policy is told a platform; the process keeps its own, which its keyring file is read and written by.
const attachPolicy = vi.hoisted(() => ({ platform: undefined as NodeJS.Platform | undefined }));
vi.mock('../../secure/debugger-attach.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../secure/debugger-attach.js')>();
  return {
    ...actual,
    denyDebuggerAttachForReadKeys: (options: Parameters<typeof actual.denyDebuggerAttachForReadKeys>[0]) =>
      actual.denyDebuggerAttachForReadKeys({ ...options, platform: attachPolicy.platform }),
  };
});

const report = vi.hoisted(() => vi.fn<(line: string) => number>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    writeSync: (...args: Parameters<typeof fs.writeSync>) =>
      args[0] === 2 ? report(args[1]) : fs.writeSync(...args),
  };
});

const homes: string[] = [];

beforeEach(() => {
  denyDebuggerAttachOnMacos.mockClear();
  resetDebuggerAttachStateForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanupTestProductRuntimes();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A runtime whose state root has secure conversations on, with its keyring file unless told not to. */
async function secureRuntime(options: { readonly keyring?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'locked-holder-'));
  homes.push(home);
  const plain = createTestProductRuntime('test-product', { HOME: home });
  await enableSecureConversations(plain, options);
  return resolveRuntimeAgain(plain);
}

const REFUSAL = /sealing key holder is unavailable; no conversation store may open/u;

function exitSpy(): { readonly stderr: string[] } {
  const stderr: string[] = [];
  report.mockImplementation((line) => {
    stderr.push(line);
    return Buffer.byteLength(line);
  });
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('exit');
  });
  return { stderr };
}

describe('the options the start reads', () => {
  it('stop at the first `--`, so a prompt that spells a flag is text', () => {
    const exits = exitSpy();
    const runtime = createTestProductRuntime();

    expect(
      startSecureRuntimeOrExit(
        runtime,
        ['node', 'cli', '-p', '--', SUPERVISED_SPAWNER_PAIR_FLAG, '--serve'],
        undefined,
      ),
    ).toBeUndefined();
    expect(exits.stderr).toEqual([]);
  });

  it('name a supervised launch and a serve by this CLI own option names', () => {
    const exits = exitSpy();
    const runtime = createTestProductRuntime();
    overrideProductSecureMode(runtime, true);

    for (const argv of [
      ['node', 'cli', '--serve'],
      ['node', 'cli', '--supervised-session-id', 'a'],
      ['node', 'cli', '--supervised-session-id=a'],
    ]) {
      expect(() => startSecureRuntimeOrExit(runtime, argv, undefined)).toThrow('exit');
    }
    expect(exits.stderr).toHaveLength(3);
    for (const message of exits.stderr) expect(message).toMatch(/only with the pair/u);
  });

  it('leave a secure process that is not a runtime alone', () => {
    const exits = exitSpy();
    const runtime = createTestProductRuntime();
    overrideProductSecureMode(runtime, true);

    expect(
      startSecureRuntimeOrExit(runtime, ['node', 'cli', '-p', 'hi'], undefined),
    ).toBeUndefined();
    expect(exits.stderr).toEqual([]);
  });
});

describe('the key holder of a secure runtime', () => {
  it('is registered as the sealing of the runtime it was made for', () => {
    exitSpy();
    const runtime = createTestProductRuntime();
    overrideProductSecureMode(runtime, true);
    const identity = createRuntimeIdentity();

    const started = startSecureRuntimeOrExit(
      runtime,
      ['node', 'cli', '--serve', '--supervised-session-id', 'a', SUPERVISED_SPAWNER_PAIR_FLAG],
      identity,
    );

    expect(productSecureMode(runtime)).toBe(true);
    expect(started?.identity).toBe(identity);
    expect(started?.holder).toBeDefined();
    expect(productKeyHolder(runtime)).toBe(started?.holder);
  });

  it('is not made for a plain runtime, which has no spawner to answer', () => {
    exitSpy();
    const runtime = createTestProductRuntime();

    expect(
      startSecureRuntimeOrExit(runtime, ['node', 'cli', '--serve'], undefined),
    ).toBeUndefined();
    expect(productKeyHolder(runtime)).toBeUndefined();
  });
});

describe('the locked key holder of the surfaces that run as their own process', () => {
  it.each([
    ['print mode', ['node', 'cli', '-p', 'hi']],
    ['--goal', ['node', 'cli', '--goal', 'finish']],
    ['acp', ['node', 'cli', 'acp']],
    ['MCP over stdio', ['node', 'cli', 'mcp', 'serve']],
  ])('is registered as the sealing of %s, and holds no read key', async (_surface, argv) => {
    const runtime = await secureRuntime();

    const holder = registerLockedKeyHolder(runtime, argv, undefined);

    expect(holder).toBeDefined();
    expect(productKeyHolder(runtime)).toBe(holder);
    expect(holder?.isUnlocked).toBe(false);
    const sealing = resolveProductSessionSealing(runtime);
    if (sealing === 'plain') throw new Error('a secure process never seals plain');
    const context = { kind: 'session-record', id: 'session_locked_holder' } as const;
    const sealed = sealing.sealer.sealBytes(Buffer.from('CANARY-locked-write'), context);
    expect(Buffer.from(sealed).includes(Buffer.from('CANARY-locked-write'))).toBe(false);
    // Nothing here ever unlocked, so what it sealed does not open for it either.
    expect(() => sealing.sealer.openBytes(sealed, context)).toThrow(ArtifactLockedError);
    expect(holder?.isUnlocked).toBe(false);
  });

  it.each([
    ['usage', ['node', 'cli', 'usage']],
    ['the direct user-local command with a print flag', ['node', 'cli', 'user-local', 'list', '-p']],
    ['the direct user-local command', ['node', 'cli', 'user-local', 'list']],
    ['a session listing, even with a print flag', ['node', 'cli', 'session', 'list', '-p']],
    ['a daemon start', ['node', 'cli', 'daemon', 'start']],
    ['a background session start', ['node', 'cli', 'session', 'start', '--background']],
    ['the attached terminal', ['node', 'cli', '--attach']],
    ['a served runtime without its pair', ['node', 'cli', '--serve']],
    ['MCP over HTTP', ['node', 'cli', 'mcp', 'serve', '--http-token-file', '/tmp/robota-token']],
    ['help', ['node', 'cli', '-p', '--help']],
  ])('registers no holder for %s, so its stores still refuse', async (_what, argv) => {
    const runtime = await secureRuntime();

    expect(registerLockedKeyHolder(runtime, argv, undefined)).toBeUndefined();

    expect(productKeyHolder(runtime)).toBeUndefined();
    expect(() => resolveProductSessionSealing(runtime)).toThrow(REFUSAL);
  });

  it.each([
    ['the terminal', ['node', 'cli']],
    ['a continued terminal session', ['node', 'cli', '--continue']],
    ['a terminal given a first prompt', ['node', 'cli', 'fix the failing test']],
  ])('is registered for %s, starts locked, and is the one a person can unlock', async (_what, argv) => {
    const runtime = await secureRuntime();

    const holder = registerLockedKeyHolder(runtime, argv, undefined);

    expect(holder).toBeDefined();
    expect(productKeyHolder(runtime)).toBe(holder);
    expect(holder?.isUnlocked).toBe(false);
    const sealing = resolveProductSessionSealing(runtime);
    if (sealing === 'plain') throw new Error('a secure process never seals plain');
    const context = { kind: 'session-record', id: 'session_terminal_holder' } as const;
    const sealed = sealing.sealer.sealBytes(Buffer.from('CANARY-terminal-write'), context);
    expect(Buffer.from(sealed).includes(Buffer.from('CANARY-terminal-write'))).toBe(false);
    // Locked is write-only: what the terminal sealed does not open until the person unlocks.
    expect(() => sealing.sealer.openBytes(sealed, context)).toThrow(ArtifactLockedError);

    await holder?.unlock({ type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    expect(Buffer.from(sealing.sealer.openBytes(sealed, context)).toString()).toBe(
      'CANARY-terminal-write',
    );
    holder?.lock('explicit');
    expect(() => sealing.sealer.openBytes(sealed, context)).toThrow(ArtifactLockedError);
  });

  it('registers none for a plain state root, whose stores stay plain, even beside a keyring file', async () => {
    // `secure setup` made the keyring and `secure enable` has not run, so the mode is still plain.
    const home = mkdtempSync(join(tmpdir(), 'locked-holder-plain-'));
    homes.push(home);
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    await enableSecureConversations(runtime, { mode: false });

    expect(
      registerLockedKeyHolder(runtime, ['node', 'cli', '-p', 'hi'], undefined),
    ).toBeUndefined();

    expect(productKeyHolder(runtime)).toBeUndefined();
    expect(resolveProductSessionSealing(runtime)).toBe('plain');
  });

  it('leaves a supervised runtime with the holder its spawner pair gave it', async () => {
    exitSpy();
    const runtime = await secureRuntime();
    const started = startSecureRuntimeOrExit(
      runtime,
      ['node', 'cli', '--serve', '--supervised-session-id', 'a', SUPERVISED_SPAWNER_PAIR_FLAG],
      createRuntimeIdentity(),
    );

    // Even an argument list that reads as print mode adds nothing beside the runtime's own holder.
    expect(registerLockedKeyHolder(runtime, ['node', 'cli', '-p', 'hi'], started)).toBeUndefined();

    expect(productKeyHolder(runtime)).toBe(started?.holder);
  });

  it.each([
    ['missing', undefined],
    ['not a keyring', 'this is not a keyring'],
  ])('still refuses every store when the keyring file is %s', async (_state, content) => {
    const runtime = await secureRuntime({ keyring: false });
    if (content !== undefined) {
      writeFileSync(runtime.layout.userPaths.keyring, content, { mode: 0o600 });
    }

    expect(
      registerLockedKeyHolder(runtime, ['node', 'cli', '-p', 'hi'], undefined),
    ).toBeUndefined();

    expect(productKeyHolder(runtime)).toBeUndefined();
    expect(() => resolveProductSessionSealing(runtime)).toThrow(REFUSAL);
  });
});

describe('refusing debugger attach in the processes that can hold read keys', () => {
  const onDarwin = (): void => {
    attachPolicy.platform = 'darwin';
  };
  afterEach(() => {
    attachPolicy.platform = undefined;
  });
  const SUPERVISED = [
    'node',
    'cli',
    '--serve',
    '--supervised-session-id',
    'a',
    SUPERVISED_SPAWNER_PAIR_FLAG,
  ];

  it('applies the call in the terminal before it can unlock', async () => {
    onDarwin();
    const runtime = await secureRuntime();

    const holder = registerLockedKeyHolder(runtime, ['node', 'cli'], undefined);

    expect(denyDebuggerAttachOnMacos).toHaveBeenCalledTimes(1);
    expect(debuggerAttachState()).toBe('denied');
    await holder?.unlock({ type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
    expect(holder?.isUnlocked).toBe(true);
  });

  it('applies the call in a supervised runtime before an owner can hand it keys', async () => {
    onDarwin();
    exitSpy();
    const runtime = await secureRuntime();

    startSecureRuntimeOrExit(runtime, SUPERVISED, createRuntimeIdentity());

    expect(denyDebuggerAttachOnMacos).toHaveBeenCalledTimes(1);
    expect(debuggerAttachState()).toBe('denied');
  });

  it.each([
    ['print mode', ['node', 'cli', '-p', 'hi']],
    ['acp', ['node', 'cli', 'acp']],
    ['MCP over stdio', ['node', 'cli', 'mcp', 'serve']],
  ])('leaves %s debuggable: it never holds a read key', async (_surface, argv) => {
    onDarwin();
    const runtime = await secureRuntime();

    registerLockedKeyHolder(runtime, argv, undefined);

    expect(denyDebuggerAttachOnMacos).not.toHaveBeenCalled();
    expect(debuggerAttachState()).toBe('not-applicable');
  });

  it('leaves a plain runtime and a command alone', async () => {
    onDarwin();
    const plain = createTestProductRuntime();
    exitSpy();
    startSecureRuntimeOrExit(plain, ['node', 'cli', '--serve'], undefined);
    const runtime = await secureRuntime();
    registerLockedKeyHolder(runtime, ['node', 'cli', 'session', 'list'], undefined);

    expect(denyDebuggerAttachOnMacos).not.toHaveBeenCalled();
  });

  it('does nothing off macOS', async () => {
    attachPolicy.platform = 'linux';
    const runtime = await secureRuntime();

    registerLockedKeyHolder(runtime, ['node', 'cli'], undefined);

    expect(denyDebuggerAttachOnMacos).not.toHaveBeenCalled();
    expect(debuggerAttachState()).toBe('not-applicable');
  });

  it('skips the call under the opt-out and then refuses to open read keys', async () => {
    onDarwin();
    const home = mkdtempSync(join(tmpdir(), 'locked-holder-optout-'));
    homes.push(home);
    const plain = createTestProductRuntime('test-product', {
      HOME: home,
      // The product-prefixed spelling, as a user sets it; the runtime folds it into the canonical name.
      TEST_PRODUCT_ALLOW_DEBUGGER_ATTACH: '1',
    });
    await enableSecureConversations(plain);
    const runtime = resolveRuntimeAgain(plain);
    expect(runtime.environment[DEBUGGER_ATTACH_OPT_OUT_ENV]).toBe('1');

    const holder = registerLockedKeyHolder(runtime, ['node', 'cli'], undefined);

    expect(denyDebuggerAttachOnMacos).not.toHaveBeenCalled();
    expect(debuggerAttachState()).toBe('opted-out');
    await expect(
      holder?.unlock({ type: 'passphrase', passphrase: FIXTURE_PASSPHRASE }),
    ).rejects.toThrow('TEST_PRODUCT_ALLOW_DEBUGGER_ATTACH');
    expect(holder?.isUnlocked).toBe(false);
  });

  it('refuses an owner grant at the supervised runtime under the opt-out, naming the variable', async () => {
    onDarwin();
    exitSpy();
    const home = mkdtempSync(join(tmpdir(), 'locked-holder-optout-grant-'));
    homes.push(home);
    const plain = createTestProductRuntime('test-product', {
      HOME: home,
      TEST_PRODUCT_ALLOW_DEBUGGER_ATTACH: '1',
    });
    await enableSecureConversations(plain);
    const runtime = resolveRuntimeAgain(plain);

    const started = startSecureRuntimeOrExit(runtime, SUPERVISED, createRuntimeIdentity());

    expect(denyDebuggerAttachOnMacos).not.toHaveBeenCalled();
    expect(() => started?.holder.unlockWithGrant({} as never)).toThrow(
      'TEST_PRODUCT_ALLOW_DEBUGGER_ATTACH',
    );
    expect(started?.holder.isUnlocked).toBe(false);
  });
});
