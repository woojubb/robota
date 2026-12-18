import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listManifestPackageDirs } from '../harness/workspace-packages.mjs';

export function workspaceSdkManifests(repo) {
  const manifests = new Map();
  for (const dir of listManifestPackageDirs(fileURLToPath(repo))) {
    const file = join(dir, 'package.json');
    const { name, exports, type } = JSON.parse(readFileSync(file, 'utf8'));
    if (Object.values(exports ?? {}).some((entry) => entry && Object.hasOwn(entry, 'source'))) {
      manifests.set(name, { exports, manifest: pathToFileURL(file), type });
    }
  }
  return manifests;
}

/** The checkout file an SDK import names; an entry without a source condition is its own source. */
export function workspaceSdkFile(manifests, specifier) {
  const [, name, subpath = ''] = /^((?:@[^/]+\/)?[^/]+)(\/.*)?$/u.exec(specifier) ?? [];
  const workspace = manifests.get(name);
  if (!workspace) return undefined;
  const entry = workspace.exports[`.${subpath}`];
  const own = entry?.source ?? entry?.import?.default ?? entry?.import ?? entry?.default;
  const target = typeof entry === 'string' ? entry : own;
  if (typeof target !== 'string') {
    const message = `${specifier} is not exported by ${workspace.manifest.pathname}`;
    throw Object.assign(new Error(message), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  }
  const url = new URL(target, workspace.manifest);
  return { url, path: fileURLToPath(url), module: workspace.type === 'module' && target !== entry };
}

export function workspaceSdkBrowserAliases(repo) {
  const aliases = [];
  for (const [name, { exports, manifest }] of workspaceSdkManifests(repo)) {
    for (const [subpath, entry] of Object.entries(exports)) {
      if (entry?.browser === null) continue;
      const target = entry?.browser ?? entry?.source;
      if (typeof target !== 'string') continue;
      const specifier = subpath === '.' ? name : `${name}${subpath.slice(1)}`;
      const exact = specifier.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      aliases.push({
        find: new RegExp(`^${exact}$`, 'u'),
        replacement: fileURLToPath(new URL(target, manifest)),
      });
    }
  }
  return aliases;
}
