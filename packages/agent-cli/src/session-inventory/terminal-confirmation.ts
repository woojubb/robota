import { isYes } from '../remote-control/operator-approval.js';
import { openSecureTerminal } from '../secure/secure-terminal.js';
import { forTerminal } from '../terminal-output/for-person.js';

import type { ISecretTerminalSession } from '../devices/secret-terminal.js';

/**
 * A yes typed at this process's own terminal: the controlling terminal, or the console on Windows. It
 * is not read from a pipe, so piped input cannot give it. No interactive terminal, Ctrl-C, Ctrl-D and
 * a terminal that goes away are a no.
 */
export async function confirmAtTerminal(
  question: string,
  prompt: string,
  openTerminal: () => ISecretTerminalSession | undefined = openSecureTerminal,
): Promise<boolean> {
  const terminal = openTerminal();
  if (terminal === undefined) return false;
  try {
    return await terminal.run(async (io) => {
      io.write(`${forTerminal(question)}\n`.replaceAll('\n', '\r\n'));
      return isYes(await io.readLine(prompt, { echo: true }));
    });
  } catch {
    return false;
  }
}
