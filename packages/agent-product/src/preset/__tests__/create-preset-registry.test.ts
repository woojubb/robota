import { describe, expect, it } from 'vitest';

import { createPresetRegistry } from '../resolve-preset.js';

import type { IPreset } from '../preset-types.js';

/**
 * The per-call, instance-scoped preset registry. `createPresetRegistry(presets)`
 * builds an isolated resolver over `[built-ins, ...presets]`, so two products in one process do not
 * share one registry and repeat calls do not accumulate / cross-contaminate.
 *
 * There is no module-level `externalPresets` global, so the
 * isolation they assert is structural rather than a discipline about what not to touch.
 */

const acmeReviewer: IPreset = {
  id: 'acme-reviewer',
  title: 'Acme Reviewer',
  description: 'strict review persona',
  persona: 'You are a meticulous code reviewer.',
  autonomy: 'ask-first',
};

describe('createPresetRegistry — instance-scoped resolution', () => {
  it('resolves an external preset it was built with, beside the built-ins', () => {
    const registry = createPresetRegistry([acmeReviewer]);

    const resolved = registry.resolvePreset('acme-reviewer');
    expect(resolved.persona).toBe('You are a meticulous code reviewer.');
    // ask-first autonomy maps onto a permission posture (same derivation as for a built-in).
    expect(resolved.permissionMode).toBeDefined();

    // The registry sees built-ins too.
    expect(registry.getPreset('default')).toBeDefined();
    expect(registry.listPresets().map((p) => p.id)).toContain('acme-reviewer');
    expect(registry.listPresets().map((p) => p.id)).toContain('default');
  });

  it('leaves a later registry unaffected (no cross-contamination)', () => {
    createPresetRegistry([acmeReviewer]);

    // A registry constructed after one that took an external preset does not see it.
    const later = createPresetRegistry();
    expect(later.getPreset('acme-reviewer')).toBeUndefined();
    expect(() => later.resolvePreset('acme-reviewer')).toThrow(/Unknown preset/);
  });

  it('two registries are isolated from each other', () => {
    const other: IPreset = { id: 'acme-builder', title: 'B', description: 'd', persona: 'build' };
    const a = createPresetRegistry([acmeReviewer]);
    const b = createPresetRegistry([other]);

    expect(a.getPreset('acme-reviewer')).toBeDefined();
    expect(a.getPreset('acme-builder')).toBeUndefined();
    expect(b.getPreset('acme-builder')).toBeDefined();
    expect(b.getPreset('acme-reviewer')).toBeUndefined();
  });

  it('built-ins win and duplicate external ids are dropped (first registration wins)', () => {
    const shadowDefault: IPreset = { id: 'default', title: 'X', description: 'y', persona: 'nope' };
    const dupA: IPreset = { id: 'dup', title: 'A', description: 'a', persona: 'first' };
    const dupB: IPreset = { id: 'dup', title: 'B', description: 'b', persona: 'second' };

    const registry = createPresetRegistry([shadowDefault, dupA, dupB]);

    // Built-in 'default' is a no-op preset; the shadow's persona must NOT leak in.
    expect(registry.resolvePreset('default').persona).toBeUndefined();
    // First 'dup' wins.
    expect(registry.resolvePreset('dup').persona).toBe('first');
  });
});
