/**
 * Writes into the embed script the addresses its chat may speak from, the one it opens the chat at first: where
 * the script was answered. It cannot tell by itself, because after a redirect `document.currentScript.src`
 * still names the address before it. Any other is where that address may lead once the script is on a page.
 */
export function fillEmbedOrigins(script: string, origins: readonly string[]): string {
  return script.replace('__ORIGINS__', () => JSON.stringify([...new Set(origins)]));
}
