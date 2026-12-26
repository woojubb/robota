import type { ICliRuntimeContext } from '../product/runtime-context.js';
/**
 * The node wiring for `the product open <url>` — the only place this feature touches the host.
 *
 * It composes the deps from what the repository already owns: the node workspace-trust store and
 * identity resolver and the argv-only git port (all `agent-framework/node`).
 * No new runner, no second parser over `workspace-trust.json`.
 */
import {
  createGitProcess,
  createNodeWorkspaceIdentityResolver,
  createNodeWorkspaceTrustStore,
} from '@robota-sdk/agent-framework/node';
import { canonicalDirectory, requestWorkspaceRootBroker, workspaceRootBrokerEndpoint } from '@robota-sdk/agent-local-host';
import { statSync } from 'node:fs';
import { join } from 'node:path';

import { createRemoteUrlReader, resolveLaunchInvocation, stripOpenInvocation } from './index.js';
import { userPaths } from '../product/user-paths.js';
import { writeErrorText } from '../terminal-output/for-person.js';

import type { IResolveLaunchInvocationDeps, TLaunchTargetTrust } from './index.js';

function realDirectory(cwd: string): string | undefined {
  try {
    const real = canonicalDirectory(cwd);
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    // allow-fallback: a path that cannot be stat'ed is not a usable target — the caller refuses it
    // by name, which is the same outcome as a path that exists but is a file.
    return undefined;
  }
}

function isMainWorktree(root: string): boolean {
  try {
    return statSync(join(root, '.git')).isDirectory();
  } catch {
    // allow-fallback: an unreadable `.git` means this clone cannot be PROVEN to be the main
    // worktree, and the grouping rule needs proof — treating it as a linked worktree is the
    // fail-closed answer, never a silently better one.
    return false;
  }
}

/** Build the host deps. `inspectTrust` answers `unknown` when the directory has no git identity. */
function createLaunchInvocationDeps(runtime: ICliRuntimeContext): IResolveLaunchInvocationDeps {
  const store = createNodeWorkspaceTrustStore(userPaths(runtime).workspaceTrust);
  const resolver = createNodeWorkspaceIdentityResolver();
  const remoteUrl = createRemoteUrlReader(createGitProcess());
  return {
    protocolScheme: runtime.config.identity.protocolScheme,
    cliName: runtime.vocabulary.cliName,
    listGrants: async () => (store.listGrants ? store.listGrants() : undefined),
    inspectTrust: async (cwd: string): Promise<TLaunchTargetTrust> => {
      let identity;
      try {
        identity = resolver.resolve(cwd);
      } catch {
        // No git workspace identity ⇒ no trust state to be `trusted`. A refusal, not a pass.
        return 'unknown';
      }
      try {
        const endpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
        const response = await requestWorkspaceRootBroker(endpoint, {
          op: 'inspect', root: identity.worktreeRoot,
        }, undefined, { timeoutMs: runtime.brokerTimeoutMs });
        return response.status === 'trusted' || response.status === 'untrusted' ||
          response.status === 'revoked' || response.status === 'stale/replaced'
          ? response.status : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    realDirectory,
    readRemoteUrl: remoteUrl,
    isMainWorktree,
    isInteractive: () => process.stdout.isTTY === true && process.stdin.isTTY === true,
  };
}

/**
 * Apply a `the product open <url>` invocation, if this is one.
 *
 * Returns the prompt to prefill on success (possibly `undefined` when the link carried none), or
 * `'refused'` when the caller must stop. On success the process has already changed directory and
 * `process.argv` no longer carries the two tokens.
 */
export async function applyLaunchInvocation(runtime: ICliRuntimeContext): Promise<
  | { readonly kind: 'continue' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'launched'; readonly initialInput: string | undefined }
> {
  const outcome = await resolveLaunchInvocation(process.argv, createLaunchInvocationDeps(runtime));
  if (outcome.kind === 'not-an-open-invocation') return { kind: 'continue' };
  if (outcome.kind === 'refused') {
    writeErrorText(`${outcome.message}\n`);
    process.exitCode = outcome.exitCode;
    return { kind: 'refused' };
  }
  process.chdir(outcome.cwd);
  stripOpenInvocation(process.argv);
  return { kind: 'launched', initialInput: outcome.initialInput };
}
