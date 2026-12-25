import { runProcessEndNow } from '@robota-sdk/agent-core/node';

import { areTuiProcessGuardsActive, classifyUncaughtException } from './process-guards.js';
import { writeErrorText } from './terminal-output/for-person.js';

let uninstall: (() => void) | undefined;
let diagnosticName = 'CLI';

export function formatCliImeHint(cliName: string): string {
  return (
    `\n[${cliName}] CJK/IME input error — this is a known issue with macOS Terminal.app.\n` +
    '  Workaround: use iTerm2 (https://iterm2.com) or input your prompt in English.\n' +
    '  Alternatively, use headless mode: -p "your prompt here"\n\n'
  );
}

/**
 * One process policy; interactive guards own TUI errors, while headless crashes fail fast.
 * Returns what removes the policy.
 */
export function installCliCrashPolicy(cliName: string): () => void {
  diagnosticName = cliName;
  if (uninstall !== undefined) return uninstall;
  const onException = (error: Error): void => {
    const decision = classifyUncaughtException(error, areTuiProcessGuardsActive());
    if (decision === 'ime-hint') {
      writeErrorText(formatCliImeHint(diagnosticName));
      return;
    }
    if (decision === 'guard-owned') return;
    // Rethrowing from this handler ends the process without an `exit` event, so the run's scratch
    // directories (conversation content) are removed, and the groups of children in their own session
    // ended, here; the exit code stays the fatal-handler one.
    runProcessEndNow();
    throw error;
  };
  process.on('uncaughtException', onException);
  const remove = (): void => {
    // A later installation is not this disposer's to undo.
    if (uninstall !== remove) return;
    process.off('uncaughtException', onException);
    uninstall = undefined;
  };
  uninstall = remove;
  return remove;
}
