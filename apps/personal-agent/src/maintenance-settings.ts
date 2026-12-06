/**
 * What makes a unit managed, and whether it may take live changes.
 *
 * A managed unit is one its host created with a signing key to verify requests against and a generation
 * naming this start. Both come from the process environment as it was when the unit started, never from
 * the state directory's `.env`: that file lives on the volume, so anything running as the unit's user
 * could write it, and it must not be able to switch maintenance on or off or point it at another key.
 */
import { createPublicKey } from 'node:crypto';
import { statSync } from 'node:fs';

import type { KeyObject } from 'node:crypto';

/** The loopback port the host's helper connects to inside the unit. */
export const MAINTENANCE_PORT = 7362;
export const MAINTENANCE_KEY_VARIABLE = 'PERSONAL_AGENT_MAINTENANCE_KEY';
export const GENERATION_VARIABLE = 'PERSONAL_AGENT_GENERATION';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;
const GENERATION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export interface IMaintenanceSettings {
  /** The host's Ed25519 key that every request must verify against. */
  readonly publicKey: KeyObject;
  /** This start's identity; a request made for another one is refused. */
  readonly generation: string;
}

function publicKeyFrom(encoded: string): KeyObject {
  const invalid = new Error(
    `${MAINTENANCE_KEY_VARIABLE} must be the base64 of a DER SubjectPublicKeyInfo of an Ed25519 key`,
  );
  const der = Buffer.from(encoded, 'base64');
  // Only the canonical spelling is a key: a value that decodes loosely is a mistake, not a key.
  if (!BASE64.test(encoded) || der.toString('base64') !== encoded) throw invalid;
  let key: KeyObject;
  try {
    key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch (cause) {
    throw new Error(invalid.message, { cause });
  }
  if (key.asymmetricKeyType !== 'ed25519') throw invalid;
  return key;
}

/**
 * The unit's maintenance settings from the environment it started with, or `undefined` for a unit that
 * is not managed. The unit is managed exactly when the key variable is present, so one that is present
 * but empty or malformed stops the start rather than being taken for an unmanaged unit.
 */
export function maintenanceSettingsFrom(
  environment: Readonly<Record<string, string | undefined>>,
): IMaintenanceSettings | undefined {
  const encoded = environment[MAINTENANCE_KEY_VARIABLE];
  if (encoded === undefined) return undefined;
  const publicKey = publicKeyFrom(encoded);
  const generation = environment[GENERATION_VARIABLE];
  if (generation === undefined || !GENERATION.test(generation)) {
    throw new Error(
      `${GENERATION_VARIABLE} must be a lowercase UUID version 4 when ${MAINTENANCE_KEY_VARIABLE} is set`,
    );
  }
  return { publicKey, generation };
}

export type TProtection =
  { readonly protected: true } | { readonly protected: false; readonly reason: string };

export interface IProtectionProbe {
  readonly stat?: (path: string) => { readonly uid: number };
  readonly uid?: number | undefined;
}

const OWN_PROCESS_FILES = ['/proc/self/environ', '/proc/self/mem'] as const;

/**
 * Whether this process is the non-dumpable one the image makes it. The kernel starts a program it is not
 * allowed to read non-dumpable, and then roots the process's own `/proc` entries; so those two files
 * being owned by root, in a process that is not itself root, is the visible effect. A process that is
 * not protected can have its memory and environment read, and be attached to and driven, by anything
 * that runs as its user, so it must not take live changes; a protected one can still be killed or
 * stopped by a signal from its user, which denies service but changes nothing.
 */
export function checkProcessProtection(probe: IProtectionProbe = {}): TProtection {
  const uid = 'uid' in probe ? probe.uid : process.getuid?.();
  if (uid === undefined) return { protected: false, reason: 'The unit has no user id to check' };
  if (uid === 0) return { protected: false, reason: 'The unit runs as root' };
  const stat = probe.stat ?? ((path: string) => statSync(path));
  for (const path of OWN_PROCESS_FILES) {
    let owner: number;
    try {
      owner = stat(path).uid;
    } catch (error) {
      return {
        protected: false,
        reason: `${path} cannot be examined (${error instanceof Error ? error.message : String(error)})`,
      };
    }
    if (owner !== 0) {
      return {
        protected: false,
        reason: `${path} is owned by user ${owner}: the unit was not started from the execute-only program, so its memory and environment can be read`,
      };
    }
  }
  return { protected: true };
}
