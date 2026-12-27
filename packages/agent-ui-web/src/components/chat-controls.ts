/** A chat can be opening on a healthy socket. Explain the task the person is waiting for. */
export function chatControlHint(connected: boolean, openingChat?: boolean): string | undefined {
  if (openingChat) return 'Opening chat…';
  return connected ? undefined : 'Reconnecting…';
}
