/**
 * The line `--serve` writes once its WebSocket listener is bound, and its reader. The hosted runtime
 * follows it to reach the listener of a worker it started. It never carries the listener's token.
 */
export function webSocketListeningLine(port: number): string {
  return `WebSocket listening on ws://127.0.0.1:${port}`;
}

/** The port a complete output line announces; `undefined` for any other line. */
export function announcedWebSocketPort(line: string): number | undefined {
  const digits = /^WebSocket listening on ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(line)?.[1];
  const port = Number(digits);
  return port <= 65_535 ? port : undefined;
}
