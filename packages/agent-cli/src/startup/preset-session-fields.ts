import type { IPresetSurfaceOptions } from './preset-surface-options.js';

/** The session fields taken from the preset surface rather than from raw CLI flags. */
export interface IPresetSessionFields {
  pathProtection?: IPresetSurfaceOptions['pathProtection'];
  commandProductVocabulary?: IPresetSurfaceOptions['commandProductVocabulary'];
  appendSystemPrompt?: string;
  allowedTools?: readonly string[];
  deniedTools?: readonly string[];
}

/**
 * The subset of the preset surface that `-p` and `--serve` forward verbatim.
 *
 * Both modes also hold the raw flags. A mode that read `parseToolList(args.…)` instead of the
 * surface would silently ignore a preset's tool lists that the TUI applies, so both take these
 * fields from here.
 *
 * The projection test cannot catch that: it asserts the mode surfaces ACCEPT every field, which is
 * a compile-time property. Accepting a field and reading it are different claims, and this function
 * is the second one made assertable.
 *
 * `appendSystemPrompt` rides here too because it reaches the session by the same route and for the
 * same reason — the CLI-sourced text, composed once at the projection.
 */
export function presetSessionFields(preset: Partial<IPresetSurfaceOptions>): IPresetSessionFields {
  return {
    ...(preset.commandProductVocabulary !== undefined ? { commandProductVocabulary: preset.commandProductVocabulary } : {}),
    ...(preset.pathProtection !== undefined ? { pathProtection: preset.pathProtection } : {}),
    ...(preset.cliAppendSystemPrompt !== undefined
      ? { appendSystemPrompt: preset.cliAppendSystemPrompt }
      : {}),
    ...(preset.allowedTools !== undefined ? { allowedTools: preset.allowedTools } : {}),
    ...(preset.deniedTools !== undefined ? { deniedTools: preset.deniedTools } : {}),
  };
}
