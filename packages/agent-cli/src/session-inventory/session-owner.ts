import { createKeyringFileStore } from '@robota-sdk/agent-local-host';

import { openOwnerAtTerminal } from '../secure/owner-at-terminal.js';
import { openSecureTerminal } from '../secure/secure-terminal.js';
import { writeErrorText } from '../terminal-output/for-person.js';

import type { ICliRuntimeContext } from '../product/runtime-context.js';

export type TOpenSessionOwner = () => ReturnType<typeof openOwnerAtTerminal>;

/** Bind the terminal unlock to this product's keyring. The caller must dispose its handover. */
export function openSessionOwner(
  runtime: ICliRuntimeContext,
  purpose: string,
  open?: TOpenSessionOwner,
  report: (line: string) => void = writeErrorText,
): ReturnType<typeof openOwnerAtTerminal> {
  if (open !== undefined) return open();
  const { userPaths, userRoot } = runtime.layout;
  return openOwnerAtTerminal({
    store: createKeyringFileStore({ path: userPaths.keyring, root: userRoot }),
    terminal: openSecureTerminal(),
    purpose,
    report: (message) => report(`${message}\n`),
  });
}
