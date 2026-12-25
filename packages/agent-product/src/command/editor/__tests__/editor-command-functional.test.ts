/**
 * `/editor` — framework functional test.
 *
 * Drives the command through a REAL InteractiveSession with an injected fake handoff and a FAKE
 * editor (a tiny script that writes known content to its file arg). Verifies the round-trip: the
 * command opens the editor via `runWithTerminal`, captures the saved text, and cleans up — without a
 * real interactive editor (which is a manual gate).
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { scriptedSession, type ScriptedSessionHarness } from '@robota-sdk/agent-framework/testing';

import { createEditorCommandModule } from '../editor-command-module.js';

import type { IResolvedEditor } from '../resolve-editor.js';
import type { ITerminalHandoff } from '@robota-sdk/agent-interface/session';

const TEST_TIMEOUT = 20_000;

function fakeHandoff(canHandoff: boolean): ITerminalHandoff {
  return {
    canHandoffTerminal: canHandoff,
    async runWithTerminal<T>(fn: () => Promise<T>): Promise<T> {
      return fn();
    },
  };
}

/** An editor that writes `content` into the file it is given and records that file's path. */
function installFakeEditor(content: string): { editor: IResolvedEditor; openedPath: () => string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-fake-editor-')));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'fake editor.cjs');
  const opened = join(dir, 'opened-path');
  writeFileSync(
    script,
    [
      "const { writeFileSync } = require('node:fs');",
      `writeFileSync(process.argv[2], ${JSON.stringify(content)});`,
      `writeFileSync(${JSON.stringify(opened)}, process.argv[2]);`,
    ].join('\n'),
  );
  return {
    editor: { command: process.execPath, args: [script] },
    openedPath: () => readFileSync(opened, 'utf8'),
  };
}

let h: ScriptedSessionHarness | undefined;
afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

describe('/editor command (framework functional)', () => {
  it(
    'opens the editor via the handoff and returns the saved text',
    async () => {
      const { editor } = installFakeEditor('composed in editor');
      h = scriptedSession({
        turns: [{ text: 'unused' }],
        terminalHandoff: fakeHandoff(true),
        commandModules: [createEditorCommandModule(undefined, undefined, editor)],
      });

      const result = await h.command('editor', '');

      expect(result?.success).toBe(true);
      expect(result?.message).toBe('composed in editor');
      expect((result?.data as { content: string }).content).toBe('composed in editor');
    },
    TEST_TIMEOUT,
  );

  it(
    'uses a neutral temporary directory and removes it after editing',
    async () => {
      const { editor, openedPath } = installFakeEditor('neutral draft');
      h = scriptedSession({
        turns: [{ text: 'unused' }],
        terminalHandoff: fakeHandoff(true),
        commandModules: [createEditorCommandModule(undefined, undefined, editor)],
      });

      const result = await h.command('editor', '');

      expect(result?.message).toBe('neutral draft');
      expect(basename(dirname(openedPath()))).toMatch(/^agent-editor-/);
      expect(existsSync(dirname(openedPath()))).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    'is unavailable when there is no interactive terminal',
    async () => {
      h = scriptedSession({
        turns: [{ text: 'unused' }],
        commandModules: [
          createEditorCommandModule(undefined, undefined, { command: 'never-started', args: [] }),
        ],
      });

      const result = await h.command('editor', '');

      expect(result?.success).toBe(false);
      expect(result?.message).toMatch(/unavailable/i);
    },
    TEST_TIMEOUT,
  );
});
