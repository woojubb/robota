import { execFile } from 'node:child_process';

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

/** How the process ended, and what it wrote. */
export interface IEndedEditorProcess {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Run an ES module script that calls `executeEditorCommand` in a process of its own, for what can only
 * be seen when that process ends. `args` start at `process.argv[1]`. `testSignal` is the case's own: it
 * ends the process with a case that hangs.
 */
export function runEditorProcess(
  testSignal: AbortSignal,
  script: string,
  ...args: string[]
): Promise<IEndedEditorProcess> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ['--input-type=module', '-e', IMPORT_EDITOR_COMMAND + script, ...args],
      { signal: testSignal },
      (_error, stdout, stderr) =>
        resolve({ status: child.exitCode, signal: child.signalCode, stdout, stderr }),
    );
  });
}
