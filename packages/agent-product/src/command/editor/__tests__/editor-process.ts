import { spawnSync } from 'node:child_process';

import type { SpawnSyncReturns } from 'node:child_process';

const editorModule = new URL('../editor-command.ts', import.meta.url).href;

/**
 * Node reads the package's TypeScript source itself. A source names its siblings by the `.js` they are
 * built to, so in a `.ts` file such a name means the `.ts` beside it.
 */
const IMPORT_EDITOR_COMMAND = `
import { registerHooks } from 'node:module';
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(
      specifier.startsWith('.') && context.parentURL?.endsWith('.ts')
        ? specifier.replace(/\\.js$/, '.ts')
        : specifier,
      context,
    ),
});
const { executeEditorCommand } = await import(${JSON.stringify(editorModule)});
`;

/**
 * Run an ES module script that calls `executeEditorCommand` in a process of its own, for what can only
 * be seen when that process ends. `args` start at `process.argv[1]`.
 */
export function runEditorProcess(script: string, ...args: string[]): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    ['--input-type=module', '-e', IMPORT_EDITOR_COMMAND + script, ...args],
    { encoding: 'utf8', timeout: 30_000 },
  );
}
