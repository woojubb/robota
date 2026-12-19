/**
 * Writes into the embed script the service's address, the one the script was answered at. The script cannot
 * tell by itself: after a redirect `document.currentScript.src` still names the address before it.
 */
export function fillEmbedOrigin(script: string, origin: string): string {
  return script.replace('__ORIGIN__', () => JSON.stringify(origin));
}
