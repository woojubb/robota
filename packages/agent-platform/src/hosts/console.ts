import { staticAssets, type TAssets } from '../adapters/transport/assets.js';
import { CONSOLE_FILES } from '../console/assets.generated.js';

const DEFAULT_TITLE = 'Platform console';

const API_URL_TAG = '<meta name="platform-api-url" content="" />';

/**
 * The web console as embedded files, ready for a gateway's `assets`, under the deployment's own title.
 * `apiUrl` is where its guides tell machines to call, when the API answers on another host.
 */
export function consoleAssets(options: { title?: string; apiUrl?: string } = {}): TAssets {
  const title = escape(options.title ?? DEFAULT_TITLE);
  const apiTag = `<meta name="platform-api-url" content="${escape(options.apiUrl ?? '')}" />`;
  const files = Object.fromEntries(
    Object.entries(CONSOLE_FILES).map(([path, file]) => [
      path,
      file.type.startsWith('text/html')
        ? { ...file, body: file.body.replaceAll(DEFAULT_TITLE, title).replace(API_URL_TAG, apiTag) }
        : file,
    ]),
  );
  return staticAssets(files);
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
