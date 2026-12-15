/**
 * The packaged app's entry. Its only static import is the remote debugging refusal, so in the bundled main process,
 * where shared chunks load before an entry's own code, nothing else is evaluated before a refused launch exits.
 * Awaiting the app module keeps everything the main script does at load ahead of the `ready` event.
 */
import './refuse-remote-debugging.js';

await import('./main.js');
