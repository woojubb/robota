import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { workspaceSdkFile, workspaceSdkManifests } from './workspace-sdk-manifests.mjs';

const repo = new URL('../../', import.meta.url);
const manifests = workspaceSdkManifests(repo);

// Redirect only entries declared by the package. CommonJS resolution ignores a replacement parent
// URL in Node 22, so use the declared source path for both loader modes.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const file = context.parentURL?.startsWith(repo.href) && workspaceSdkFile(manifests, specifier);
    if (!file) return nextResolve(specifier, context);
    const require = context.conditions.includes('require');
    const result = nextResolve(require ? file.path : file.url.href, context);
    // Require the same ESM instance that source imports use, including class and registry state.
    return require && file.module ? { ...result, format: 'module' } : result;
  },
});
