import { staticAssets, type TAssets } from '../adapters/transport/assets.js';
import { CONSOLE_FILES } from '../console/assets.generated.js';

/** The web console as embedded files, ready for a gateway's `assets`. */
export function consoleAssets(): TAssets {
  return staticAssets(CONSOLE_FILES);
}
