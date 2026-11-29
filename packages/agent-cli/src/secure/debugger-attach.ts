/**
 * Debuggable and holding read keys are mutually exclusive, on macOS, in the two secure-mode
 * processes that can hold them: the supervised runtime (an owner hands it read keys) and the
 * terminal (the person unlocks it at the secret terminal). Every other process either never holds a
 * read key or is a short-lived command.
 *
 * Such a process refuses debugger attach for its whole life (`PT_DENY_ATTACH`) before it can unlock.
 * A developer who needs to debug one sets {@link DEBUGGER_ATTACH_OPT_OUT_ENV}: the process then
 * skips the refusal and, in exchange, refuses to open read keys, with an error that names the
 * variable. It still seals what it writes, which needs only the public sealing key.
 *
 * When the call could not be made (the native library did not load, or the kernel refused), the
 * process still runs and may unlock, as the Linux hardening does: the keys are no worse off than
 * without this feature, and refusing would make secure mode unusable wherever the library is
 * missing. The outcome is recorded ({@link debuggerAttachState}) so the behaviour is explicit.
 */
import { OwnerRequestRefusedError } from '@robota-sdk/agent-transport/link';

import { denyDebuggerAttachOnMacos, type IProcessHardeningOptions } from '../process-hardening.js';

import type { KeyHolder } from '@robota-sdk/agent-local-host';

/** Set to `1` (or `true`) to keep a secure key-holding process debuggable; it then opens no read keys. */
export const DEBUGGER_ATTACH_OPT_OUT_ENV = 'PRODUCT_ALLOW_DEBUGGER_ATTACH';

/**
 * - `denied`: the kernel confirmed the refusal of every later attach.
 * - `opted-out`: macOS, the opt-out is set; the process is debuggable and opens no read keys.
 * - `unavailable`: macOS, the call could not be made; the process is debuggable and may unlock.
 * - `not-applicable`: not macOS, or not a secure key-holding process; nothing was done.
 */
export type TDebuggerAttachState = 'denied' | 'opted-out' | 'unavailable' | 'not-applicable';

let state: TDebuggerAttachState = 'not-applicable';
/** The opt-out as the running product spells it for its users (its env prefix), shown in refusals. */
let optOutName: string = DEBUGGER_ATTACH_OPT_OUT_ENV;

/** What this process did about debugger attach; `not-applicable` until a key-holding process applied it. */
export function debuggerAttachState(): TDebuggerAttachState {
  return state;
}

/** Whether `environment` sets the developer opt-out. */
export function isDebuggerAttachOptOut(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  const value = environment[DEBUGGER_ATTACH_OPT_OUT_ENV]?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

/**
 * Why this process opens no read keys, or `undefined` when it may. Worded to follow "The keys stay
 * locked: " and to be said without a trailing full stop.
 */
export function readKeysRefusal(): string | undefined {
  if (state !== 'opted-out') return undefined;
  return `${optOutName} keeps this process open to debugger attach, so it opens no read keys. Unset it to unlock`;
}

/** The error a refused unlock throws; its message names the variable. */
export class ReadKeysRefusedWhileDebuggableError extends Error {
  constructor() {
    super(readKeysRefusal() ?? 'Read keys are refused while this process is debuggable');
    this.name = 'ReadKeysRefusedWhileDebuggableError';
  }
}

export interface IDebuggerAttachOptions extends IProcessHardeningOptions {
  /** The process environment the opt-out is read from. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The product identity's env prefix: the opt-out is named `<prefix>ALLOW_DEBUGGER_ATTACH` to the user. */
  readonly envPrefix: string;
}

/**
 * Applies the policy above to this process and records the outcome. Call it from a secure-mode
 * process that can hold read keys, before anything can unlock. On other platforms nothing happens.
 */
export function denyDebuggerAttachForReadKeys(
  options: IDebuggerAttachOptions,
): TDebuggerAttachState {
  const platform = options.platform ?? process.platform;
  optOutName = `${options.envPrefix}${DEBUGGER_ATTACH_OPT_OUT_ENV.slice('PRODUCT_'.length)}`;
  if (platform !== 'darwin') {
    state = 'not-applicable';
  } else if (isDebuggerAttachOptOut(options.environment)) {
    state = 'opted-out';
  } else {
    state = denyDebuggerAttachOnMacos(options) ? 'denied' : 'unavailable';
  }
  return state;
}

/**
 * Makes `holder` refuse both ways it takes read keys (an unlock with a credential, and keys an owner
 * delivers) while this process is `opted-out`. The check reads the recorded state at each call, so
 * it holds however the holder is reached. A grant is refused with the owner-link refusal so the
 * owner is told why instead of the link failing.
 */
export function refuseReadKeysWhileDebuggable(holder: KeyHolder): void {
  const unlock = holder.unlock.bind(holder);
  const unlockWithGrant = holder.unlockWithGrant.bind(holder);
  holder.unlock = (credential) => {
    if (state === 'opted-out') return Promise.reject(new ReadKeysRefusedWhileDebuggableError());
    return unlock(credential);
  };
  holder.unlockWithGrant = (keys) => {
    if (state === 'opted-out') {
      throw new OwnerRequestRefusedError(
        'debugger-attachable',
        `${readKeysRefusal() ?? 'Read keys are refused while this process is debuggable'}.`,
      );
    }
    return unlockWithGrant(keys);
  };
}

/** Test seam: forgets the recorded state. */
export function resetDebuggerAttachStateForTests(): void {
  state = 'not-applicable';
  optOutName = DEBUGGER_ATTACH_OPT_OUT_ENV;
}
