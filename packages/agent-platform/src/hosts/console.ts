import { staticAssets, type TAssets } from '../adapters/transport/assets.js';
import { CONSOLE_FILES } from '../console/assets.generated.js';

const DEFAULT_TITLE = 'Platform console';

/** The web console as embedded files, ready for a gateway's `assets`, under the deployment's own title. */
export function consoleAssets(options: { title?: string } = {}): TAssets {
  const title = escape(options.title ?? DEFAULT_TITLE);
  const files = Object.fromEntries(
    Object.entries(CONSOLE_FILES).map(([path, file]) => [
      path,
      file.type.startsWith('text/html')
        ? { ...file, body: file.body.replaceAll(DEFAULT_TITLE, title) }
        : file,
    ]),
  );
  return staticAssets(files);
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
