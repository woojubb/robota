import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { workspaceSdkManifests } from './workspace-sdk-manifests.mjs';

const repo = new URL('../../', import.meta.url);
const manifests = workspaceSdkManifests(repo);

// Redirect only entries declared by the package. CommonJS resolution ignores a replacement parent
// URL in Node 22, so use the declared source path for both loader modes.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const packageName = specifier.startsWith('@')
      ? specifier.split('/', 2).join('/')
      : specifier.split('/', 1)[0];
    const workspace = manifests.get(packageName);
    if (workspace && context.parentURL?.startsWith(repo.href)) {
      const subpath = specifier === packageName ? '.' : `.${specifier.slice(packageName.length)}`;
      const entry = workspace.exports[subpath];
      const target = typeof entry === 'string' ? entry : entry?.source;
      if (typeof target === 'string') {
        const url = new URL(target, workspace.manifest);
        const require = context.conditions.includes('require');
        const result = nextResolve(require ? fileURLToPath(url) : url.href, context);
        // Require the same ESM instance that source imports use, including class and registry state.
        return require && workspace.type === 'module' && typeof entry !== 'string'
          ? { ...result, format: 'module' }
          : result;
      }
      if (entry === undefined) {
        throw Object.assign(
          new Error(`${specifier} is not exported by ${workspace.manifest.pathname}`),
          {
            code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
          },
        );
      }
    }
    return nextResolve(specifier, context);
  },
});
