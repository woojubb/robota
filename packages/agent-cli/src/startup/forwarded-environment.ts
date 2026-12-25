import { Buffer } from 'node:buffer';

import { MAX_FORWARDED_ENVIRONMENT_BYTES } from '@robota-sdk/agent-local-host';

import { optionArgv } from '../utils/option-argv.js';

/** A forwarding launcher supplies only its admitted child environment on its private IPC channel. */
export const FORWARDED_ENVIRONMENT_FLAG = '--supervised-forwarded-environment';
const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const HOSTED_DECISION_NAMES = new Set(['PRODUCT_RUNTIME_POSTURE', 'PRODUCT_HOSTED_RUNTIME_CONFIG']);
export const MAX_REPORTED_CREDENTIAL_NAMES = 256;
const MAX_CREDENTIAL_NAME_LENGTH = 256;

export interface IForwardedAdmission {
  readonly environment: Readonly<Record<string, string>>;
  /** Advisory names reported as set by the launcher; no credential values. */
  readonly availableCredentialNames: readonly string[];
}

export function forwardedEnvironmentRequested(argv: readonly string[]): boolean {
  return optionArgv(argv).includes(FORWARDED_ENVIRONMENT_FLAG);
}

/**
 * Read an admitted environment from the spawning CLI, never from argv or the control socket. The wait
 * has no limit of its own: a launcher that is gone closes the channel, and one that is there owns the
 * start's deadline and ends this process with it. Until then this process is nothing anyone can reach.
 */
export async function receiveForwardedEnvironment(
  argv: readonly string[],
): Promise<IForwardedAdmission> {
  const args = optionArgv(argv);
  const index = args.indexOf('--supervised-session-id');
  const id = index < 0 ? undefined : args[index + 1];
  if (id === undefined || typeof process.send !== 'function' || !process.connected) {
    throw new Error('The forwarded runtime has no private admission channel.');
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onDisconnect = (): void => finish(() => reject(new Error('The forwarded runtime admission channel closed.')));
    const onMessage = (message: unknown): void => {
      if (typeof message !== 'object' || message === null || !('kind' in message) || message.kind !== 'forwarded-environment' ||
          !('id' in message) || message.id !== id || !('environment' in message) || typeof message.environment !== 'object' ||
          message.environment === null || Array.isArray(message.environment)) {
        finish(() => reject(new Error('The forwarded runtime admission was malformed.')));
        return;
      }
      const entries = Object.entries(message.environment);
      const available = 'availableCredentialNames' in message ? message.availableCredentialNames : [];
      if (entries.some(([name, value]) => !ENVIRONMENT_NAME.test(name) || HOSTED_DECISION_NAMES.has(name.toUpperCase()) || typeof value !== 'string') ||
          !Array.isArray(available) || available.length > MAX_REPORTED_CREDENTIAL_NAMES ||
          available.some((name: unknown) => typeof name !== 'string' || name.length > MAX_CREDENTIAL_NAME_LENGTH || !ENVIRONMENT_NAME.test(name)) ||
          new Set(available).size !== available.length ||
          Buffer.byteLength(JSON.stringify({ environment: message.environment, available }), 'utf8') > MAX_FORWARDED_ENVIRONMENT_BYTES) {
        finish(() => reject(new Error('The forwarded runtime admission was malformed.')));
        return;
      }
      finish(() => resolve({ environment: Object.fromEntries(entries), availableCredentialNames: available }));
    };
    const finish = (complete: () => void): void => {
      if (settled) return;
      settled = true;
      process.off('message', onMessage);
      process.off('disconnect', onDisconnect);
      complete();
    };
    process.on('message', onMessage);
    process.once('disconnect', onDisconnect);
    process.send?.({ kind: 'forwarded-environment-needed', id }, (error) => {
      if (error) finish(() => reject(new Error('The forwarded runtime admission channel failed.')));
    });
  });
}
