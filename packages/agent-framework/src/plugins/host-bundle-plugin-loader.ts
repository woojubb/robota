/**
 * The one composition root for host bundle-plugin loading.
 *
 * `BundlePluginLoader` takes its enablement map as an OPTIONAL constructor argument and defaults a
 * missing one to `{}`. `isDisabled` then answers `false` for every plugin, because "not listed" means
 * enabled. So a caller that omits the map does not get "enablement unknown" — it gets "everything
 * enabled", which is the same shape as a user who has disabled nothing.
 *
 * A user who disabled a plugin would then see it reported as disabled while its hooks, commands and
 * skills kept loading — and disable is a containment action, so the assurance is at its most
 * misleading exactly when it matters.
 *
 * The enablement state is read HERE rather than at each call site on purpose: it belongs where the
 * loader is MADE, so a new caller cannot obtain one without it. Left to the call sites, the next
 * one would be unguarded by default.
 *
 * The raw constructor stays exported — it is public API of a published package, and a consumer who
 * has their own enablement source is entitled to it. But nothing inside this
 * repository reaches it without an answer to "which plugins did the user disable?".
 */

import { BundlePluginLoader } from './bundle-plugin-loader.js';
import { NodeHostPluginSettingsStore } from './plugin-settings-store.js';

import type {
  IBundlePluginInspection,
  ILoadedBundlePlugin,
  TEnabledPlugins,
} from './bundle-plugin-types.js';
import type { IFileSystem } from '@robota-sdk/agent-core';

/**
 * Where the host keeps plugin bundles and the settings file that records their enablement.
 *
 * `pluginsDir` is REQUIRED and deliberately has no default: a library that names its consumer's
 * product hands every other product that name too. The host knows where its bundles live; this
 * module does not, and should not learn.
 */
export interface IHostBundlePluginLoaderOptions {
  /** The host's bundle cache directory. No default — the host owns this path. */
  pluginsDir: string;
  /** Host-owned settings file used when enabledPlugins is not supplied. */
  settingsPath?: string;
  /** The files both the settings store and the loader read through. No default: the host names them. */
  fs: IFileSystem;
  /**
   * Enablement state, when the caller already holds it. Omitted, it is READ from `settingsPath`.
   *
   * This is not the loader's optional argument re-exposed: there, omission means "assume everything
   * is enabled"; here it means "go and find out".
   */
  enabledPlugins?: TEnabledPlugins;
}

/** Build a bundle-plugin loader that knows which plugins the user disabled. */
export function createHostBundlePluginLoader(
  options: IHostBundlePluginLoaderOptions,
): BundlePluginLoader {
  if (options.settingsPath === undefined && options.enabledPlugins === undefined) {
    throw new Error('Plugin enablement requires settingsPath or enabledPlugins');
  }

  const enabledPlugins =
    options.enabledPlugins ??
    new NodeHostPluginSettingsStore(options.settingsPath!, options.fs).getEnabledPlugins();

  return new BundlePluginLoader(options.pluginsDir, enabledPlugins, options.fs);
}

/**
 * Load bundle plugins from several scope directories, most specific first.
 *
 * A project-scope install lands in a different directory from the user scope, and a loader built
 * for one directory cannot see the other. A plugin present in more than one scope is taken from the
 * first directory that holds it, by manifest name. Each directory gets its own loader from the
 * composition root above, so the enablement treatment is not bypassed.
 */
/**
 * The inspection counterpart of {@link loadHostBundlePluginsFromScopes}: one
 * inspection per scope directory, in the same order, with the same enablement treatment. Plugins
 * shadowed by an earlier scope are not deduplicated here — a diagnostic wants to see both copies.
 */
export function loadHostBundlePluginInspectionFromScopes(
  pluginsDirs: readonly string[],
  options: Omit<IHostBundlePluginLoaderOptions, 'pluginsDir'>,
): IBundlePluginInspection[] {
  return [...new Set(pluginsDirs)].map((pluginsDir) =>
    createHostBundlePluginLoader({ ...options, pluginsDir }).inspectPluginsSync(),
  );
}

export function loadHostBundlePluginsFromScopes(
  pluginsDirs: readonly string[],
  options: Omit<IHostBundlePluginLoaderOptions, 'pluginsDir'>,
): ILoadedBundlePlugin[] {
  const seen = new Set<string>();
  const plugins: ILoadedBundlePlugin[] = [];
  for (const pluginsDir of new Set(pluginsDirs)) {
    for (const plugin of createHostBundlePluginLoader({
      ...options,
      pluginsDir,
    }).loadPluginsSync()) {
      if (seen.has(plugin.manifest.name)) continue;
      seen.add(plugin.manifest.name);
      plugins.push(plugin);
    }
  }
  return plugins;
}
