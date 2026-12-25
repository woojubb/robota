const BEFORE_PORT = 'WebSocket listening on ws://127.0.0.1:';
const PORT_DIGITS = /^[1-9]\d{0,4}$/u;

/**
 * The line `--serve` writes once its WebSocket listener is bound, and its reader. The hosted runtime
 * follows it to reach the listener of a worker it started. It never carries the listener's token.
 */
export function webSocketListeningLine(port: number): string {
  return `${BEFORE_PORT}${port}`;
}

/** The port a complete output line announces; `undefined` for any other line. */
export function announcedWebSocketPort(line: string): number | undefined {
  if (!line.startsWith(BEFORE_PORT)) return undefined;
  const digits = line.slice(BEFORE_PORT.length);
  return PORT_DIGITS.test(digits) && Number(digits) <= 65_535 ? Number(digits) : undefined;
}

/** Whether more output could still turn the start of a line into the announcement. */
export function mayBecomeListeningLine(start: string): boolean {
  if (BEFORE_PORT.startsWith(start)) return true;
  return start.startsWith(BEFORE_PORT) && PORT_DIGITS.test(start.slice(BEFORE_PORT.length));
}
