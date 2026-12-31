/** A new executor must never send a document to a legacy gateway's shared renderer. */
export const BROWSER_HOST = 'browser-render.internal';
export const MANAGED_RENDER = `http://${BROWSER_HOST}/isolated/render`;
export const TEST_RENDER = `http://${BROWSER_HOST}/isolated/test/render`;
export const BROWSER_SCOPE = 'x-robota-browser-scope';
export const MAX_RENDER_BYTES = 12 * 1024 * 1024;
