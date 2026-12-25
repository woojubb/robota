/**
 * Opens this process's terminal input for an app that reads single keys. Raw mode comes first: on
 * Windows a read that began in line mode is cancelled when the mode changes, and what was typed by then
 * is gone with it.
 */
export function openTerminalInput(): void {
  const { stdin } = process;
  if (stdin.isTTY && typeof stdin.setRawMode === 'function') stdin.setRawMode(true);
  stdin.resume();
}
