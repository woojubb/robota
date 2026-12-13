/**
 * Keys and pastes are listened for through `key-input.ts` only.
 *
 * Ink's own `useInput` and `usePaste` attach a listener in a pass after the commit that shows its
 * component, so a surface that used them directly would miss the key typed at its first frame. The wrappers in
 * `key-input.ts` close that gap, and this scan fails on any other source file that takes the Ink hooks,
 * by name or with the whole module. Comments are removed first, so a word or a quote in one neither
 * hides an import nor names an innocent file. A dynamic import is lint's to refuse. Precedent:
 * `palette-consistency.test.ts`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONLY_ENTRY = 'key-input.ts';
/** What one statement takes from Ink: an import or a re-export, in either quote style. */
const FROM_INK = /\b(?:import|export)\b([^;'"]*?)\bfrom\s*['"]ink['"]/gsu;
/** The hooks by name, or the whole module, which carries them. */
const LISTENER_HOOK = /\b(?:useInput|usePaste)\b|\*/u;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

function takesListenerHooks(source: string): boolean {
  const code = source.replace(COMMENT, '');
  return [...code.matchAll(FROM_INK)].some((match) => LISTENER_HOOK.test(match[1] ?? ''));
}

describe('key and paste listeners', () => {
  it('reach Ink through key-input.ts only', () => {
    const offenders = sourceFiles(SRC_ROOT)
      .filter((path) => takesListenerHooks(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC_ROOT, path).split(sep).join('/'))
      .filter((file) => file !== ONLY_ENTRY);
    expect(offenders).toEqual([]);
  });

  it('are found in every form a module can take them', () => {
    for (const taken of [
      "import { Box, useInput } from 'ink';",
      "import {\n  Box,\n  usePaste,\n} from 'ink';",
      'import Ink, { useInput } from "ink";',
      "import * as ink from 'ink';",
      "export { usePaste } from 'ink';",
      "export * from 'ink';",
      "import {\n  Box,\n  // Ink's own hook\n  useInput,\n} from 'ink';",
      "import {\n  Box, // one; two\n  useInput,\n} from 'ink';",
      'import {\n  Box,\n  /* the "raw" hook */\n  usePaste,\n} from \'ink\';',
    ]) {
      expect(takesListenerHooks(taken), taken).toBe(true);
    }
    for (const fine of [
      "import { Box, useApp } from 'ink';",
      "import type { Key } from 'ink';",
      "import { useInput } from './key-input.js';\nimport { Box } from 'ink';",
      "/**\n * Helpers this module does export to the views.\n */\nimport { Box } from 'ink';",
      "// We import nothing else.\nimport { Box } from 'ink';",
    ]) {
      expect(takesListenerHooks(fine), fine).toBe(false);
    }
  });
});
