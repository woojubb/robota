// Resolution hook for workspace-sdk-hook.mjs.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let mapped = [];
let cliParent;

export function initialize(data) {
  mapped = data.names.map((name, index) => ({
    name,
    manifest: pathToFileURL(`${data.packageDirs[index]}/package.json`).href,
    source: pathToFileURL(`${data.packageDirs[index]}/src/`).href,
  }));
  cliParent = pathToFileURL(data.cliParent).href;
  cliModules = join(dirname(dirname(data.cliParent)), 'node_modules');
}

let cliModules;
/** Whether the CLI has its own copy of an SDK package (the bare package name of a specifier). */
function cliHas(specifier) {
  const name = specifier.split('/').slice(0, 2).join('/');
  return existsSync(join(cliModules, name));
}

export async function resolve(specifier, context, nextResolve) {
  const target = mapped.find(
    (entry) => specifier === entry.name || specifier.startsWith(`${entry.name}/`),
  );
  if (target !== undefined)
    return nextResolve(specifier, {
      ...context,
      parentURL: target.manifest,
      conditions: ['source', ...context.conditions],
    });
  const inside = mapped.some((entry) => context.parentURL?.startsWith(entry.source));
  // The CLI's own copy when it has one; a package the CLI does not depend on resolves from the
  // workspace package that imports it.
  if (inside && specifier.startsWith('@robota-sdk/') && cliHas(specifier))
    return nextResolve(specifier, { ...context, parentURL: cliParent });
  return nextResolve(specifier, context);
}
