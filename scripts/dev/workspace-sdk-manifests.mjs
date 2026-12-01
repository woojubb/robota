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
