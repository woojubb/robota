/**
 * The packaged app's first statement: refuse a remote debugging launch before any other module loads.
 *
 * Chromium opens a remote debugging endpoint only after the main script has run, and `app.exit` before the app is
 * ready ends the process on the spot. Doing this in a module the main process imports first keeps the refusal ahead of
 * every dependency, so a dependency that cannot load still leaves a refused launch refused instead of a stuck error
 * dialog.
 */
import { app } from 'electron';

import {
  refusedRemoteDebuggingSwitch,
  REMOTE_DEBUGGING_REFUSED_EXIT_CODE,
} from './launch-guard.js';

const refusedSwitch = refusedRemoteDebuggingSwitch({
  isPackaged: app.isPackaged,
  argv: process.argv,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
});
if (refusedSwitch !== undefined) {
  console.error(
    `[agent-app] refusing to start: --${refusedSwitch} would let another program drive this app.`,
  );
  app.exit(REMOTE_DEBUGGING_REFUSED_EXIT_CODE);
}
