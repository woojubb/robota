import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProductCapabilityPacks } from '../product-profile.js';

afterEach(() => vi.unstubAllEnvs());

describe('test-product Agent editor command composition', () => {
  it('keeps the CLI temporary directory identity and cleans it after editing', async () => {
    const fixtureDir = mkdtempSync(join(tmpdir(), 'test-product-editor-fixture-'));
    const capturePath = join(fixtureDir, 'opened-path');
    // A program and its argument, as `code -w` is: a script alone is no program on Windows.
    const editorPath = join(fixtureDir, 'fake-editor.cjs');
    writeFileSync(
      editorPath,
      "const { writeFileSync } = require('node:fs');\n" +
        'const [, , opened] = process.argv;\n' +
        'writeFileSync(process.env.EDITOR_CAPTURE_PATH, opened);\n' +
        "writeFileSync(opened, 'composed by CLI');\n",
      'utf8',
    );

    try {
      vi.stubEnv('VISUAL', undefined);
      vi.stubEnv('EDITOR', `${basename(process.execPath)} ${editorPath}`);
      vi.stubEnv('PATH', `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`);
      vi.stubEnv('EDITOR_CAPTURE_PATH', capturePath);
      const editor = createProductCapabilityPacks({ cwd: fixtureDir }, createTestProductRuntime())
        .flatMap((pack) => pack.commandModules ?? [])
        .flatMap((module) => module.systemCommands ?? [])
        .find((command) => command.name === 'editor');
      expect(editor).toBeDefined();

      const result = await editor!.execute(
        {
          canHandoffTerminal: () => true,
          runWithTerminal: async (run: () => Promise<unknown>) => run(),
          getCwd: () => fixtureDir,
        } as never,
        '',
      );
      const openedPath = readFileSync(capturePath, 'utf8');
      expect(result.message).toBe('composed by CLI');
      expect(basename(dirname(openedPath))).toMatch(/^test-product-editor-/);
      expect(existsSync(dirname(openedPath))).toBe(false);
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
