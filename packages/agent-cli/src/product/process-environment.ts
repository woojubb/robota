import { enableOwnChildSessions } from '@robota-sdk/agent-core/node';

import { productSecureMode } from './session-sealing.js';

import type { ICliRuntimeContext } from './runtime-context.js';

function productOwns(runtime: ICliRuntimeContext, key: string): boolean {
  return /^(?:PRODUCT|PROJECT|SERVICE|SECURITY|DEPLOY)_/u.test(key) ||
    key.startsWith(runtime.config.identity.envPrefix);
}

/** The user's own program authenticates itself and has no use for product credentials. */
export function withoutProductEnvironment(
  runtime: ICliRuntimeContext,
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([key]) =>
    !productOwns(runtime, key.toUpperCase()) && !key.toUpperCase().startsWith('NATIVE_RUNTIME_'),
  ));
}

/** All spawn paths inherit this invocation's product inputs rather than a foreign ambient product. */
export function installProductProcessEnvironment(
  runtime: ICliRuntimeContext,
  target: NodeJS.ProcessEnv = process.env,
): void {
  for (const key of Object.keys(target)) if (productOwns(runtime, key)) delete target[key];
  for (const [key, value] of Object.entries(runtime.environment)) {
    if (productOwns(runtime, key) && value !== undefined) target[key] = value;
  }
}

/**
 * Children in their own session exactly when secure mode is on for this invocation's state root, so
 * none of them shares the terminal a secret is typed at. Called by every entry beside
 * {@link installProductProcessEnvironment}, before the entry starts any process; plain mode leaves
 * spawning as it was.
 */
export function installProductChildSessions(runtime: ICliRuntimeContext): void {
  if (productSecureMode(runtime)) enableOwnChildSessions();
}
